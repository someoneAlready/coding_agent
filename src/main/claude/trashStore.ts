import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { SessionSummary } from '@shared/types'
import {
  canonicalCwd,
  encodeProjectPath,
  listSessionFiles,
  messageText,
  projectTranscriptDir,
  readEntries,
  resolveProjectTranscriptDir,
  summarize
} from './sessionStore'

/**
 * Recycle bin for deleted conversations. Transcripts are moved out of
 * ~/.claude/projects into ~/.claude-desktop/trash (grouped by project), so they
 * disappear from the sidebar, from resume, and from the CLI — until restored.
 */

export interface TrashedSession extends SessionSummary {
  cwd: string
}

interface TrashMeta {
  cwd: string
}

function trashRoot(): string {
  return join(homedir(), '.claude-desktop', 'trash')
}

function trashDir(cwd: string): string {
  return join(trashRoot(), encodeProjectPath(canonicalCwd(cwd)))
}

/** Read trash identities without touching transcripts or scanning unrelated projects. */
export function readTrashIndex(cwd: string): {
  files: Array<{ sessionId: string; path: string }>
  restoredIds: Set<string>
} {
  const dir = trashDir(cwd)
  const files: Array<{ sessionId: string; path: string }> = []
  const restoredIds = new Set<string>()
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      if (entry.name.endsWith('.jsonl')) {
        files.push({ sessionId: entry.name.slice(0, -6), path: join(dir, entry.name) })
      } else if (entry.name.endsWith('.restored')) {
        restoredIds.add(entry.name.slice(0, -9))
      }
    }
  } catch {
    /* No accessible recycle bin for this project. */
  }
  return { files, restoredIds }
}

function readMeta(dir: string): TrashMeta | null {
  try {
    const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')) as TrashMeta
    return typeof meta.cwd === 'string' && meta.cwd ? meta : null
  } catch {
    return null
  }
}

function writeMeta(dir: string, cwd: string): void {
  try {
    writeFileSync(join(dir, 'meta.json'), JSON.stringify({ cwd }, null, 2), 'utf8')
  } catch {
    /* best effort — the dir name still encodes the project */
  }
}

/**
 * Collect every session id mentioned inside a transcript. Some CLI versions
 * copy the ancestor's entries with their ids intact.
 */
async function collectChainIds(path: string): Promise<Set<string>> {
  const ids = new Set<string>()
  const entries = await readEntries(path)
  for (const entry of entries) {
    const sid = entry.sessionId
    if (typeof sid === 'string' && sid) ids.add(sid)
  }
  return ids
}

/**
 * The first few user messages — the only part a CLI fork keeps verbatim (uuid,
 * timestamp and promptId are all rewritten). This is the conversation's
 * fingerprint for finding its ancestors and forks.
 */
async function userFingerprint(path: string): Promise<string[]> {
  const texts: string[] = []
  const entries = await readEntries(path, 800)
  for (const entry of entries) {
    if (texts.length >= 3) break
    if (entry.isSidechain || entry.isMeta) continue
    if (entry.type !== 'user') continue
    const text = messageText(entry.message?.content)
    if (!text || text.startsWith('<') || !text.trim()) continue
    texts.push(text.slice(0, 200))
  }
  return texts
}

/** Same conversation when the first real user message matches. */
function sameOrigin(a: string[], b: string[]): boolean {
  if (!a.length || !b.length) return false
  // Short generic openers ("hi", "继续") match anything — demand a second
  // matching message before treating two sessions as the same conversation.
  if (a[0].length < 4 || b[0].length < 4) {
    if (a.length < 2 || b.length < 2) return false
    return a[1] === b[1]
  }
  return a[0] === b[0]
}

/**
 * Move a transcript (and everything it was resumed/forked from) into the
 * trash. Forks share neither file name, sessionId column nor message ids, so
 * ancestry is detected from the first user messages — otherwise the ancestor
 * pops back into the history list on the next refresh.
 */
export async function trashSession(cwd: string, sessionId: string): Promise<void> {
  const files = listSessionFiles(cwd)
  const target = files.find((f) => f.sessionId === sessionId)
  if (!target) return

  const ids = new Set<string>([sessionId])
  for (const id of await collectChainIds(target.path)) ids.add(id)

  const targetFp = await userFingerprint(target.path)
  if (targetFp.length > 0) {
    for (const file of files) {
      if (ids.has(file.sessionId)) continue
      const fp = await userFingerprint(file.path)
      if (sameOrigin(targetFp, fp)) ids.add(file.sessionId)
    }
  }

  const dir = trashDir(cwd)
  mkdirSync(dir, { recursive: true })
  writeMeta(dir, cwd)
  const sourceDir = resolveProjectTranscriptDir(cwd)
  for (const file of files) {
    if (!ids.has(file.sessionId)) continue
    try {
      renameSync(file.path, join(dir, `${file.sessionId}.jsonl`))
      rmSync(join(dir, `${file.sessionId}.restored`), { force: true })
    } catch {
      /* already moved or vanished */
    }
    // The CLI stores subagent transcripts under <sessionId>/ — move it along.
    if (sourceDir) {
      const sidechain = join(sourceDir, file.sessionId)
      if (existsSync(sidechain)) {
        try {
          renameSync(sidechain, join(dir, file.sessionId))
        } catch {
          /* skip */
        }
      }
    }
  }
}

export async function listTrashedSessions(): Promise<TrashedSession[]> {
  const root = trashRoot()
  if (!existsSync(root)) return []
  const out: TrashedSession[] = []
  for (const name of readdirSync(root)) {
    const dir = join(root, name)
    let stat
    try {
      stat = statSync(dir)
    } catch {
      continue
    }
    if (!stat.isDirectory()) continue
    const meta = readMeta(dir)
    if (!meta) continue
    for (const entry of readdirSync(dir)) {
      if (!entry.endsWith('.jsonl')) continue
      const path = join(dir, entry)
      const sessionId = entry.replace(/\.jsonl$/, '')
      try {
        const fileStat = statSync(path)
        if (fileStat.size === 0) continue
        const entries = await readEntries(path, 400)
        const summary = summarize(entries, sessionId, fileStat.mtimeMs)
        if (summary) out.push({ ...summary, cwd: meta.cwd })
      } catch {
        /* skip unreadable */
      }
    }
  }
  return out.sort((a, b) => b.lastModified - a.lastModified)
}

/** Move a trashed transcript back into its project's transcript directory. */
export function restoreSession(cwd: string, sessionId: string): void {
  const file = join(trashDir(cwd), `${sessionId}.jsonl`)
  if (!existsSync(file)) return
  const target = projectTranscriptDir(cwd)
  mkdirSync(target, { recursive: true })
  renameSync(file, join(target, `${sessionId}.jsonl`))
  // A copy may still be in the bin. Keep the explicitly restored transcript
  // visible even after restarting; older versions ignore non-JSONL files.
  try {
    writeFileSync(join(trashDir(cwd), `${sessionId}.restored`), '', { flag: 'wx' })
  } catch {
    /* best effort (including an already-existing marker) */
  }
}

/** Permanently delete one trashed transcript. */
export function purgeSession(cwd: string, sessionId: string): void {
  rmSync(join(trashDir(cwd), `${sessionId}.jsonl`), { force: true })
}

/** Drop a whole project's trash (used when its history is deleted outright). */
export function purgeProjectTrash(cwd: string): void {
  rmSync(trashDir(cwd), { recursive: true, force: true })
}
