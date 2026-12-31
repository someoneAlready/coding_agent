import { createContext, useContext, useRef, useState } from 'react'
import { FolderOpen, FileText } from 'lucide-react'
import { useDismiss } from '../../hooks/useDismiss'
import { useT } from '../../i18n'

/** Chat and specs can be visible together with different working directories. */
export const LinkCwdContext = createContext('')

interface MenuState {
  x: number
  y: number
  path: string
  cwd: string
  isDirectory: boolean
}

/**
 * Markdown link that actually opens things: web pages go to the browser; file
 * paths (absolute, `~`-relative or cwd-relative, optionally `:line:col`)
 * offer "open the file" and "reveal in Finder" from a small menu.
 */
export function SmartLink({
  href,
  children
}: {
  href?: string
  children?: React.ReactNode
}): React.JSX.Element {
  const cwd = useContext(LinkCwdContext)
  const t = useT()
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [missing, setMissing] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  useDismiss(menuRef, menu != null, () => setMenu(null))

  const isWeb = /^https?:\/\//i.test(href ?? '') || (href ?? '').startsWith('mailto:')

  const onClick = (event: React.MouseEvent<HTMLAnchorElement>): void => {
    event.preventDefault()
    if (!href) return
    if (isWeb) {
      void window.claude.openExternal(href)
      return
    }
    // Markdown URL-encodes spaces and non-ASCII characters in local links.
    let path = href
    try {
      path = decodeURIComponent(href)
    } catch {
      // A literal percent sign in a filename need not be a valid escape.
    }
    void window.claude.statPath(path, cwd).then((info) => {
      if (!info.exists) {
        setMissing(true)
        setTimeout(() => setMissing(false), 2500)
        return
      }
      const x = Math.max(8, Math.min(event.clientX, window.innerWidth - 200))
      const y = Math.max(8, Math.min(event.clientY, window.innerHeight - 110))
      setMenu({ x, y, path, cwd, isDirectory: info.isDirectory })
    })
  }

  const open = (): void => {
    if (menu) void window.claude.openPath(menu.path, menu.cwd)
    setMenu(null)
  }

  const reveal = (): void => {
    if (menu) void window.claude.revealInFolder(menu.path, menu.cwd)
    setMenu(null)
  }

  return (
    <>
      <a href={href} onClick={onClick} title={href}>
        {children}
        {missing && <span className="link-missing">{t('link.missing')}</span>}
      </a>
      {menu && (
        <div ref={menuRef} className="link-menu" style={{ left: menu.x, top: menu.y }} role="menu">
          <button type="button" className="link-menu-item" role="menuitem" onClick={open}>
            {menu.isDirectory ? <FolderOpen size={13} /> : <FileText size={13} />}
            <span>
              {menu.isDirectory ? t('link.openFolder') : t('link.open')}
            </span>
          </button>
          <button type="button" className="link-menu-item" role="menuitem" onClick={reveal}>
            <FolderOpen size={13} />
            <span>{t('link.reveal')}</span>
          </button>
        </div>
      )}
    </>
  )
}
