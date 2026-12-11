import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { SessionEvent } from '../src/shared/types'
import { ClaudeSession } from '../src/main/claude/ClaudeSession'
import { readEntries, summarize } from '../src/main/claude/sessionStore'

const cli = String.raw`
const write = (frame) => process.stdout.write(JSON.stringify(frame) + '\n')
const result = (text) => write({ type: 'result', subtype: 'success', result: text })
let active = null
const transcript = []
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const frame = JSON.parse(line)
  if (frame.type === 'user') {
    if (active) throw new Error('Overlapping turn')
    const text = frame.message.content.find((part) => part.type === 'text')?.text
    transcript.push({ id: frame.uuid, text })
    if (text.startsWith('hold:')) active = frame.uuid
    else result(text)
    return
  }
  const req = frame.request
  const reply = (response) => write({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id, response } })
  if (req.subtype === 'interrupt') {
    active = null
    result('interrupted')
    reply({})
  } else if (req.subtype === 'rewind_conversation') {
    const target = transcript.findIndex((row) => row.id === req.target_message_uuid)
    if (target === -1 || req.last_seen_user_message_uuid !== transcript.at(-1)?.id || !req.interrupt_if_running || transcript[target].text === 'refuse') {
      reply({ rewound: false, reason: 'fixture refusal' })
      return
    }
    if (active) result('rewind interrupted')
    active = null
    transcript.splice(target)
    reply({ rewound: true })
  }
})
`

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-turns-'))
  const binary = join(dir, 'stub-claude')
  writeFileSync(binary, `#!${process.execPath}\n${cli}`, { mode: 0o700 })
  const events: SessionEvent[] = []
  const session = new ClaudeSession('fixture', { cwd: dir }, binary, {}, (event) => events.push(event))
  t.after(() => { session.dispose(); rmSync(dir, { recursive: true, force: true }) })
  return {
    session,
    events,
    queue: () => events.findLast((event) => event.type === 'queue:update')!,
    results: () => events.flatMap((event) => event.type === 'result' ? [event.result.result] : []),
    userTexts: () => session.history.flatMap((item) => item.kind === 'user' ? [item.text] : [])
  }
}

async function until(condition: () => boolean): Promise<void> {
  for (let n = 0; n < 150; n++) {
    if (condition()) return
    await delay(20)
  }
  assert.fail('timed out waiting for CLI fixture')
}

test('sends follow-ups in order and withdraws queued tasks without rewinding the active turn', async (t) => {
  const f = fixture(t)
  f.session.send('hold:first')
  f.session.send('second')
  f.session.send('withdraw me')
  f.session.send('fourth')
  const [second, withdrawn] = f.queue().queued
  assert.deepEqual(f.userTexts(), ['hold:first'])
  assert.equal((await f.session.recallMessage(withdrawn.id)).text, 'withdraw me')
  await f.session.interrupt()
  await until(() => f.results().includes('fourth'))
  assert.deepEqual(f.userTexts(), ['hold:first', 'second', 'fourth'])
  assert.deepEqual(f.results(), ['interrupted', 'second', 'fourth'])
  await assert.rejects(f.session.recallMessage(second.id), /no longer queued/)
  assert.equal(f.events.some((event) => event.type === 'history:truncate'), false)
})

test('rewinds an earlier sent message, restores its exact draft, and gives the revision priority', async (t) => {
  const f = fixture(t)
  const draft = { text: 'original', attachments: [{ kind: 'file' as const, path: '/fixture/notes.txt', name: 'notes.txt' }] }
  f.session.send('keep')
  f.session.sendRawContent([{ type: 'text', text: 'original with generated file reference' }], draft)
  f.session.send('hold:later turn')
  f.session.send('follow-up')
  await until(() => f.userTexts().includes('hold:later turn'))
  const target = f.session.history.find((item) => item.kind === 'user' && item.text.startsWith('original'))!
  assert.deepEqual(await f.session.recallMessage(target.id), draft)
  assert.deepEqual(f.userTexts(), ['keep'])
  assert.equal(f.queue().paused, true)
  assert.deepEqual(f.queue().queued.map(({ text }) => text), ['follow-up'])
  assert.ok(f.events.some((event) => event.type === 'history:truncate' && event.messageId === target.id))
  f.session.send('revised')
  await until(() => f.results().includes('follow-up'))
  assert.deepEqual(f.userTexts(), ['keep', 'revised', 'follow-up'])
})

test('a rejected rewind keeps the existing message', async (t) => {
  const f = fixture(t)
  f.session.send('refuse')
  await until(() => f.results().includes('refuse'))
  await assert.rejects(f.session.recallMessage(f.session.history[0].id), /fixture refusal/)
  assert.deepEqual(f.userTexts(), ['refuse'])
  assert.equal(f.events.some((event) => event.type === 'history:truncate'), false)
})

test('append-only rewind markers hide discarded turns even in a bounded history preview', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-rewound-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'fixture.jsonl')
  writeFileSync(path, [
    { type: 'user', uuid: 'old', message: { content: 'discarded' } },
    ...Array.from({ length: 30 }, () => ({ type: 'assistant', message: { content: 'answer to discard' } })),
    { type: 'last-prompt', rewound: true, cutUuid: 'old', leafUuid: null },
    { type: 'user', uuid: 'new', message: { content: 'replacement' } }
  ].map((row) => JSON.stringify(row)).join('\n'))
  assert.equal(summarize(await readEntries(path, 2), 'fixture', 0)?.firstPrompt, 'replacement')
  assert.deepEqual((await readEntries(path)).map(({ uuid }) => uuid), ['new'])
})
