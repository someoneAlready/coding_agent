import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { FolderMinus, Trash2 } from 'lucide-react'
import { useT } from '../../i18n'

export interface ContextMenuPosition {
  x: number
  y: number
  cwd: string
  name: string
}

/**
 * Right-click menu for a project row. Rendered in a portal-like fixed layer so
 * it is never clipped by the sidebar's scroll container.
 */
export function ProjectContextMenu({
  position,
  onForget,
  onDeleteHistory,
  onClose
}: {
  position: ContextMenuPosition
  onForget: () => void
  onDeleteHistory: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useT()
  const ref = useRef<HTMLDivElement>(null)
  const [coords, setCoords] = useState({ left: position.x, top: position.y })

  // Keep the menu inside the window.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const left = Math.min(position.x, window.innerWidth - rect.width - 8)
    const top = Math.min(position.y, window.innerHeight - rect.height - 8)
    setCoords({ left: Math.max(8, left), top: Math.max(8, top) })
  }, [position.x, position.y])

  useEffect(() => {
    const onDown = (event: MouseEvent): void => {
      if (!ref.current?.contains(event.target as Node)) onClose()
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    window.addEventListener('blur', onClose)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('blur', onClose)
    }
  }, [onClose])

  return (
    <div
      ref={ref}
      className="context-menu"
      style={{ left: coords.left, top: coords.top }}
      role="menu"
    >
      <div className="context-menu-head" title={position.cwd}>
        {position.name}
      </div>
      <button type="button" className="context-menu-item" role="menuitem" onClick={onForget}>
        <FolderMinus size={13} />
        <span>{t('project.menu.forget')}</span>
      </button>
      <button
        type="button"
        className="context-menu-item context-menu-item--danger"
        role="menuitem"
        onClick={onDeleteHistory}
      >
        <Trash2 size={13} />
        <span>{t('project.menu.deleteHistory')}</span>
      </button>
    </div>
  )
}
