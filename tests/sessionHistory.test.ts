import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { SessionManager } from '../src/main/claude/SessionManager'
import { listProjectHistory } from '../src/main/claude/sessionHistory'
import { encodeProjectPath, projectTranscriptDir, readEntries } from '../src/main/claude/sessionStore'
import { purgeSession, restoreSession, trashSession } from '../src/main/claude/trashStore'
import { applyTrashAction } from '../src/renderer/src/lib/trashActions'

const home = mkdtempSync(join(tmpdir(), 'desktop-history-test-'))
const oldHome = process.env.HOME
const oldDesktopHome = process.env.CLAUDE_DESKTOP_HOME
process.env.HOME = home
process.env.CLAUDE_DESKTOP_HOME = join(home, '.claude-desktop')
after(() => {
  if (oldHome === undefined) delete process.env.HOME
  else process.env.HOME = oldHome
  if (oldDesktopHome === undefined) delete process.env.CLAUDE_DESKTOP_HOME
  else process.env.CLAUDE_DESKTOP_HOME = oldDesktopHome
  rmSync(home, { recursive: true, force: true })
})

const prompt = 'Build the project and explain the results.'
const reply = 'The build succeeded after I installed the required dependencies.'

function transcript(
  cwd: string,
  sessionId: string,
  time: number,
  options: { trash?: boolean; source?: string; uuid?: string; reply?: string } = {}
): string {
  const dir = options.trash
    ? join(home, '.claude-desktop', 'trash', encodeProjectPath(cwd))
    : projectTranscriptDir(cwd)
  const path = join(dir, `${sessionId}.jsonl`)
  const entries = [
    { type: 'user', sessionId: options.source ?? sessionId, uuid: options.uuid ?? sessionId, message: { content: prompt } },
    { type: 'assistant', sessionId, message: { content: [{ type: 'text', text: options.reply ?? reply }] } }
  ]
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n')
  utimesSync(path, time, time)
  return path
}

async function history(cwd: string, getOpenIds = (): Iterable<string> => []): Promise<string[]> {
  return (await listProjectHistory(cwd, getOpenIds)).map((row) => row.sessionId)
}

test('keeps the newest copy but does not merge independent sessions with the same prompt', async () => {
  const cwd = '/fixtures/duplicates'
  const original = transcript(cwd, 'original', 1)
  transcript(cwd, 'rewritten-copy', 2) // Same conversation, new session and message IDs.
  transcript(cwd, 'unrelated', 3, { reply: 'The build failed because of a missing compiler on this machine.' })
  const contents = readFileSync(original, 'utf8')
  assert.deepEqual(await history(cwd), ['unrelated', 'rewritten-copy'])
  assert.equal(readFileSync(original, 'utf8'), contents)
})

test('filters the source before CLI init, the current ID after init, and linked copies', async () => {
  const cwd = '/fixtures/open'
  transcript(cwd, 'source', 1)
  transcript(cwd, 'current', 2, { reply: 'The project already includes an independent report for this task.' })
  transcript(cwd, 'ancestor-id-copy', 3, { source: 'source', uuid: 'copied-opening-id', reply: 'An alternate output from the copied conversation after it resumed.' })
  transcript(cwd, 'uuid-copy', 4, { uuid: 'copied-opening-id', reply: 'A second alternate output linked by the opening message alone.' })

  const manager = new SessionManager('/unused/cli', {})
  manager.create('local', { cwd, resume: 'source' }) // Starts lazily; no CLI process.
  assert.deepEqual(await history(cwd, () => manager.historyIds(cwd)), ['current'])
  manager.get('local')!.claudeSessionId = 'current'
  assert.deepEqual(await history(cwd, () => manager.historyIds(cwd)), [])
  assert.deepEqual([...manager.historyIds('/fixtures/other-project')], [])
  manager.close('local')
})

test('hides copies of deleted sessions per project and makes a restored conversation visible again', async () => {
  const cwd = '/fixtures/deleted'
  const other = '/fixtures/other'
  const archived = transcript(cwd, 'deleted', 1, { trash: true })
  const copy = transcript(cwd, 'copy', 2)
  const stale = transcript(cwd, 'deleted', 3, { reply: 'Even a stale file with the same ID and different text must stay hidden.' })
  transcript(other, 'other-project', 1)
  const archivedBefore = readFileSync(archived, 'utf8')
  const copyBefore = readFileSync(copy, 'utf8')
  assert.deepEqual(await history(cwd), [])
  assert.deepEqual(await history(other), ['other-project'])
  assert.equal(readFileSync(archived, 'utf8'), archivedBefore)
  assert.equal(readFileSync(copy, 'utf8'), copyBefore)
  rmSync(stale)
  restoreSession(cwd, 'deleted')
  assert.deepEqual(await history(cwd), ['copy'])
})

test('explicitly restoring one copy works even while another copy is still in the bin', async () => {
  const cwd = '/fixtures/partial-restore'
  transcript(cwd, 'selected', 1, { trash: true })
  const other = transcript(cwd, 'other', 2, { trash: true })
  const before = readFileSync(other, 'utf8')
  restoreSession(cwd, 'selected')
  assert.deepEqual(await history(cwd), ['selected'])
  assert.equal(readFileSync(other, 'utf8'), before)
  await trashSession(cwd, 'selected')
  assert.deepEqual(await history(cwd), [])
})

test('batch restore keeps processing after a failure and reports successes by project and session', async () => {
  const blocked = '/fixtures/batch-restore-blocked'
  const restored = '/fixtures/batch-restore-ok'
  const blockedPath = transcript(blocked, 'same-id', 1, { trash: true })
  const restoredPath = transcript(restored, 'same-id', 1, { trash: true })
  const targetDir = projectTranscriptDir(blocked)
  mkdirSync(dirname(targetDir), { recursive: true })
  writeFileSync(targetDir, 'not a directory')

  const result = await applyTrashAction([
    { cwd: blocked, sessionId: 'same-id' },
    { cwd: restored, sessionId: 'same-id' }
  ], async (cwd, sessionId) => restoreSession(cwd, sessionId))

  assert.deepEqual(result, { succeeded: new Set([JSON.stringify([restored, 'same-id'])]), failed: 1 })
  assert.equal(existsSync(blockedPath), true)
  assert.equal(existsSync(restoredPath), false)
  assert.deepEqual(await history(restored), ['same-id'])
})

test('batch purge removes only successful targeted transcripts', async () => {
  const cwd = '/fixtures/batch-purge'
  const first = transcript(cwd, 'first', 1, { trash: true })
  const failed = join(dirname(first), 'failed.jsonl')
  mkdirSync(failed) // Nonrecursive purge cannot remove this entry.
  const last = transcript(cwd, 'last', 1, { trash: true })
  const unselected = transcript(cwd, 'unselected', 1, { trash: true })

  const result = await applyTrashAction(['first', 'failed', 'last'].map((sessionId) => ({ cwd, sessionId })),
    async (project, sessionId) => purgeSession(project, sessionId))

  assert.deepEqual(result, {
    succeeded: new Set([JSON.stringify([cwd, 'first']), JSON.stringify([cwd, 'last'])]), failed: 1
  })
  assert.equal(existsSync(first), false)
  assert.equal(existsSync(last), false)
  assert.equal(existsSync(failed), true)
  assert.equal(existsSync(unselected), true)
})

test('a transcript that disappears during a scan can be skipped', async () => {
  await assert.rejects(readEntries(join(home, 'missing.jsonl')), { code: 'ENOENT' })
})
