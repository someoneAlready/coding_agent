import { homedir } from 'node:os'
import { setTimeout } from 'node:timers/promises'
import type { UsageInfo } from '@shared/types'
import { ClaudeProcess } from './ClaudeProcess'
import { loadSettings, saveSettings } from '../settings'

const DEFAULT_DISCOVERY_TIMEOUT_MS = 3000
const MAX_DISCOVERY_WAIT_MS = 30000
let refreshInFlight: Promise<UsageInfo | null> | undefined

export function cachedModelCatalog(): UsageInfo | null {
  const models = loadSettings().modelCatalog
  return models?.length ? { models } : null
}

/** Refresh even when a persisted catalog exists; use it only as a fallback. */
export function refreshModelCatalog(binary: string, env: NodeJS.ProcessEnv): Promise<UsageInfo | null> {
  return refreshInFlight ??= fetchModelsFromTempProcess(binary, env)
    .then((info) => {
      if (!info) return cachedModelCatalog()
      saveSettings({ modelCatalog: info.models })
      return info
    })
    .finally(() => { refreshInFlight = undefined })
}

async function fetchModelsFromTempProcess(binary: string, env: NodeJS.ProcessEnv): Promise<UsageInfo | null> {
  const proc = new ClaudeProcess(binary, { cwd: homedir(), permissionMode: 'default' }, env, [
    '--no-session-persistence', '--strict-mcp-config'
  ])
  try {
    const initial = await proc.listModels()
    // Claude Code starts gateway discovery in the background. The first reply
    // can still contain yesterday's models, so keep this child alive and ask
    // again after the discovery window. Read the flag from effective settings
    // as well as the inherited environment (Finder does not source shell rc files).
    const settings = await proc.request('get_settings', {}, 1000).catch(() => null) as
      { effective?: { env?: NodeJS.ProcessEnv } } | null
    const cliEnv = settings?.effective?.env
    const discovery = cliEnv?.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY ??
      env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY
    if (!/^(1|true|yes|on)$/i.test(discovery ?? '')) return initial

    const configured = Number(cliEnv?.CLAUDE_CODE_GATEWAY_MODEL_DISCOVERY_TIMEOUT_MS ??
      env.CLAUDE_CODE_GATEWAY_MODEL_DISCOVERY_TIMEOUT_MS)
    const timeout = configured > 0 && Number.isFinite(configured) ? configured : DEFAULT_DISCOVERY_TIMEOUT_MS
    await setTimeout(Math.min(timeout + 200, MAX_DISCOVERY_WAIT_MS), undefined, { ref: false })
    return (await proc.listModels().catch(() => null)) ?? initial
  } catch {
    return null
  } finally {
    proc.kill()
  }
}
