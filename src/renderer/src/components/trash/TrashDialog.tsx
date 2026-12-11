import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import { RotateCcw, Trash2, X } from 'lucide-react'
import type { TrashedSession } from '@shared/types'
import { Button } from '../common/Button'
import { basename, formatRelativeTime, shortPath } from '../../lib/format'
import { applyTrashAction, trashKey, type TrashTarget } from '../../lib/trashActions'
import { useT } from '../../i18n'

type TrashAction = 'restore' | 'purge'

/** Recycle bin for conversations deleted from the sidebar, grouped by project. */
export function TrashDialog({
  onClose,
  onRestored
}: {
  onClose: () => void
  /** Refresh sidebar histories once, after any successful restores. */
  onRestored: () => void
}): React.JSX.Element {
  const t = useT()
  const titleId = useId()
  const bulkWarningId = useId()
  const [items, setItems] = useState<TrashedSession[] | null>(null)
  const [selected, setSelected] = useState(new Set<string>())
  const [confirmKey, setConfirmKey] = useState<string | null>(null)
  const [pendingPurge, setPendingPurge] = useState<TrashTarget[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [listError, setListError] = useState(false)
  const [actionError, setActionError] = useState<{ action: TrashAction; failed: number; total: number } | null>(null)

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || busy) return
      if (pendingPurge) setPendingPurge(null)
      else onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose, pendingPurge])

  const refresh = useCallback(async (signal?: AbortSignal): Promise<void> => {
    setLoading(true)
    setListError(false)
    try {
      const next = await window.claude.trashList()
      if (signal?.aborted) return
      const visible = new Set(next.map(trashKey))
      setItems(next)
      setSelected((keys) => new Set([...keys].filter((key) => visible.has(key))))
    } catch {
      if (!signal?.aborted) setListError(true)
    } finally {
      if (!signal?.aborted) setLoading(false)
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void refresh(controller.signal)
    return () => controller.abort()
  }, [refresh])

  const run = async (action: TrashAction, targets: readonly TrashTarget[]): Promise<void> => {
    if (busy || loading || targets.length === 0) return
    setBusy(true)
    setConfirmKey(null)
    setPendingPurge(null)
    setActionError(null)
    try {
      const apply = action === 'restore' ? window.claude.trashRestore : window.claude.trashPurge
      const { succeeded, failed } = await applyTrashAction(targets, apply)
      if (failed > 0) setActionError({ action, failed, total: targets.length })
      if (succeeded.size > 0) {
        // Keep successful rows out of the local list even if the refresh fails.
        setItems((current) => current?.filter((item) => !succeeded.has(trashKey(item))) ?? null)
        setSelected((keys) => new Set([...keys].filter((key) => !succeeded.has(key))))
        if (action === 'restore') onRestored()
      }
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  const groups = useMemo(() => {
    const map = new Map<string, TrashedSession[]>()
    for (const item of items ?? []) {
      const list = map.get(item.cwd) ?? []
      list.push(item)
      map.set(item.cwd, list)
    }
    return [...map.entries()]
  }, [items])

  const selectedItems = items?.filter((item) => selected.has(trashKey(item))) ?? []
  const allSelected = selectedItems.length > 0 && selectedItems.length === items?.length
  const actionsDisabled = busy || loading || pendingPurge !== null
  const bulkDisabled = actionsDisabled || selectedItems.length === 0

  return (
    <div className="modal-backdrop" onMouseDown={(e) => !busy && e.target === e.currentTarget && onClose()}>
      <div className="modal trash-modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <header className="modal-head">
          <div className="modal-title" id={titleId}>{t('trash.title')}</div>
          <button
            type="button"
            className="modal-close"
            onClick={onClose}
            aria-label={t('common.close')}
            disabled={busy}
          >
            <X size={15} />
          </button>
        </header>

        {items && items.length > 0 && (
          <div className="trash-toolbar">
            <label className="trash-select-all">
              <input
                type="checkbox"
                className="trash-checkbox"
                checked={allSelected}
                ref={(input) => { if (input) input.indeterminate = !allSelected && selectedItems.length > 0 }}
                disabled={actionsDisabled}
                onChange={(event) => {
                  setSelected(new Set(event.currentTarget.checked ? items.map(trashKey) : []))
                  setConfirmKey(null)
                }}
              />
              {t('trash.selectAll')}
            </label>
            <span className="trash-selection-count" role="status">
              {busy ? t('main.working') : t('trash.selectedCount', { count: selectedItems.length })}
            </span>
            <button
              type="button"
              className="trash-action"
              disabled={bulkDisabled}
              onClick={() => void run('restore', selectedItems)}
            >
              <RotateCcw size={12} />
              {t('trash.restoreSelected')}
            </button>
            <button
              type="button"
              className="trash-action is-danger"
              disabled={bulkDisabled}
              onClick={() => {
                setConfirmKey(null)
                setPendingPurge(selectedItems)
              }}
            >
              <Trash2 size={12} />
              {t('trash.purgeSelected')}
            </button>
          </div>
        )}

        {pendingPurge && (
          <div className="trash-feedback">
            <span role="alert" id={bulkWarningId}>{t('trash.purgeSelectedWarning', { count: pendingPurge.length })}</span>
            <div className="trash-feedback-actions">
              <Button size="sm" onClick={() => setPendingPurge(null)} autoFocus>{t('common.cancel')}</Button>
              <button
                type="button"
                className="trash-action is-danger is-confirm"
                aria-describedby={bulkWarningId}
                onClick={() => void run('purge', pendingPurge)}
              >
                {t('trash.purge')}
              </button>
            </div>
          </div>
        )}
        {actionError && (
          <div className="trash-feedback" role="alert">
            {t(actionError.action === 'restore' ? 'trash.restoreFailed' : 'trash.purgeFailed', {
              failed: actionError.failed, total: actionError.total
            })}
          </div>
        )}
        {listError && (
          <div className="trash-feedback">
            <span role="alert">{t('trash.loadFailed')}</span>
            <Button size="sm" disabled={actionsDisabled} onClick={() => void refresh()}>{t('common.refresh')}</Button>
          </div>
        )}

        <div className="modal-body">
          {loading && !items?.length && <div className="section-empty">{t('common.loading')}</div>}
          {!loading && !listError && items?.length === 0 && (
            <div className="section-empty">{t('trash.empty')}</div>
          )}
          {groups.map(([cwd, sessions]) => (
            <div className="trash-group" key={cwd}>
              <div className="trash-group-head" title={cwd}>
                <span className="trash-group-name">{basename(cwd)}</span>
                <span className="trash-group-path">{shortPath(cwd)}</span>
              </div>
              {sessions.map((session) => {
                const key = trashKey(session)
                return (
                  <div className="trash-row" key={key}>
                    <input
                      type="checkbox"
                      className="trash-checkbox"
                      aria-label={t('trash.selectSession', { summary: session.summary })}
                      checked={selected.has(key)}
                      disabled={actionsDisabled}
                      onChange={(event) => {
                        const checked = event.currentTarget.checked
                        setSelected((keys) => {
                          const next = new Set(keys)
                          if (checked) next.add(key)
                          else next.delete(key)
                          return next
                        })
                        setConfirmKey(null)
                      }}
                    />
                    <div className="trash-info">
                      <span className="trash-summary">{session.summary}</span>
                      <span className="trash-meta">
                        {formatRelativeTime(session.lastModified)}
                        {session.messageCount
                          ? ` · ${t('sidebar.messages', { count: session.messageCount })}`
                          : ''}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="trash-action"
                      disabled={actionsDisabled}
                      title={t('trash.restore')}
                      onClick={() => void run('restore', [session])}
                    >
                      <RotateCcw size={12} />
                      {t('trash.restore')}
                    </button>
                    {confirmKey === key ? (
                      <button
                        type="button"
                        className="trash-action is-danger is-confirm"
                        disabled={actionsDisabled}
                        onClick={() => void run('purge', [session])}
                      >
                        <Trash2 size={12} />
                        {t('trash.purgeConfirm')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="trash-action is-danger"
                        disabled={actionsDisabled}
                        title={t('trash.purgeHint')}
                        onClick={() => setConfirmKey(key)}
                      >
                        <Trash2 size={12} />
                        {t('trash.purge')}
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          ))}
        </div>

        <footer className="modal-foot">
          <div className="modal-foot-left" />
          <div className="modal-foot-right">
            <Button variant="primary" onClick={onClose} disabled={busy}>
              {t('common.close')}
            </Button>
          </div>
        </footer>
      </div>
    </div>
  )
}
