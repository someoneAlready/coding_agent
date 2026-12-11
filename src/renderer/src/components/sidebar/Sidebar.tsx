import { useEffect, useMemo, useState } from 'react'
import { ChevronRight, FolderOpen, MessageSquarePlus, Plus, RefreshCw, Trash2 } from 'lucide-react'
import type { AppSettings, SessionSummary } from '@shared/types'
import { useStore, type SessionState } from '../../store'
import { basename, formatRelativeTime, shortPath } from '../../lib/format'
import { IconButton } from '../common/Button'
import { useT, type Translate } from '../../i18n'
import { ProjectContextMenu, type ContextMenuPosition } from './ProjectContextMenu'

export interface SidebarProps {
  settings: AppSettings | null
  onPickDirectory: () => void
  onNewSession: () => void
  onResumeSession: (projectCwd: string, cwd: string, sessionId: string) => void
  onRefreshHistory: () => void
  /** Lazily load a project's session history when its group expands. */
  onLoadHistory: (cwd: string, force?: boolean) => Promise<void>
  onSwitchProject: (cwd: string) => void
  onForgetProject: (cwd: string) => void
  onDeleteProjectHistory: (cwd: string) => void
  onOpenSpecs: (specId?: string) => void
}

export function Sidebar({
  settings,
  onPickDirectory,
  onNewSession,
  onResumeSession,
  onRefreshHistory,
  onLoadHistory,
  onSwitchProject,
  onForgetProject,
  onDeleteProjectHistory,
  onOpenSpecs
}: SidebarProps): React.JSX.Element {
  const t = useT()
  const cwd = useStore((s) => s.cwd)
  const specs = useStore((s) => s.specs)
  const sessions = useStore((s) => s.sessions)
  const activeId = useStore((s) => s.activeId)
  const projectHistories = useStore((s) => s.projectHistories)
  const historyLoading = useStore((s) => s.historyLoading)
  const setActive = useStore((s) => s.setActive)
  const removeSession = useStore((s) => s.removeSession)
  const [expanded, setExpanded] = useState<string[]>([])
  const [menu, setMenu] = useState<ContextMenuPosition | null>(null)

  // The active project always starts expanded.
  useEffect(() => {
    if (cwd) setExpanded((prev) => (prev.includes(cwd) ? prev : [...prev, cwd]))
  }, [cwd])

  // Sessions already open in this window should not be offered for resume.
  const openClaudeIds = useMemo(
    () => new Set(sessions.flatMap((s) => [s.resumeId, s.init?.claudeSessionId]).filter(Boolean)),
    [sessions]
  )

  // Recent projects, plus any cwd that still has open sessions but was removed
  // from the list — the open conversations must stay reachable.
  const projects = useMemo(() => {
    const recent = (settings?.recentProjects ?? []).map((p) => p.cwd)
    const orphans = [...new Set(sessions.map((s) => s.projectCwd))].filter((c) => !recent.includes(c))
    return [...recent, ...orphans].slice(0, 12)
  }, [settings?.recentProjects, sessions])

  const anyHistoryLoading = Object.keys(historyLoading).length > 0

  const openMenu = (event: React.MouseEvent, projectCwd: string): void => {
    event.preventDefault()
    event.stopPropagation()
    setMenu({ x: event.clientX, y: event.clientY, cwd: projectCwd, name: basename(projectCwd) })
  }

  const toggleExpand = (projectCwd: string): void => {
    if (!expanded.includes(projectCwd)) void onLoadHistory(projectCwd)
    setExpanded((prev) => prev.includes(projectCwd) ? prev.filter((c) => c !== projectCwd) : [...prev, projectCwd])
  }

  return (
    <aside className="sidebar">
      <div className="sidebar-top">
        <button
          type="button"
          className="project-btn"
          onClick={onPickDirectory}
          title={cwd ?? t('sidebar.chooseFolder')}
        >
          <FolderOpen size={14} />
          <span className="project-name">{cwd ? basename(cwd) : t('sidebar.chooseFolder')}</span>
        </button>
        <IconButton
          label={t('sidebar.newSession')}
          onClick={onNewSession}
          className="sidebar-action"
          disabled={!cwd}
        >
          <MessageSquarePlus size={15} />
        </IconButton>
      </div>

      {cwd && <div className="project-path">{shortPath(cwd)}</div>}

      <div className="sidebar-scroll">
        <Section
          title={t('sidebar.projects')}
          count={projects.length}
          action={
            <IconButton
              label={t('sidebar.refreshHistory')}
              onClick={onRefreshHistory}
              className="section-icon"
            >
              <RefreshCw size={11} className={anyHistoryLoading ? 'spin' : ''} />
            </IconButton>
          }
        >
          {projects.map((projectCwd) => (
            <ProjectGroup
              key={projectCwd}
              cwd={projectCwd}
              active={projectCwd === cwd}
              open={expanded.includes(projectCwd)}
              sessions={sessions.filter((s) => s.projectCwd === projectCwd)}
              history={(projectHistories[projectCwd] ?? []).filter(
                (h) => !openClaudeIds.has(h.sessionId)
              )}
              loading={Boolean(historyLoading[projectCwd])}
              activeId={activeId}
              onToggle={() => toggleExpand(projectCwd)}
              onSwitch={() => onSwitchProject(projectCwd)}
              onContextMenu={(event) => openMenu(event, projectCwd)}
              onActivate={setActive}
              onClose={(session) => {
                const claudeId = session.init?.claudeSessionId || session.resumeId
                void window.claude.closeSession(session.localId).then(async () => {
                  // Keep filtering the open transcript until the trash move
                  // and refresh finish, so it cannot reappear in the sidebar.
                  if (claudeId) {
                    try {
                      await window.claude.trashAdd(session.cwd, claudeId)
                    } catch {
                      /* nothing on disk */
                    }
                    await onLoadHistory(session.projectCwd, true)
                  }
                  removeSession(session.localId)
                })
              }}
              onResume={(summary) => onResumeSession(projectCwd, summary.cwd ?? projectCwd, summary.sessionId)}
            />
          ))}
          {projects.length === 0 && <div className="section-empty">{t('sidebar.pickProjectFirst')}</div>}
        </Section>

        {cwd && (
          <Section
            title={t('sidebar.specs')}
            count={specs.length}
            action={
              <IconButton label={t('spec.new')} onClick={() => onOpenSpecs()} className="section-icon">
                <Plus size={11} />
              </IconButton>
            }
          >
            {specs.slice(0, 5).map((spec) => (
              <button
                key={spec.id}
                type="button"
                className="spec-row"
                onClick={() => onOpenSpecs(spec.id)}
              >
                <span className="spec-row-title">{spec.title}</span>
                <span className="spec-row-meta">
                  {spec.phase === 'generated'
                    ? t('spec.progress', { done: spec.done, total: spec.total })
                    : t('spec.phase.draft')}
                </span>
              </button>
            ))}
            {specs.length === 0 && <div className="section-empty">{t('spec.empty')}</div>}
          </Section>
        )}
      </div>

      <div className="sidebar-foot">
        <button type="button" className="new-session-btn" onClick={onNewSession} disabled={!cwd}>
          <Plus size={14} /> {t('sidebar.newSession')}
        </button>
      </div>

      {menu && (
        <ProjectContextMenu
          position={menu}
          onClose={() => setMenu(null)}
          onForget={() => {
            setMenu(null)
            onForgetProject(menu.cwd)
          }}
          onDeleteHistory={() => {
            setMenu(null)
            onDeleteProjectHistory(menu.cwd)
          }}
        />
      )}
    </aside>
  )
}

