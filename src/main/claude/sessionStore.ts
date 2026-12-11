import { createReadStream, existsSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import readline from 'node:readline'
import { randomUUID } from 'node:crypto'
import type { ChatItem, ContentBlock, HistoryResult, ImageAttachment, SessionSummary, ToolResult, ToolUseBlock } from '@shared/types'

/**
 * Claude Code stores transcripts at ~/.claude/projects/<encoded cwd>/<id>.jsonl,
 * where the encoded cwd replaces every non-alphanumeric character with '-'.
 */
export function encodeProjectPath(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-')
}

/**
 * The CLI resolves symlinks before encoding (e.g. macOS's /tmp → /private/tmp),
 * so encode the real path or a project opened through a symlink finds nothing.
 */
export function canonicalCwd(cwd: string): string {
  try {
    return realpathSync(cwd)
  } catch {
    return cwd
  }
}

export function projectTranscriptDir(cwd: string): string {
  return join(homedir(), '.claude', 'projects', encodeProjectPath(canonicalCwd(cwd)))
}

/**
 * The naive encoding is lossy (`.` and `_` both become `-`), so verify against
 * the transcript's own recorded cwd and fall back to a scan when it differs.
 */
export function resolveProjectTranscriptDir(cwd: string): string | null {
  const direct = projectTranscriptDir(cwd)
  if (existsSync(direct)) return direct
  // Also try the un-resolved path, in case the CLI used the path as given.
  const raw = join(homedir(), '.claude', 'projects', encodeProjectPath(cwd))
  if (existsSync(raw)) return raw

  const root = join(homedir(), '.claude', 'projects')
  if (!existsSync(root)) return null
  const encoded = encodeProjectPath(canonicalCwd(cwd))
  const fallback = readdirSync(root).find((name) => name.replace(/-/g, '') === encoded.replace(/-/g, ''))
  return fallback ? join(root, fallback) : null
}

export function listSessionFiles(cwd: string): Array<{ sessionId: string; path: string; mtime: number; size: number }> {
  const dir = resolveProjectTranscriptDir(cwd)
  if (!dir) return []
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  const files: Array<{ sessionId: string; path: string; mtime: number; size: number }> = []
  for (const name of names) {
    if (!name.endsWith('.jsonl')) continue
    const path = join(dir, name)
    try {
      const stat = statSync(path)
      files.push({ sessionId: name.replace(/\.jsonl$/, ''), path, mtime: stat.mtimeMs, size: stat.size })
    } catch {
      /* skip unreadable */
    }
  }
  return files.sort((a, b) => b.mtime - a.mtime)
}

export interface TranscriptEntry {
  type?: string
  message?: { role?: string; content?: unknown }
  uuid?: string
  timestamp?: string
  parentUuid?: string | null
  isSidechain?: boolean
  toolUseResult?: unknown
  permissionDecision?: unknown
  customTitle?: string
  isMeta?: boolean
  [key: string]: unknown
}

export async function readEntries(path: string, limit?: number): Promise<TranscriptEntry[]> {
  const entries: TranscriptEntry[] = []
  const stream = createReadStream(path, { encoding: 'utf8' })
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity })
  try {
    for await (const line of rl) {
      const atLimit = limit !== undefined && entries.length >= limit
      // Claude Code keeps old rows on disk. A rewind marker appended after a
      // long conversation can also invalidate the first page of the history.
      if (atLimit && !(line.includes('"last-prompt"') && line.includes('"rewound"'))) continue
      if (!line.trim()) continue
      try {
        const parsed = JSON.parse(line) as TranscriptEntry
        if (!parsed || typeof parsed !== 'object') continue
        if (parsed.type === 'last-prompt' && parsed.rewound === true && typeof parsed.cutUuid === 'string') {
          const index = entries.findIndex((entry) => entry.uuid === parsed.cutUuid)
          if (index !== -1) entries.length = index
        } else if (!atLimit) {
          entries.push(parsed)
        }
      } catch {
        continue
      }
    }
    return entries
  } finally {
    rl.close()
    stream.destroy()
  }
}

