import { createHash } from 'node:crypto'
import type { SessionSummary } from '@shared/types'
import { listSessionFiles, messageText, readEntries, summarize, type TranscriptEntry } from './sessionStore'
import { readTrashIndex } from './trashStore'

const idKey = (id: string): string => `session:${id}`

/** Read sidebar history without modifying transcripts shared by other app versions. */
export async function listProjectHistory(
  cwd: string,
  getOpenIds: () => Iterable<string>
): Promise<SessionSummary[]> {
  const parents = new Map<string, string>()
  const root = (key: string): string => {
    let parent = parents.get(key)
    while (parent !== undefined) {
      const next = parents.get(parent)
      if (next !== undefined) parents.set(key, next)
      key = parent
      parent = next
    }
    return key
  }
  const link = (id: string, entries: TranscriptEntry[]): void => {
    for (const key of transcriptKeys(entries)) {
      const a = root(idKey(id))
      const b = root(key)
      if (a !== b) parents.set(b, a)
    }
  }

  const summaries: SessionSummary[] = []
  for (const file of listSessionFiles(cwd)) {
    if (!file.size) continue
    const entries = await readEntries(file.path, 400).catch(() => [])
    link(file.sessionId, entries)
    const summary = summarize(entries, file.sessionId, file.mtime)
    if (summary) summaries.push(summary)
  }

  const { files: trashed, restoredIds } = readTrashIndex(cwd)
  for (const file of trashed) {
    const entries = await readEntries(file.path, 400).catch(() => [])
    link(file.sessionId, entries)
  }

  // Resolve roots after linking all aliases, and get open IDs after disk reads:
  // a session may have been resumed while a history refresh was in flight.
  const trashedIds = new Set(trashed.map((file) => file.sessionId))
  const trashedGroups = new Set([...trashedIds].map((id) => root(idKey(id))))
  const seen = new Set([...getOpenIds()].map((id) => root(idKey(id))))
  return summaries.filter(({ sessionId }) => {
    const group = root(idKey(sessionId))
    if (seen.has(group) || trashedIds.has(sessionId)) return false
    if (trashedGroups.has(group) && !restoredIds.has(sessionId)) return false
    seen.add(group)
    return true // Source files are sorted newest first.
  })
}

function transcriptKeys(entries: TranscriptEntry[]): Set<string> {
  const keys = new Set<string>()
  let opener: string | undefined
  let reply: string | undefined
  for (const entry of entries) {
    if (entry.isSidechain) continue
    if (typeof entry.sessionId === 'string' && entry.sessionId) keys.add(idKey(entry.sessionId))
    if (entry.isMeta) continue
    if (!opener && entry.type === 'user') {
      const text = messageText(entry.message?.content)
      if (!text || text.startsWith('<') || !text.trim()) continue
      opener = text
      if (entry.uuid) keys.add(`opening-message:${entry.uuid}`)
    } else if (opener && !reply && entry.type === 'assistant') {
      const text = messageText(entry.message?.content)
      if (text && text.trim().length >= 40) reply = text
    }
  }
  // Some CLI copies rewrite both IDs. Require a verbatim prompt AND substantive
  // reply in that case; matching just a title or opening prompt hides real sessions.
  if (opener && reply) {
    const fingerprint = createHash('sha256').update(JSON.stringify([opener, reply])).digest('hex')
    keys.add(`opening-exchange:${fingerprint}`)
  }
  return keys
}
