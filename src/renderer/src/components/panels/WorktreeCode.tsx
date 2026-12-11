import { useCallback, useEffect, useRef, useState } from 'react'
import { FolderGit2, GitBranch, GitCommitHorizontal, RefreshCw } from 'lucide-react'
import type { WorktreeChanges } from '@shared/types'
import { useT } from '../../i18n'
import { basename } from '../../lib/format'
import { Button, IconButton } from '../common/Button'

const REFRESH_MS = 10000

type WorktreeCodeProps = {
  localId: string
  running: boolean
  onCommit: () => void
  commitDisabled: boolean
}

export function WorktreeCode({ localId, running, onCommit, commitDisabled }: WorktreeCodeProps): React.JSX.Element {
  const t = useT()
  const [changes, setChanges] = useState<WorktreeChanges | null | undefined>(undefined)
  const [failed, setFailed] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const pending = useRef(false)
  const refresh = useCallback(async (): Promise<void> => {
    if (pending.current) return
    pending.current = true
    setRefreshing(true)
    try {
      setChanges(await window.claude.getWorktreeChanges(localId))
      setFailed(false)
    } catch {
      setFailed(true)
    } finally {
      pending.current = false
      setRefreshing(false)
    }
  }, [localId])

  useEffect(() => {
    const update = (): void => {
      if (!document.hidden) void refresh()
    }
    update()
    const timer = window.setInterval(update, REFRESH_MS)
    window.addEventListener('focus', update)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', update)
    }
  }, [refresh, running])

  const branch = changes && (changes.branch ?? t('worktree.detached', { head: changes.head?.slice(0, 7) ?? 'HEAD' }))
  const worktree = changes && basename(changes.path)

  return (
    <section className="panel-section worktree-code">
      <div className="panel-section-head">
        <span>{t('panel.code')}</span>
        <IconButton label={t('common.refresh')} onClick={() => void refresh()} disabled={refreshing}>
          <RefreshCw size={12} />
        </IconButton>
      </div>
      {changes ? (
        <>
          <div className="panel-row worktree-code-row" title={branch ?? ''}>
            <GitBranch size={13} aria-hidden="true" />
            <span className="worktree-code-key">{t('panel.code.branch')}</span>
            <span className="panel-mono worktree-code-value">{branch}</span>
          </div>
          <div className="panel-row worktree-code-row" title={changes.path}>
            <FolderGit2 size={13} aria-hidden="true" />
            <span className="worktree-code-key">{t('worktree.label')}</span>
            <span className="panel-mono worktree-code-value">{worktree}</span>
          </div>
          <div className="worktree-code-totals" title={t('panel.code.scope')}>
            <span>{t('panel.code.uncommitted')}</span>
            <span className="worktree-code-added" title={t('panel.code.added')} aria-label={t('panel.code.addedCount', { count: changes.added })}>
              +{changes.added.toLocaleString()}
            </span>
            <span className="worktree-code-deleted" title={t('panel.code.deleted')} aria-label={t('panel.code.deletedCount', { count: changes.deleted })}>
              −{changes.deleted.toLocaleString()}
            </span>
          </div>
          {changes.partial && <div className="panel-empty">{t('panel.code.partial')}</div>}
          {changes.added + changes.deleted > 0 && (
            <Button size="sm" className="worktree-code-commit" onClick={onCommit} disabled={commitDisabled || failed}>
              <GitCommitHorizontal size={13} aria-hidden="true" />
              {t('panel.code.commit')}
            </Button>
          )}
        </>
      ) : !failed && (
        <div className="panel-empty">{t(changes === null ? 'panel.code.noGit' : 'common.loading')}</div>
      )}
      {failed && <div className="panel-empty">{t('panel.code.unavailable')}</div>}
    </section>
  )
}