function ProjectGroup({
  cwd,
  active,
  open,
  sessions,
  history,
  loading,
  activeId,
  onToggle,
  onSwitch,
  onContextMenu,
  onActivate,
  onClose,
  onResume
}: {
  cwd: string
  active: boolean
  open: boolean
  sessions: SessionState[]
  history: SessionSummary[]
  loading: boolean
  activeId: string | null
  onToggle: () => void
  onSwitch: () => void
  onContextMenu: (event: React.MouseEvent) => void
  onActivate: (localId: string) => void
  onClose: (session: SessionState) => void
  onResume: (summary: SessionSummary) => void
}): React.JSX.Element {
  const t = useT()

  return (
    <div className="project-group">
      <div className={`project-item ${active ? 'is-active' : ''}`}>
        <button
          type="button"
          className={`project-chevron ${open ? 'is-open' : ''}`}
          onClick={onToggle}
          aria-label={open ? t('sidebar.collapseProject') : t('sidebar.expandProject')}
          aria-expanded={open}
        >
          <ChevronRight size={12} />
        </button>
        <button
          type="button"
          className="project-main"
          onClick={onSwitch}
          onContextMenu={onContextMenu}
          title={cwd}
        >
          <span className="project-item-name">{basename(cwd)}</span>
          <span className="project-item-path">{shortPath(cwd)}</span>
        </button>
      </div>

      {open && (
        <div className="project-children">
          {sessions.map((session) => (
            <button
              key={session.localId}
              type="button"
              className={`session-item ${session.localId === activeId ? 'is-active' : ''}`}
              onClick={() => onActivate(session.localId)}
              title={session.cwd !== cwd ? session.cwd : undefined}
            >
              <span className={`session-dot ${session.running ? 'is-running' : ''}`} />
              <span className="session-title">{sessionTitle(session, t)}</span>
              <span
                className="session-close"
                role="button"
                tabIndex={-1}
                aria-label={t('sidebar.closeSession')}
                onClick={(event) => {
                  event.stopPropagation()
                  onClose(session)
                }}
              >
                <Trash2 size={11} />
              </span>
            </button>
          ))}
          {history.slice(0, 20).map((summary) => (
            <button
              key={summary.sessionId}
              type="button"
              className="history-item"
              onClick={() => onResume(summary)}
              title={summary.firstPrompt ?? summary.summary}
            >
              <span className="history-title">{summary.summary}</span>
              <span className="history-meta">
                {formatRelativeTime(summary.lastModified)}
                {summary.messageCount
                  ? ` · ${t('sidebar.messages', { count: summary.messageCount })}`
                  : ''}
                {summary.cwd && summary.cwd !== cwd ? ` · ${basename(summary.cwd)}` : ''}
              </span>
            </button>
          ))}
          {loading && sessions.length === 0 && history.length === 0 && (
            <div className="section-empty">{t('common.loading')}</div>
          )}
          {!loading && sessions.length === 0 && history.length === 0 && (
            <div className="section-empty">{t('sidebar.noSessions')}</div>
          )}
        </div>
      )}
    </div>
  )
}

function sessionTitle(session: SessionState, t: Translate): string {
  for (const item of session.items) {
    if (item.kind === 'user' && item.text) return item.text.slice(0, 46)
  }
  if (session.init) {
    return t('sidebar.sessionFallback', { id: session.init.claudeSessionId.slice(0, 8) })
  }
  return t('sidebar.newSession')
}

function Section({
  title,
  count,
  action,
  children
}: {
  title: string
  count?: number
  action?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="section">
      <div className="section-head">
        <span className="section-title">
          {title}
          {count != null && count > 0 && <span className="section-count">{count}</span>}
        </span>
        {action}
      </div>
      <div className="section-items">{children}</div>
    </div>
  )
}
