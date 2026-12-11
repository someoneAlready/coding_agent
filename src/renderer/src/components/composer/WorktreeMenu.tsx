import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronDown, FolderOpen, GitBranch, Plus } from 'lucide-react'
import type { WorktreeInfo } from '@shared/types'
import { useDismiss } from '../../hooks/useDismiss'
import { useT } from '../../i18n'

export function WorktreeMenu({ cwd, onNewSession }: { cwd: string; onNewSession: () => void }): React.JSX.Element {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [info, setInfo] = useState<WorktreeInfo | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const close = useCallback(() => setOpen(false), [])
  useDismiss(ref, open, close)

  useEffect(() => {
    let cancelled = false
    void window.claude.listWorktrees(cwd).then(({ current }) => {
      if (!cancelled) setInfo(current)
    }, () => {
      if (!cancelled) setInfo(null)
    })
    return () => { cancelled = true }
  }, [cwd, open])

  const branch = info && (info.branch ?? t('worktree.detached', { head: info.head?.slice(0, 7) ?? 'HEAD' }))
  const label = branch ?? t('worktree.projectFolder')
  return (
    <div ref={ref} className="mode-menu worktree-menu">
      <button type="button" className="mode-trigger" aria-expanded={open} title={`${label} — ${cwd}`}
        aria-label={`${t('worktree.label')}: ${label}`} onClick={() => setOpen((previous) => !previous)}>
        <GitBranch size={12} />
        <span className="mode-trigger-label">{label}</span>
        <ChevronDown size={11} />
      </button>
      {open && (
        <div className="mode-popover worktree-popover">
          <div className="mode-popover-head">{t('worktree.label')}</div>
          <div className="worktree-info">
            <strong>{label}</strong>
            <span title={cwd}>{cwd}</span>
          </div>
          <div className="mode-popover-sep" />
          <button type="button" className="mode-option" onClick={() => {
            close()
            void window.claude.openPath(cwd, cwd)
          }}>
            <FolderOpen size={14} /> <span className="mode-option-label">{t('worktree.openFolder')}</span>
          </button>
          <button type="button" className="mode-option" onClick={() => { close(); onNewSession() }}>
            <Plus size={14} /> <span className="mode-option-label">{t('sidebar.newSession')}</span>
          </button>
        </div>
      )}
    </div>
  )
}
