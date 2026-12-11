import type { TrashedSession } from '@shared/types'

export type TrashTarget = Pick<TrashedSession, 'cwd' | 'sessionId'>

export function trashKey({ cwd, sessionId }: TrashTarget): string {
  return JSON.stringify([cwd, sessionId])
}

/** Use the single-item IPCs serially; one failure must not stop the batch. */
export async function applyTrashAction(
  targets: readonly TrashTarget[],
  apply: (cwd: string, sessionId: string) => Promise<void>
): Promise<{ succeeded: Set<string>; failed: number }> {
  const succeeded = new Set<string>()
  let failed = 0
  for (const target of targets) {
    try {
      await apply(target.cwd, target.sessionId)
      succeeded.add(trashKey(target))
    } catch {
      failed++
    }
  }
  return { succeeded, failed }
}
