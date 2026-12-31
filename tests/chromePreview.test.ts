import assert from 'node:assert/strict'
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { browserNamespace, chromeStreams, decodePreview, validChromeInput } from '../src/main/chromePreview'
import { remotePoint } from '../src/renderer/src/components/panels/ChromeSurface'
import type { ChromeInput } from '../src/shared/types'
import { chromeControl, pageCommand, previousEntryId, streamInput } from '../src/main/chromeControl'

test('pointer coordinates are viewport-relative even after scrolling and zooming', () => {
  const frame = decodePreview(JSON.stringify({ type: 'frame', data: '/9j/AAAA',
    metadata: { deviceWidth: 1280, deviceHeight: 720, pageScaleFactor: 2, scrollOffsetX: 30, scrollOffsetY: 96 } }))
  assert.ok(frame?.type === 'frame')
  const rect = { left: 100, top: 20, width: 320, height: 180 } as DOMRect
  assert.deepEqual(remotePoint(260, 110, rect, frame.width, frame.height), { x: 320, y: 180 })
})

test('wheel, clicks and typing are dispatched in order without waiting for layout or CDP replies', { timeout: 3000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cdp-'))
  const path = join(dir, 'tab.sock')
  const daemon = createServer((client) => client.once('data', () => {
    client.end('{"data":{"cdpUrl":"ws://127.0.0.1:12345/"}}\n')
  }))
  t.after(async () => {
    daemon.close()
    await rm(dir, { recursive: true, force: true })
  })
  daemon.listen(path)
  await once(daemon, 'listening')

  const { promise: connected, resolve } = Promise.withResolvers<FakePage>()
  const events: string[] = []
  class FakePage {
    static OPEN = 1
    readyState = 1
    onopen!: () => void
    constructor() { queueMicrotask(() => { this.onopen(); resolve(this) }) }
    send(data: string) {
      const { method, params } = JSON.parse(data)
      assert.notEqual(method, 'Page.getLayoutMetrics')
      if (method === 'Input.dispatchMouseEvent') events.push(`${params.type}:${params.x}`)
      if (method === 'Input.insertText') events.push(params.text)
    }
    close() {}
  }
  const original = globalThis.WebSocket
  globalThis.WebSocket = FakePage as unknown as typeof WebSocket
  t.after(() => { globalThis.WebSocket = original })
  const control = chromeControl(path, 'a'.repeat(32), () => assert.fail())
  t.after(() => control.close())
  await connected
  const send = (input: ChromeInput) => control.send(input, () => assert.fail('unexpected fallback'))
  const mouse = { type: 'input_mouse', y: 50, button: 'left', clickCount: 1, modifiers: 0 } as const
  const click = (x: number) => {
    send({ ...mouse, eventType: 'mousePressed', x, buttons: 1 })
    send({ ...mouse, eventType: 'mouseReleased', x, buttons: 0 })
  }
  send({ ...mouse, eventType: 'mouseWheel', x: 10, buttons: 0, deltaY: 1 })
  click(10)
  send({ type: 'input_text', text: 'first' })
  click(20.5)
  send({ type: 'input_text', text: '中文' })
  control.close()
  click(30)
  assert.deepEqual(events, ['mouseWheel:10', 'mousePressed:10', 'mouseReleased:10', 'first',
    'mousePressed:20.5', 'mouseReleased:20.5', '中文'])
})

test('back uses the active tab history index, never a renderer-provided destination', () => {
  const back = { type: 'back', entryId: 99, url: 'https://ignored.invalid/' } as const
  assert.ok(validChromeInput(back))
  assert.equal(streamInput(back, () => assert.fail()), false)
  assert.deepEqual(pageCommand(back), { method: 'Page.getNavigationHistory', params: {} })
  const entries = [{ id: 7 }, { id: 25 }, { id: 81 }]
  assert.equal(previousEntryId({ currentIndex: 2, entries }), 25)
  assert.equal(previousEntryId({ currentIndex: 1, entries }), 7)
  assert.equal(previousEntryId({ currentIndex: 0, entries }), null)
  assert.equal(previousEntryId({ currentIndex: 1, entries: [{ id: 1, url: 'about:blank' }, ...entries] }), null)
  assert.equal(previousEntryId({ currentIndex: 3, entries }), null)
  assert.equal(previousEntryId(undefined), null)
})