export function summarize(entries: TranscriptEntry[], sessionId: string, mtime: number): SessionSummary | null {
  let firstPrompt: string | undefined
  let customTitle: string | undefined
  let gitBranch: string | undefined
  let messageCount = 0

  for (const entry of entries) {
    if (entry.isSidechain) continue
    if (typeof entry.customTitle === 'string') customTitle = entry.customTitle
    if (typeof entry.gitBranch === 'string') gitBranch = entry.gitBranch
    if (entry.type === 'user' || entry.type === 'assistant') messageCount++

    if (!firstPrompt && entry.type === 'user' && !entry.isMeta) {
      const text = messageText(entry.message?.content)
      if (text && !text.startsWith('<') && text.trim().length > 0) firstPrompt = text
    }
  }

  if (!firstPrompt && !customTitle) return null
  const title = customTitle ?? firstPrompt ?? 'Untitled session'
  return {
    sessionId,
    summary: truncate(title.replace(/\s+/g, ' ').trim(), 120),
    ...(firstPrompt ? { firstPrompt: truncate(firstPrompt, 300) } : {}),
    lastModified: mtime,
    ...(gitBranch ? { gitBranch } : {}),
    messageCount,
    cwd: undefined
  }
}

export function messageText(content: unknown): string | undefined {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return undefined
  const parts = content
    .filter((part): part is { type: string; text?: string } => typeof part === 'object' && part !== null)
    .filter((part) => part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text as string)
  return parts.length ? parts.join('\n') : undefined
}

export async function loadHistory(cwd: string, sessionId: string): Promise<HistoryResult> {
  const dir = resolveProjectTranscriptDir(cwd)
  const target = dir ? listSessionFiles(cwd).find((f) => f.sessionId === sessionId) : undefined
  if (!target) return { items: [], cwd, sessionId }

  const entries = await readEntries(target.path)
  const items: ChatItem[] = []

  // tool_use id -> block, so results can attach to the owning assistant item.
  const toolBlocks = new Map<string, { block: ToolUseBlock; itemId: string }>()
  // Pending assistant item collecting consecutive assistant entries.
  let current: Extract<ChatItem, { kind: 'assistant' }> | null = null
  let seq = 0
  const nextId = (prefix: string): string => `${prefix}-${seq++}`

  for (const entry of entries) {
    if (entry.isSidechain || entry.isMeta) continue
    const ts = entry.timestamp ? Date.parse(entry.timestamp) : Date.now()

    if (entry.type === 'user') {
      const content = entry.message?.content
      if (isToolResultContent(content)) {
        for (const part of content as Array<Record<string, unknown>>) {
          if (part.type !== 'tool_result') continue
          const toolUseId = String(part.tool_use_id ?? '')
          const owner = toolBlocks.get(toolUseId)
          if (!owner) continue
          const { text, images } = resultContent(part.content)
          const result: ToolResult = {
            content: text,
            isError: Boolean(part.is_error),
            ...(images.length ? { images } : {}),
            ...(entry.toolUseResult !== undefined ? { structured: entry.toolUseResult } : {}),
            ...(entry.permissionDecision
              ? { permissionDecision: entry.permissionDecision as { decision: string; source: string } }
              : {})
          }
          owner.block.result = result
        }
        continue
      }
      const text = messageText(content) ?? ''
      const images = imagesFromContent(content)
      if (!text.trim() && images.length === 0) continue
      current = null
      items.push({
        kind: 'user',
        id: nextId('u'),
        text,
        images,
        ts,
        ...(entry.uuid ? { uuid: entry.uuid } : {})
      })
      continue
    }

    if (entry.type === 'assistant') {
      const blocks = contentBlocks(entry.message?.content)
      if (!blocks.length) continue
      if (!current) {
        current = {
          kind: 'assistant',
          id: nextId('a'),
          blocks: [],
          streaming: false,
          parentToolUseId: null,
          ts
        }
        items.push(current)
      }
      for (const block of blocks) {
        current.blocks.push(block)
        if (block.type === 'tool_use') {
          toolBlocks.set(block.id, { block, itemId: current.id })
        }
      }
      continue
    }
  }

  return { items, cwd, sessionId }
}

