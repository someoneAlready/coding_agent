import { useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react'
import type { ChromeInput, ChromePreviewEvent, ChromeViewport } from '@shared/types'

export type ChromeFrame = Extract<ChromePreviewEvent, { type: 'frame' }>

interface Props {
  frame: ChromeFrame
  label: string
  send: (input: ChromeInput) => void
}

function modifiers(event: Pick<MouseEvent, 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>): number {
  return +event.altKey + 2 * +event.ctrlKey + 4 * +event.metaKey + 8 * +event.shiftKey
}

/** The stream can be downsampled independently of the page's CSS viewport. */
export function remotePoint(clientX: number, clientY: number, rect: DOMRect, width: number, height: number) {
  const scale = (n: number, size: number, target: number): number =>
    Math.max(0, Math.min(target - 1, n * target / size))
  return { x: scale(clientX - rect.left, rect.width, width), y: scale(clientY - rect.top, rect.height, height) }
}

export function ChromeSurface({ frame, label, send }: Props): React.JSX.Element {
  const input = useRef<HTMLTextAreaElement>(null)
  const image = useRef<HTMLImageElement>(null)
  const composing = useRef(false)
  const pointer = useRef<HTMLSpanElement>(null)
  const displayed = useRef<ChromeViewport | null>(null)

  // Keep the previous dimensions while the new JPEG is decoding. Once loaded,
  // use its CSS viewport immediately, without waiting for two more paints.
  function loaded() {
    const img = image.current
    if (!img?.complete || !img.naturalWidth) return
    displayed.current = { width: frame.width || img.naturalWidth, height: frame.height || img.naturalHeight }
  }
  useLayoutEffect(loaded, [frame]) // identical JPEGs may not fire another load

  function position(event: { clientX: number; clientY: number }) {
    const viewport = displayed.current
    const rect = image.current?.getBoundingClientRect()
    if (!viewport || !rect?.width || !rect.height) return null
    const { width, height } = viewport
    const point = remotePoint(event.clientX, event.clientY, rect, width, height)
    // Project the actual outgoing Chrome point, not a second copy of clientX/Y.
    const marker = pointer.current!
    marker.style.left = `${100 * point.x / width}%`
    marker.style.top = `${100 * point.y / height}%`
    marker.hidden = false
    return { point, viewport }
  }

  // Pointer events retain fractional coordinates on a scaled-down surface.
  const lastPress = useRef({ x: 0, y: 0, time: -Infinity, button: -1, count: 0 })
  const drag = useRef<Extract<ChromeInput, { type: 'input_mouse' }> | null>(null)
  function release() {
    if (!drag.current) return
    pointer.current?.classList.remove('is-pressed')
    send({ ...drag.current, eventType: 'mouseReleased', buttons: 0, clickCount: lastPress.current.count })
    drag.current = null
  }
  function mouse(event: React.PointerEvent<HTMLTextAreaElement>, eventType: 'mousePressed' | 'mouseReleased' | 'mouseMoved') {
    if (!event.isPrimary || event.button > 2) return
    if (eventType === 'mouseReleased' && !drag.current) return
    const mapped = position(event)
    if (!mapped) return release()
    const { x, y } = mapped.point
    const { timeStamp: time, buttons } = event
    pointer.current!.classList.toggle('is-pressed', !!buttons)
    if (eventType === 'mousePressed') {
      event.preventDefault()
      const el = event.currentTarget
      if (composing.current) el.blur() // finish the edit before moving Chrome's focus
      el.setPointerCapture(event.pointerId)
      // macOS positions its candidate window at the local textarea caret.
      const rect = el.getBoundingClientRect()
      el.style.paddingLeft = `${Math.max(0, Math.min(rect.width - 20, event.clientX - rect.left))}px`
      el.style.paddingTop = `${Math.max(0, Math.min(rect.height - 20, event.clientY - rect.top))}px`
      el.focus({ preventScroll: true })
      // Compare in page pixels: adjacent controls can be just a few panel pixels apart.
      const last = lastPress.current
      const repeated = last.button === event.button && time - last.time < 450 && Math.hypot(x - last.x, y - last.y) < 4
      lastPress.current = { x, y, time, button: event.button, count: repeated ? last.count % 3 + 1 : 1 }
    }
    const moving = eventType === 'mouseMoved'
    const button = moving && !drag.current ? 'none' : (['left', 'middle', 'right'] as const)[lastPress.current.button] ?? 'none'
    const message: Extract<ChromeInput, { type: 'input_mouse' }> = {
      type: 'input_mouse', eventType, x, y, button, buttons: button === 'none' ? 0 : buttons & 7,
      clickCount: moving ? 0 : lastPress.current.count, modifiers: modifiers(event)
    }
    // Track the gesture by pointer events, not a transient buttons mask. A
    // move reporting zero must not swallow the subsequent mouseReleased.
    if (eventType === 'mousePressed' || (moving && drag.current)) drag.current = message
    if (eventType === 'mouseReleased') drag.current = null
    send(message)
  }

  const wheel = useEffectEvent((event: WheelEvent) => {
    event.preventDefault()
    const mapped = position(event)
    if (!mapped) return
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? mapped.viewport.height : 1
    send({ type: 'input_mouse', eventType: 'mouseWheel', ...mapped.point, button: 'none', buttons: 0,
      clickCount: 0, modifiers: modifiers(event), deltaX: event.deltaX * unit, deltaY: event.deltaY * unit })
  })
  useEffect(() => {
    const el = input.current!
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [])

  function keyboard(event: React.KeyboardEvent, eventType: 'keyDown' | 'keyUp') {
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229 || event.key === 'Dead') return
    if (event.key === 'Escape' && event.currentTarget.closest('dialog')) return
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'v') return // native paste
    event.stopPropagation()
    event.preventDefault()
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'r') {
      if (eventType === 'keyDown' && !event.repeat) send({ type: 'reload' })
      return
    }
    const printable = event.key.length === 1 && !event.metaKey && !event.ctrlKey
    const text = event.key === 'Enter' ? '\r' : printable ? event.key : ''
    send({ type: 'input_keyboard', eventType, key: event.key, code: event.code,
      text: eventType === 'keyDown' ? text : '', windowsVirtualKeyCode: event.keyCode, modifiers: modifiers(event) })
  }

  // Commit an IME selection or paste as one edit, not fake per-character keys.
  function insert(text: string) {
    if (text) send({ type: 'input_text', text: text.replace(/\r\n?/g, '\n') })
  }

  return (
    <div className="chrome-frame">
      <img ref={image} onLoad={loaded} src={`data:image/jpeg;base64,${frame.jpeg}`} alt="" draggable={false} />
      <span ref={pointer} className="chrome-pointer" aria-hidden="true" hidden />
      <textarea
        ref={input} aria-label={label} spellCheck={false} autoComplete="off" autoCapitalize="off"
        onPointerDown={(e) => mouse(e, 'mousePressed')}
        onPointerUp={(e) => mouse(e, 'mouseReleased')}
        onPointerCancel={release}
        onLostPointerCapture={release}
        onPointerLeave={() => { pointer.current!.hidden = true }}
        onBlur={() => { pointer.current!.hidden = true; release() }}
        onPointerMove={(e) => mouse(e, 'mouseMoved')}
        onContextMenu={(e) => e.preventDefault()}
        onKeyDown={(e) => keyboard(e, 'keyDown')}
        onKeyUp={(e) => keyboard(e, 'keyUp')}
        onPaste={(e) => { e.preventDefault(); insert(e.clipboardData.getData('text/plain')) }}
        onInput={(e) => {
          // Dead keys and some system input methods commit without a printable keydown.
          const native = e.nativeEvent as InputEvent
          if (composing.current || native.isComposing) return
          if (native.inputType !== 'insertCompositionText') insert(native.data ?? '')
          e.currentTarget.value = ''
        }}
        onCompositionStart={() => { composing.current = true }}
        onCompositionUpdate={(e) => send({ type: 'input_composition', text: e.data })}
        onCompositionEnd={(e) => {
          composing.current = false
          if (e.data) insert(e.data)
          else send({ type: 'input_composition', text: '' })
          e.currentTarget.value = ''
        }}
      />
    </div>
  )
}
