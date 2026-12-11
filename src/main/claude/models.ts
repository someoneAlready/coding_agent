import { homedir } from 'node:os'
import type { ModelOption, UsageInfo } from '@shared/types'
import { ClaudeProcess } from './ClaudeProcess'
import { loadSettings, saveSettings } from '../settings'

const FETCH_TIMEOUT_MS = 8000

/** Memory copy of the persisted model catalog. */
let cached: ModelOption[] | null = null

export function cachedModels(): ModelOption[] | null {
  if (cached) return cached
  const stored = loadSettings().modelCatalog
  cached = stored?.length ? stored : null
  return cached
}

export function rememberModels(models: ModelOption[]): void {
  cached = models
  saveSettings({ modelCatalog: models })
}

/**
 * The model catalog normally rides on a live session process. When there is
 * none, spawn a throwaway CLI process, send one list_models control request,
 * and kill it. Soft-fails (null) if the CLI does not answer in time.
 */
export async function fetchModelsFromTempProcess(
  binary: string,
  env: NodeJS.ProcessEnv
): Promise<UsageInfo | null> {
  const proc = new ClaudeProcess(binary, { cwd: homedir(), permissionMode: 'default' }, env)
  try {
    const reply = (await withTimeout(
      proc.request('list_models'),
      FETCH_TIMEOUT_MS
    )) as UsageInfo | null
    return reply?.models?.length ? reply : null
  } catch {
    return null
  } finally {
    proc.kill()
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_resolve, reject) => {
      setTimeout(() => reject(new Error('list_models timed out')), ms)
    })
  ])
}