test('composition previews, cancellation and commits are distinct native operations', () => {
  const update = { type: 'input_composition', text: 'zhong' } as const
  assert.equal(validChromeInput(update), true)
  assert.equal(validChromeInput({ ...update, text: 'x'.repeat(4097) }), false)
  assert.deepEqual(pageCommand(update), {
    method: 'Input.imeSetComposition', params: { text: 'zhong', selectionStart: 5, selectionEnd: 5 }
  })
  assert.deepEqual(pageCommand({ ...update, text: '' }).params, { text: '', selectionStart: 0, selectionEnd: 0 })
  assert.equal(pageCommand({ type: 'input_text', text: '中' }).method, 'Input.insertText')
})

test('a busy daemon does not block clicks and typing after an IME commit', (t) => {
  const sent: unknown[] = []
  const page = chromeControl(join(tmpdir(), 'missing-preview.sock'), 'a'.repeat(32), () => assert.fail('input error'))
  t.after(() => page.close())
  const send = (input: ChromeInput) => page.send(input, (message) => sent.push(message))
  const press = { type: 'input_mouse', eventType: 'mousePressed', x: 100, y: 35,
    button: 'left', buttons: 1, modifiers: 0, clickCount: 1 } as const
  const release = { ...press, eventType: 'mouseReleased', buttons: 0 } as const
  send(press)
  send(release)
  send({ type: 'input_composition', text: 'zhong' })
  send({ type: 'input_text', text: '中👋' })
  send(press)
  send(release)
  assert.deepEqual(sent, [press, release,
    { type: 'input_keyboard', eventType: 'char', key: 'Unidentified', text: '中' },
    { type: 'input_keyboard', eventType: 'char', key: 'Unidentified', text: '👋' }, press, release])
  assert.equal(streamInput({ type: 'input_text', text: 'multi\nline' }, () => assert.fail()), false)
})

test('fractional clicks do not round across the boundary of adjacent controls', () => {
  const rect = { left: 60.65, top: 95.46, width: 1091.69, height: 614.08 } as DOMRect
  const click = remotePoint(rect.left + rect.width * 959.6 / 1280, 129.57, rect, 1280, 720)
  assert.ok(Math.abs(click.x - 959.6) < 0.001)
  assert.ok(Math.abs(click.y - 40) < 0.01)
})

test('mobile auto-fit maps a click to CSS coordinates, not the scaled device', () => {
  const frame = decodePreview(JSON.stringify({ type: 'frame', data: '/9j/AAAA',
    metadata: { deviceWidth: 390, deviceHeight: 844, pageScaleFactor: 390 / 980 } }))
  assert.ok(frame?.type === 'frame')
  const rect = { left: 0, top: 0, width: 195, height: 422 } as DOMRect
  const point = remotePoint(97.5, 42, rect, frame.width, frame.height)
  assert.equal(point.x, 490)
  assert.ok(Math.abs(point.y - 42 * 2 * 980 / 390) < 0.001)
})

test('reload and text commits use fixed page commands without renderer-supplied parameters', () => {
  const text = '中文 👋'.repeat(100)
  assert.ok(validChromeInput({ type: 'input_text', text }))
  assert.deepEqual(pageCommand({ type: 'input_text', text }), { method: 'Input.insertText', params: { text } })
  assert.deepEqual(pageCommand({ type: 'reload', url: 'ignored' } as ChromeInput), { method: 'Page.reload', params: {} })
  const key = { type: 'input_keyboard', eventType: 'keyDown', key: 'a', code: 'KeyA', modifiers: 4,
    text: '', windowsVirtualKeyCode: 65 } as const
  assert.deepEqual(pageCommand(key).params.commands, ['selectAll'])
  assert.equal(pageCommand({ ...key, eventType: 'keyUp' }).params.commands, undefined)
})

