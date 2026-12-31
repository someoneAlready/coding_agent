import { createConnection } from 'node:net'
import type { ChromeInput } from '@shared/types'

// Ask only the existing agent-browser daemon. Invoking the CLI for each edit
// could relaunch a closed browser and would reorder edits relative to clicks.
function pageEndpoint(socketPath: string, targetId: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const client = createConnection(socketPath)
    const fail = (): void => {
      client.destroy()
      reject(new Error('Chrome page unavailable'))
    }
    let reply = ''
    client.setEncoding('utf8')
    client.setTimeout(10000, fail)
    client.once('error', fail)
    client.once('end', fail)
    client.once('connect', () => client.write('{"id":"preview","action":"cdp_url"}\n'))
    client.on('data', (chunk) => {
      reply += chunk
      if (reply.length > 65536) return fail()
      if (!reply.includes('\n')) return
      client.destroy()
      try {
        const url = new URL(JSON.parse(reply).data.cdpUrl)
        if (url.protocol !== 'ws:' || url.hostname !== '127.0.0.1' || !url.port || !/^[a-f0-9]{32}$/i.test(targetId)) return fail()
        resolve(`ws://127.0.0.1:${url.port}/devtools/page/${targetId}`)
      } catch {
        fail()
      }
    })
  })
}

// Headless Shell has no macOS menu to translate shortcuts into editor commands.
function editCommand(key: string, modifiers: number): string | undefined {
  const extend = modifiers & 8 ? 'AndModifySelection' : ''
  if ((modifiers & 7) === 1) {
    switch (key) {
      case 'ArrowLeft': return `moveWordLeft${extend}`
      case 'ArrowRight': return `moveWordRight${extend}`
      case 'Backspace': return 'deleteWordBackward'
      case 'Delete': return 'deleteWordForward'
    }
  }
  if (!(modifiers & (2 | 4)) || (modifiers & 1)) return undefined
  switch (key.toLowerCase()) {
    case 'a': return 'selectAll'
    case 'c': return 'copy'
    case 'x': return 'cut'
    case 'arrowup': return `moveToBeginningOfDocument${extend}`
    case 'arrowdown': return `moveToEndOfDocument${extend}`
    case 'z': return modifiers & 8 ? 'redo' : 'undo'
    case 'y': return 'redo'
    case 'arrowleft': return `moveToBeginningOfLine${extend}`
    case 'arrowright': return `moveToEndOfLine${extend}`
    case 'backspace': return 'deleteToBeginningOfLine'
  }
}

// Never accept a protocol method, target, URL or arbitrary params from the renderer.
export function pageCommand(input: ChromeInput) {
  switch (input.type) {
    case 'back': return { method: 'Page.getNavigationHistory', params: {} }
    case 'reload': return { method: 'Page.reload', params: {} }
    case 'input_text': return { method: 'Input.insertText', params: { text: input.text } }
    case 'input_composition': return { method: 'Input.imeSetComposition', params: {
      text: input.text, selectionStart: input.text.length, selectionEnd: input.text.length
    } }
    case 'input_mouse': {
      const { eventType, x, y, button, buttons, modifiers, clickCount, deltaX, deltaY } = input
      return { method: 'Input.dispatchMouseEvent', params: {
        type: eventType, x, y, button, buttons, modifiers, clickCount, deltaX, deltaY
      } }
    }
    case 'input_keyboard': {
      const { eventType, key, code, text, modifiers, windowsVirtualKeyCode } = input
      const command = eventType === 'keyDown' && editCommand(key, modifiers)
      const type = eventType === 'keyDown' && !text ? 'rawKeyDown' : eventType
      return { method: 'Input.dispatchKeyEvent', params: {
        type, key, code, text, modifiers, windowsVirtualKeyCode, commands: command ? [command] : undefined
      } }
    }
  }
}

// A daemon command (even `wait`) can block cdp_url for seconds. Its independent
// stream accepts Blink char events, but each event holds at most four UTF-16
// units. Don't split surrogate pairs, synthesize Enter, or flood it with pastes.
type StreamChar = { type: 'input_keyboard'; eventType: 'char'; text: string; key: 'Unidentified' }
export function streamInput(input: ChromeInput, send: (event: ChromeInput | StreamChar) => void): boolean {
  if (input.type === 'input_composition') return true // only send the final commit
  if (input.type === 'input_text') {
    if (input.text.length > 256 || input.text.includes('\n')) return false
    for (const text of input.text) {
      send({ type: 'input_keyboard', eventType: 'char', text, key: 'Unidentified' })
    }
    return true
  }
  if (input.type === 'back' || input.type === 'reload' ||
      (input.type === 'input_keyboard' && editCommand(input.key, input.modifiers))) return false
  send(input)
  return true
}