function isToolResultContent(content: unknown): boolean {
  return (
    Array.isArray(content) &&
    content.length > 0 &&
    content.every((part) => typeof part === 'object' && part !== null && (part as { type?: string }).type === 'tool_result')
  )
}

function imagesFromContent(content: unknown): ImageAttachment[] {
  if (!Array.isArray(content)) return []
  const images: ImageAttachment[] = []
  for (const part of content as Array<Record<string, unknown>>) {
    if (part.type !== 'image') continue
    const source = part.source as Record<string, unknown> | undefined
    if (source && typeof source.data === 'string') {
      images.push({ mediaType: String(source.media_type ?? 'image/png'), data: source.data })
    }
  }
  return images
}

function resultContent(raw: unknown): { text: string; images: ImageAttachment[] } {
  if (typeof raw === 'string') return { text: raw, images: [] }
  if (!Array.isArray(raw)) return { text: raw == null ? '' : JSON.stringify(raw), images: [] }
  const texts: string[] = []
  const images: ImageAttachment[] = []
  for (const part of raw as Array<Record<string, unknown>>) {
    if (part.type === 'text') texts.push(String(part.text ?? ''))
    else if (part.type === 'image') {
      const source = part.source as Record<string, unknown> | undefined
      if (source && typeof source.data === 'string') {
        images.push({ mediaType: String(source.media_type ?? 'image/png'), data: source.data })
      }
    }
  }
  return { text: texts.join('\n'), images }
}

function contentBlocks(content: unknown): ContentBlock[] {
  if (!Array.isArray(content)) return []
  const blocks: ContentBlock[] = []
  for (const part of content as Array<Record<string, unknown>>) {
    const type = part.type as string | undefined
    if (type === 'text' && typeof part.text === 'string') {
      if (part.text.trim()) blocks.push({ type: 'text', text: part.text })
    } else if (type === 'thinking' && typeof part.thinking === 'string') {
      if (part.thinking.trim()) blocks.push({ type: 'thinking', thinking: part.thinking })
    } else if (type === 'tool_use') {
      blocks.push({
        type: 'tool_use',
        id: String(part.id ?? ''),
        name: String(part.name ?? 'unknown'),
        input: part.input ?? {}
      })
    }
  }
  return blocks
}

function truncate(text: string, max: number): string {
  return text.length > max ? text.slice(0, max - 1) + '…' : text
}

export function newLocalId(): string {
  return randomUUID()
}

/**
 * Delete every transcript for a project. This is destructive and irreversible:
 * the conversations disappear from `claude --resume` too. The caller must have
 * confirmed with the user.
 */
export function deleteProjectHistory(cwd: string): { removed: boolean; path: string | null } {
  const dir = resolveProjectTranscriptDir(cwd)
  if (!dir) return { removed: false, path: null }

  // Guard against a path-encoding collision wiping an unrelated project: only
  // delete when the directory really belongs to this cwd.
  const encoded = encodeProjectPath(canonicalCwd(cwd))
  const base = dir.replace(/\/$/, '').split('/').pop() ?? ''
  if (base !== encoded && base.replace(/-/g, '') !== encoded.replace(/-/g, '')) {
    return { removed: false, path: dir }
  }

  try {
    rmSync(dir, { recursive: true, force: true })
    return { removed: true, path: dir }
  } catch {
    return { removed: false, path: dir }
  }
}
