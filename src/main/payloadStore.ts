import { randomUUID } from 'node:crypto'

/**
 * Tool output can be enormous (a `Read` of a 5 MB file, a `Bash` dumping logs).
 * Structured-cloning that across IPC on every update stalls the renderer, so
 * anything above INLINE_LIMIT is parked here and referenced by id; the renderer
 * fetches the full text only when the user expands the card.
 */
const INLINE_LIMIT = 24 * 1024
const PREVIEW_LIMIT = 16 * 1024
const MAX_ENTRIES = 200
const MAX_TOTAL_BYTES = 64 * 1024 * 1024

interface Entry {
  text: string
  bytes: number
  lastUsed: number
}

const store = new Map<string, Entry>()
let totalBytes = 0

export function parkPayload(text: string): { ref: string; preview: string; bytes: number } | null {
  const bytes = Buffer.byteLength(text, 'utf8')
  if (bytes <= INLINE_LIMIT) return null

  const ref = `pl-${randomUUID()}`
  store.set(ref, { text, bytes, lastUsed: Date.now() })
  totalBytes += bytes
  evict()

  return { ref, preview: text.slice(0, PREVIEW_LIMIT), bytes }
}

export function readPayload(ref: string): string | null {
  const entry = store.get(ref)
  if (!entry) return null
  entry.lastUsed = Date.now()
  return entry.text
}

export function dropPayloadsForSession(refs: string[]): void {
  for (const ref of refs) {
    const entry = store.get(ref)
    if (!entry) continue
    totalBytes -= entry.bytes
    store.delete(ref)
  }
}

function evict(): void {
  if (store.size <= MAX_ENTRIES && totalBytes <= MAX_TOTAL_BYTES) return
  const ordered = [...store.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed)
  for (const [ref, entry] of ordered) {
    if (store.size <= MAX_ENTRIES && totalBytes <= MAX_TOTAL_BYTES) break
    totalBytes -= entry.bytes
    store.delete(ref)
  }
}