// History URLs and entry IDs stay in the main process. A forward entry can
// still exist when currentIndex is zero, so history length alone isn't enough.
export function previousEntryId(history: { currentIndex: number; entries: { id: number; url?: string }[] } | undefined): number | null {
  if (!history || !Array.isArray(history.entries)) return null
  const { currentIndex, entries } = history
  if (!Number.isInteger(currentIndex) || currentIndex < 1 || currentIndex >= entries.length) return null
  // Headless Chrome starts with a blank tab before the first real page.
  if (currentIndex === 1 && entries[0]?.url === 'about:blank') return null
  const entryId = entries[currentIndex - 1]?.id
  return Number.isInteger(entryId) ? entryId : null
}

/** One ordered input channel per active tab. Drop queued events on tab changes. */
export function chromeControl(socketPath: string, targetId: string, onError: () => void,
  onHistory?: (canGoBack: boolean) => void) {
  let closed = false
  let retry: NodeJS.Timeout | undefined
  let socket: WebSocket | undefined
  let id = 0

  // Input coordinates are relative to the viewport, not the document. Dispatch
  // in arrival order without waiting for a separate (already stale) layout read.
  function dispatch(ws: WebSocket, input: ChromeInput): void {
    ws.send(JSON.stringify({ id: ++id, ...pageCommand(input) }))
  }

  let historyRequest = 0
  let backRequested = false
  function queryHistory(ws: WebSocket, back = false): void {
    historyRequest = ++id
    backRequested = back
    ws.send(JSON.stringify({ id, ...pageCommand({ type: 'back' }) }))
  }
  let refresh: NodeJS.Timeout | undefined
  // Large pastes and edit commands need CDP. Allow a short connection handshake,
  // but never apply a delayed edit after the user has clicked somewhere else.
  let pending: ChromeInput[] = []
  let deadline: NodeJS.Timeout | undefined
  function cancelPending(): void {
    clearTimeout(deadline)
    if (pending.length && !closed) onError()
    pending = []
  }

  // The daemon only reconciles newly opened/closed tabs on a command. Ask for
  // its endpoint again after Chrome has registered the target, never launch it.
  function refreshTabs(): void {
    clearTimeout(refresh)
    refresh = setTimeout(() => void pageEndpoint(socketPath, targetId).catch(() => {}), 120)
  }

  function reconnect(): void {
    if (!closed) retry = setTimeout(connect, 800)
  }
  async function connect(): Promise<void> {
    const url = await pageEndpoint(socketPath, targetId).catch(() => null)
    if (closed) return
    if (!url) return reconnect()
    const ws = new WebSocket(url)
    socket = ws
    const timeout = setTimeout(() => ws.close(), 3000)
    ws.onopen = () => {
      clearTimeout(timeout)
      ws.send(JSON.stringify({ id: ++id, method: 'Page.enable' }))
      queryHistory(ws)
      clearTimeout(deadline)
      for (const input of pending) dispatch(ws, input)
      pending = []
    }
    ws.onclose = ws.onerror = () => {
      clearTimeout(timeout)
      if (socket !== ws) return
      socket = undefined
      if (!closed) onHistory?.(false)
      reconnect()
    }
    ws.onmessage = ({ data }) => {
      if (closed || socket !== ws || typeof data !== 'string') return
      try {
        const message = JSON.parse(data)
        if (message.method === 'Page.windowOpen') refreshTabs()
        if ((message.method === 'Page.frameNavigated' && !message.params?.frame?.parentId) ||
            message.method === 'Page.navigatedWithinDocument') {
          queryHistory(ws)
        }
        if (message.id === historyRequest) {
          const entryId = previousEntryId(message.result)
          onHistory?.(entryId !== null)
          if (backRequested && entryId !== null) {
            ws.send(JSON.stringify({ id: ++id, method: 'Page.navigateToHistoryEntry', params: { entryId } }))
          }
        }
        if (message.error) onError()
      } catch { /* Ignore unrelated messages. */ }
    }
  }

  // Never replay a backlog of clicks into a page that may since have changed.
  // Keep a whole gesture on the stream if it began before CDP was ready.
  let streamingDrag = false
  void connect()
  return {
    send(input: ChromeInput, stream: (event: ChromeInput | StreamChar) => void) {
      if (closed) return
      if (input.type === 'back') {
        // Recheck the tab on click rather than trusting a stale toolbar state.
        if (socket?.readyState === WebSocket.OPEN) queryHistory(socket, true)
        return
      }
      if (streamingDrag || socket?.readyState !== WebSocket.OPEN) {
        if (input.type === 'input_mouse') {
          if (input.eventType === 'mousePressed') cancelPending()
          streamingDrag = !!input.buttons
          stream(input)
          return
        }
        if (!pending.length && streamInput(input, stream)) return
        if (streamingDrag || pending.length >= 64) return onError()
        if (!pending.length) deadline = setTimeout(cancelPending, 800)
        pending.push(input)
        return
      }
      dispatch(socket, input)
    },
    close() {
      closed = true
      cancelPending()
      clearTimeout(retry)
      clearTimeout(refresh)
      socket?.close()
    }
  }
}
