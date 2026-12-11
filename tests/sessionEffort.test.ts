import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ClaudeSession } from '../src/main/claude/ClaudeSession'

// Stand-in for Claude Code's stream-json transport: no services or real transcripts.
const cli = String.raw`
const args = process.argv.slice(2)
const index = args.indexOf('--effort')
const startupEffort = index === -1 ? null : args[index + 1]
let effort = startupEffort
const write = (frame) => process.stdout.write(JSON.stringify(frame) + '\n')
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const frame = JSON.parse(line)
  if (frame.type === 'user') {
    write({ type: 'result', subtype: 'success', result: JSON.stringify({ startupEffort, effort, pid: process.pid }) })
    return
  }
  const next = frame.request?.settings?.effortLevel
  const accepted = frame.request?.subtype === 'apply_flag_settings' && next !== undefined && next !== 'max'
  if (accepted) effort = next
  write({
    type: 'control_response',
    response: accepted
      ? { subtype: 'success', request_id: frame.request_id }
      : { subtype: 'error', request_id: frame.request_id, error: 'Effort change refused' }
  })
})
`

interface ProbeResult {
  startupEffort: string | null
  effort: string | null
  pid: number
}

test('selects effort before first send, changes it in place, and clears it without affecting other sessions', { timeout: 10000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-effort-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const binary = join(dir, 'fake-claude')
  writeFileSync(binary, `#!${process.execPath}\n${cli}`, { mode: 0o700 })

  function makeSession(localId: string) {
    let onResult: (result: ProbeResult) => void
    const session = new ClaudeSession(localId, { cwd: dir }, binary, {}, (event) => {
      if (event.type === 'result') onResult(JSON.parse(event.result.result) as ProbeResult)
    })
    t.after(() => session.dispose())
    return {
      session,
      send: () => new Promise<ProbeResult>((resolve) => {
        onResult = resolve
        session.send('test input')
      })
    }
  }

  const first = makeSession('first')
  await first.session.setEffort('high')
  const initialTurn = first.send()
  await assert.rejects(first.session.setEffort('low'), /between turns/)
  const initial = await initialTurn
  assert.equal(initial.startupEffort, 'high')
  assert.equal(initial.effort, 'high')

  await first.session.setEffort('low')
  const switched = await first.send()
  assert.equal(switched.effort, 'low')
  assert.equal(switched.pid, initial.pid)

  await first.session.setEffort(null)
  await assert.rejects(first.session.setEffort('max'), /Effort change refused/)
  assert.deepEqual(await first.send(), { ...initial, effort: null })

  const another = await makeSession('other').send()
  assert.equal(another.startupEffort, null)
  assert.equal(another.effort, null)
})
