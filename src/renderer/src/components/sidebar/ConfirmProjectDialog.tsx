import { useEffect, useRef } from 'react'
import { AlertTriangle, Trash2 } from 'lucide-react'
import { Button } from '../common/Button'
import { useT } from '../../i18n'

export type ConfirmKind = 'forget' | 'deleteHistory'

export function ConfirmProjectDialog({
  kind,
  name,
  onConfirm,
  onCancel
}: {
  kind: ConfirmKind
  name: string
  onConfirm: () => void
  onCancel: () => void
}): React.JSX.Element {
  const t = useT()
  const danger = kind === 'deleteHistory'
  const cancelRef = useRef<HTMLButtonElement>(null)
  const confirmRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    // Destructive actions focus Cancel, so Enter never wipes history by reflex.
    if (danger) cancelRef.current?.focus()
    else confirmRef.current?.focus()
  }, [danger])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCancel()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  return (
    <div className="modal-backdrop">
      <div className="modal confirm-modal" role="dialog" aria-modal="true">
        <header className="modal-head">
          {danger ? (
            <AlertTriangle size={16} className="modal-icon modal-icon--danger" />
          ) : (
            <Trash2 size={16} className="modal-icon" />
          )}
          <div>
            <div className="modal-title">
              {danger
                ? t('project.delete.title', { name })
                : t('project.forget.title', { name })}
            </div>
          </div>
        </header>
        <div className="modal-body">
          <p className="confirm-body">
            {danger ? t('project.delete.body') : t('project.forget.body')}
          </p>
        </div>
        <footer className="modal-foot">
          <div className="modal-foot-left" />
          <div className="modal-foot-right">
            <Button ref={cancelRef} variant="secondary" onClick={onCancel}>
              {t('common.cancel')}
            </Button>
            <Button ref={confirmRef} variant={danger ? 'danger' : 'primary'} onClick={onConfirm}>
              {danger ? t('project.delete.confirm') : t('common.delete')}
            </Button>
          </div>
        </footer>
      </div>
    </div>
  )
}
