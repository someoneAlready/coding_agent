import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { SessionInit } from '@shared/types'

/**
 * The CLI only reports its tool and slash-command catalog after a turn starts,
 * so a brand-new session has no palette for a second or two. Cache the last
 * known metadata per project and replay it immediately on session creation.
 */
interface CachedInit {
  tools: string[]
  slashCommands: string[]
  mcpServers: SessionInit['mcpServers']
  agents: string[]
  version?: string
  model?: string
  updatedAt: number
}

const maxAge = 1000 * 60 * 60 * 24 * 14

function cacheFile(): string {
  const dir = process.env.CLAUDE_DESKTOP_HOME ?? join(homedir(), '.claude-desktop')
  return join(dir, 'init-cache.json')
}

let cache: Record<string, CachedInit> | null = null

function load(): Record<string, CachedInit> {
  if (cache) return cache
  try {
    cache = JSON.parse(readFileSync(cacheFile(), 'utf8')) as Record<string, CachedInit>
  } catch {
    cache = {}
  }
  return cache
}

function persist(): void {
  if (!cache) return
  try {
    const path = cacheFile()
    const dir = path.replace(/\/[^/]+$/, '')
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    writeFileSync(path, JSON.stringify(cache), 'utf8')
  } catch {
    /* caching is best-effort */
  }
}

export function rememberInit(cwd: string, init: SessionInit): void {
  const store = load()
  store[cwd] = {
    tools: init.tools,
    slashCommands: init.slashCommands,
    mcpServers: init.mcpServers,
    agents: init.agents,
    ...(init.version ? { version: init.version } : {}),
    ...(init.model ? { model: init.model } : {}),
    updatedAt: Date.now()
  }
  persist()
}

export function recallInit(cwd: string): Partial<SessionInit> | null {
  const entry = load()[cwd]
  if (!entry) return null
  if (Date.now() - entry.updatedAt > maxAge) return null
  return {
    tools: entry.tools,
    slashCommands: entry.slashCommands,
    mcpServers: entry.mcpServers,
    agents: entry.agents,
    ...(entry.version ? { version: entry.version } : {}),
    ...(entry.model ? { model: entry.model } : {})
  }
}
