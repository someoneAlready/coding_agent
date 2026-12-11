import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AppSettings } from '@shared/types'

const DEFAULTS: AppSettings = {
  recentProjects: [],
  permissionMode: 'default',
  model: null,
  claudeBinary: null,
  theme: 'system',
  showThinking: true,
  language: 'system',
  fontSize: 14
}

function settingsDir(): string {
  const base = process.env.CLAUDE_DESKTOP_HOME ?? join(homedir(), '.claude-desktop')
  return base
}

function settingsFile(): string {
  return join(settingsDir(), 'settings.json')
}

let cache: AppSettings | null = null

export function loadSettings(): AppSettings {
  if (cache) return cache
  try {
    const raw = readFileSync(settingsFile(), 'utf8')
    const parsed = JSON.parse(raw) as Partial<AppSettings>
    cache = { ...DEFAULTS, ...parsed }
  } catch {
    cache = { ...DEFAULTS }
  }
  return cache
}

export function saveSettings(patch: Partial<AppSettings>): AppSettings {
  const current = loadSettings()
  const next: AppSettings = {
    ...current,
    ...patch,
    recentProjects: patch.recentProjects ?? current.recentProjects
  }
  cache = next
  try {
    const dir = settingsDir()
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    writeFileSync(settingsFile(), JSON.stringify(next, null, 2), 'utf8')
  } catch (error) {
    console.error('[settings] failed to persist', error)
  }
  return next
}

export function rememberProject(cwd: string): void {
  const settings = loadSettings()
  const others = settings.recentProjects.filter((p) => p.cwd !== cwd)
  saveSettings({
    recentProjects: [{ cwd, lastOpened: Date.now() }, ...others].slice(0, 20)
  })
}

/** Remove a project from the sidebar list. Files on disk are untouched. */
export function forgetProject(cwd: string): AppSettings {
  const settings = loadSettings()
  return saveSettings({
    recentProjects: settings.recentProjects.filter((p) => p.cwd !== cwd)
  })
}