test('maps scaled views to the original viewport and clamps dragging outside', () => {
  const rect = { left: 12, top: 50, width: 320, height: 180 } as DOMRect
  assert.deepEqual(remotePoint(172, 140, rect, 1280, 720), { x: 640, y: 360 })
  assert.deepEqual(remotePoint(-1, 500, rect, 1280, 720), { x: 0, y: 719 })
})

test('limits browser IPC to valid keyboard and pointer messages', () => {
  const click = { type: 'input_mouse', eventType: 'mousePressed', x: 140, y: 18,
    modifiers: 0, button: 'left', buttons: 1, clickCount: 1 } as const
  assert.ok(validChromeInput(click))
  assert.ok(validChromeInput({ ...click, eventType: 'mouseWheel', deltaY: -100 }))
  assert.ok(validChromeInput({ type: 'input_keyboard', eventType: 'keyDown', key: 'Unidentified',
    code: '', text: '中', windowsVirtualKeyCode: 0, modifiers: 0 }))
  assert.equal(validChromeInput({ ...click, x: NaN }), false)
  assert.equal(validChromeInput({ ...click, type: 'navigate' } as unknown as ChromeInput), false)
  assert.equal(validChromeInput({ ...click, modifiers: -1 }), false)
})

test('isolates browser namespaces across conversations and keeps socket names short', () => {
  const first = browserNamespace('12345678-9abc-4def-8123-456789abcdef')
  assert.equal(first, 'ca-123456789abc4def')
  assert.notEqual(first, browserNamespace('12345678-9abc-4dee-8123-456789abcdef'))
})

test('discovers only running Chrome stream files with valid ports', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'chrome-preview-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  assert.deepEqual(await chromeStreams(join(dir, 'missing')), [])
  for (const [name, engine, port] of [
    ['default', 'chrome', '12345'], ['foo', 'chrome', '70000'], ['bar', 'chrome', '1/path'],
    ['safari', 'safari', '12340'], ['empty', 'chrome', '0']
  ]) {
    await writeFile(join(dir, name + '.engine'), engine)
    await writeFile(join(dir, name + '.stream'), port)
  }
  await symlink(join(dir, 'default.stream'), join(dir, 'link.stream'))
  await writeFile(join(dir, 'link.engine'), 'chrome')
  const streams = await chromeStreams(dir)
  assert.deepEqual(streams.map(({ name, port }) => [name, port]), [['default', 12345]])
})

test('forwards only JPEG frames, active host and disconnect state, not commands or secrets', () => {
  const decode = (event: unknown) => decodePreview(JSON.stringify(event))
  assert.deepEqual(decodePreview(JSON.stringify({ type: 'frame', data: '/9j/AAAA', seq: 1,
    metadata: { deviceWidth: 1280, deviceHeight: 720 } }), 7),
  { type: 'frame', jpeg: '/9j/AAAA', width: 1280, height: 720, stream: 7 })
  assert.deepEqual(decode({ type: 'tabs', tabs: [
    { active: false, url: 'https://other.invalid' },
    { active: true, url: 'https://user:pass@demo.invalid:8080/path?token=secret' }
  ] }), { type: 'page', host: 'demo.invalid:8080' })
  assert.deepEqual(decode({ type: 'status', connected: false }), { type: 'disconnected' })
  assert.equal(decode({ type: 'command', data: 'fill' }), null)
  assert.equal(decode({ type: 'frame', data: 'not an image' }), null)
  assert.equal(decodePreview('bad json'), null)
})
