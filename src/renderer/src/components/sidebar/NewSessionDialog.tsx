import { useEffect, useId, useRef, useState } from 'react'
import { GitBranch } from 'lucide-react'
import type { WorktreeContext } from '@shared/types'
import { useT } from '../../i18n'
import { Button } from '../common/Button'

const NEW_WORKTREE = 'new-worktree'

export function NewSessionDialog({
  cwd,
  onStart,
  onCancel
}: {
  cwd: string
  onStart: (directory: string) => Promise<void>
  onCancel: () => void
}): React.JSX.Element {
  const t = useT()
  const titleId = useId()
  const [context, setContext] = useState<WorktreeContext | null>(null)
  const [choice, setChoice] = useState('')
  const [branch, setBranch] = useState(() => `session-${Date.now().toString(36)}`)
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const newWorktree = choice === NEW_WORKTREE
  const available = context?.worktrees.filter((tree) => tree.path !== context.current?.path) ?? []
  const label = (tree: WorktreeContext['worktrees'][number]): string =>
    tree.branch ?? t('worktree.detached', { head: tree.head?.slice(0, 7) ?? 'HEAD' })

  useEffect(() => {
    let cancelled = false
    void window.claude.listWorktrees(cwd).then((result) => {
      if (!cancelled) setContext(result)
    }, (caught) => {
      if (!cancelled) {
        setContext({ current: null, worktrees: [] })
        setError(caught instanceof Error ? caught.message : String(caught))
      }
    })
    return () => { cancelled = true }
  }, [cwd])

  const submit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (submitting.current) return
    const name = branch.trim()
    if (newWorktree && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name)) {
      setError(t('worktree.invalidName'))
      return
    }
    submitting.current = true
    setBusy(true)
    setError(null)
    try {
      let directory = choice || cwd
      if (newWorktree) {
        const created = await window.claude.createWorktree(cwd, name)
        directory = created.path
        // If starting the session fails, retry with the checkout we just made.
        setContext((previous) => previous && { ...previous, worktrees: [...previous.worktrees, created] })
        setChoice(created.path)
      }
      await onStart(directory)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop">
      <form
        className="modal worktree-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onSubmit={(event) => void submit(event)}
        onKeyDown={(event) => { if (event.key === 'Escape' && !submitting.current) onCancel() }}
      >
        <header className="modal-head">
          <GitBranch size={16} className="worktree-dialog-icon" />
          <div>
            <div id={titleId} className="modal-title">{t('sidebar.newSession')}</div>
            <div className="modal-sub" title={cwd}>{cwd}</div>
          </div>
        </header>
        <div className="modal-body worktree-dialog-fields">
          <label>
            <span>{t('worktree.directory')}</span>
            <select autoFocus value={choice} disabled={busy} onChange={(event) => {
              setChoice(event.target.value)
              setError(null)
            }}>
              <option value="">{t('worktree.projectFolder')}{context?.current ? ` · ${label(context.current)}` : ''}</option>
              {available.map((tree) => (
                <option key={tree.path} value={tree.path}>{label(tree)} — {tree.path}</option>
              ))}
              {context?.current && <option value={NEW_WORKTREE}>{t('worktree.create')}</option>}
            </select>
          </label>
          {!context && <p className="worktree-note" role="status">{t('common.loading')}</p>}
          {context && !context.current && <p className="worktree-note">{t('worktree.noGit')}</p>}
          {choice && !newWorktree && <p className="worktree-note">{choice}</p>}
          {newWorktree && (
            <label>
              <span>{t('worktree.branch')}</span>
              <input value={branch} maxLength={64} spellCheck={false} disabled={busy}
                onChange={(event) => setBranch(event.target.value)} />
              <span className="worktree-note">{t('worktree.newDescription')}</span>
            </label>
          )}
          {error && <p role="alert" className="worktree-error">{error}</p>}
        </div>
        <footer className="modal-foot">
          <div className="modal-foot-left" />
          <div className="modal-foot-right">
            <Button type="button" onClick={onCancel} disabled={busy}>{t('common.cancel')}</Button>
            <Button type="submit" variant="primary" disabled={busy}>
              {busy ? t('noSession.starting') : t('noSession.start')}
            </Button>
          </div>
        </footer>
      </form>
    </div>
  )
}
