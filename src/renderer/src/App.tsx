import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  PanelRightClose,
  PanelRightOpen,
  Settings,
  Trash2
} from 'lucide-react'
import type { AppSettings, EffortLevel, PermissionDecision, PermissionMode } from '@shared/types'
import { buildUserContent } from './lib/messageContent'
import { EMPTY_DRAFT, useStore, newSessionState, useActiveSession, type SessionState } from './store'
import { Sidebar } from './components/sidebar/Sidebar'
import { ChatView } from './components/chat/ChatView'
import { LinkCwdContext } from './components/chat/SmartLink'
import { Composer } from './components/composer/Composer'
import { RightPanelBody } from './components/panels/RightPanel'
import { ChromePanel } from './components/panels/ChromePanel'
import { SpecPanel } from './components/specs/SpecPanel'
import { PermissionDialog } from './components/permission/PermissionDialog'
import { SettingsDialog } from './components/settings/SettingsDialog'
import { ConfirmProjectDialog, type ConfirmKind } from './components/sidebar/ConfirmProjectDialog'
import { NewSessionDialog } from './components/sidebar/NewSessionDialog'
import { TrashDialog } from './components/trash/TrashDialog'
import { Button, IconButton, Spinner } from './components/common/Button'
import { basename } from './lib/format'
import { useT } from './i18n'
import appIcon from './assets/icon.png'

interface RecallTarget {
  localId: string
  messageId: string
  delivered: boolean
}

export default function App(): React.JSX.Element {
  const t = useT()
  const booted = useStore((s) => s.booted)
  const settings = useStore((s) => s.settings)
  const cwd = useStore((s) => s.cwd)
  const binaryPath = useStore((s) => s.binaryPath)
  const session = useActiveSession()
  const models = useStore((s) => s.models)
  const specs = useStore((s) => s.specs)
  const pendingDelete = useStore((s) => s.pendingProjectDelete)
  const setPendingDelete = useStore((s) => s.setPendingProjectDelete)
  const [showPanel, setShowPanel] = useState(true)
  const [panelTab, setPanelTab] = useState<'details' | 'specs' | 'chrome'>('details')
  const showChrome = useCallback(() => {
    // Never unmount the specs editor while a draft is open.
    setPanelTab((current) => current === 'details' ? 'chrome' : current)
  }, [])
  const [showSettings, setShowSettings] = useState(false)
  const [showTrash, setShowTrash] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [newSessionProject, setNewSessionProject] = useState<string | null>(null)
  const [recallTarget, setRecallTarget] = useState<RecallTarget | null>(null)
  const appliedTheme = useRef<string | null>(null)
  const conversationRef = useRef<HTMLDivElement>(null)
  const historyRequests = useRef(new Map<string, Promise<void>>())
  const resuming = useRef(new Set<string>())

  const loadingModels = useRef(false)
  const loadModels = useCallback(async (refresh = false) => {
    const { models, activeId } = useStore.getState()
    if (loadingModels.current || (!refresh && models.length)) return
    loadingModels.current = true
    try {
      const info = await window.claude.listModels(refresh ? undefined : activeId ?? undefined)
      if (info?.models.length) useStore.getState().setModels(info.models)
    } catch {
      /* keep the cached or built-in list */
    } finally {
      loadingModels.current = false
    }
  }, [])

  /* ---------------- boot ---------------- */

  useEffect(() => {
    void (async () => {
      // Wait for the CLI probe: the renderer typically boots before it finishes.
      let runtime = await window.claude.getRuntimeInfo()
      for (let i = 0; i < 20 && !runtime.binaryPath; i++) {
        await new Promise((r) => setTimeout(r, 250))
        runtime = await window.claude.getRuntimeInfo()
      }
      const [loaded, locale] = await Promise.all([
        window.claude.getSettings(),
        window.claude.getLocale()
      ])
      useStore.getState().setLocale(locale)
      useStore.getState().setBoot(runtime.binaryPath, runtime.version, loaded)
      // Refresh independently of project history and any active session.
      void loadModels(true)
      const lastProject = loaded.recentProjects[0]?.cwd ?? null
      if (lastProject) await openProject(lastProject)
    })()
    // openProject is stable via useCallback; run this once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!settings) return
    if (appliedTheme.current === settings.theme) return
    appliedTheme.current = settings.theme
    if (settings.theme === 'system') document.documentElement.removeAttribute('data-theme')
    else document.documentElement.setAttribute('data-theme', settings.theme)
  }, [settings])

  // Font size maps to a Chromium zoom so every px-based size in the UI scales.
  useEffect(() => {
    const size = settings?.fontSize ?? 14
    window.claude.setZoomFactor(size / 14)
  }, [settings?.fontSize])

  // Keep the document language in sync so the OS picks the right fonts.
  useEffect(() => {
    document.documentElement.lang = useStore.getState().locale.startsWith('zh') ? 'zh-CN' : 'en'
  }, [settings?.language])

  /* ---------------- event stream ---------------- */

  useEffect(() => {
    return window.claude.onSessionEvents((batch) => {
      useStore.getState().applyEvents(batch)
    })
  }, [])

  useEffect(() => window.claude.onOpenSettings(() => setShowSettings(true)), [])

  /* ---------------- actions ---------------- */

  /** Reuse cached or in-flight history when a project is opened again. */
  const loadProjectHistory = useCallback(async (target: string, force = false) => {
    const requests = historyRequests.current
    const store = useStore.getState()
    if (!force) {
      const pending = requests.get(target)
      if (pending) return pending
      if (store.projectHistories[target]) return
    }
    store.setHistoryLoading(target, true)
    const request = window.claude
      .listSessions(target)
      .then((history) => {
        // A refresh after deleting/restoring can supersede an older scan.
        if (requests.get(target) === request) store.setProjectHistory(target, history)
      })
      .catch(() => {
        // Preserve any cached history and allow retry.
      })
      .finally(() => {
        if (requests.get(target) !== request) return
        requests.delete(target)
        store.setHistoryLoading(target, false)
      })
    requests.set(target, request)
    return request
  }, [])

  const clearProjectHistory = useCallback((target: string) => {
    historyRequests.current.delete(target)
    const store = useStore.getState()
    store.setHistoryLoading(target, false)
    store.clearProjectHistory(target)
  }, [])

  /** Re-load history for every project already expanded in the sidebar. */
  const refreshAllHistories = useCallback(async () => {
    const { cwd: current, projectHistories } = useStore.getState()
    const targets = new Set(Object.keys(projectHistories))
    if (current) targets.add(current)
    await Promise.all([...targets].map((target) => loadProjectHistory(target, true)))
  }, [loadProjectHistory])

  const openProject = useCallback(
    async (nextCwd: string) => {
      const store = useStore.getState()
      if (store.cwd === nextCwd) return loadProjectHistory(nextCwd)
      store.setCwd(nextCwd)
      await Promise.all([
        loadProjectHistory(nextCwd),
        window.claude
          .listSpecs(nextCwd)
          .then((specs) => useStore.getState().setSpecs(specs))
          .catch(() => useStore.getState().setSpecs([]))
      ])
      await window.claude.saveSettings({
        recentProjects: [
          { cwd: nextCwd, lastOpened: Date.now() },
          ...(useStore.getState().settings?.recentProjects ?? []).filter((p) => p.cwd !== nextCwd)
        ].slice(0, 20)
      })
      // Only refresh settings here. Re-calling setBoot would overwrite the CLI
      // path with whatever this closure captured (null on first mount).
      useStore.getState().setSettings(await window.claude.getSettings())
    },
    [loadProjectHistory]
  )

  const pickDirectory = useCallback(async () => {
    const selected = await window.claude.pickDirectory()
    if (selected) await openProject(selected)
  }, [openProject])

  const startSession = useCallback(
    async ({ cwd: target, projectCwd, resume: resumeId }: { cwd: string; projectCwd: string; resume?: string }) => {
      const store = useStore.getState()
      if (resumeId) {
        const existing = store.sessions.find(
          (session) => session.cwd === target &&
            (session.resumeId === resumeId || session.init?.claudeSessionId === resumeId)
        )
        if (existing) {
          store.setActive(existing.localId)
          return
        }
        if (resuming.current.has(resumeId)) return
        resuming.current.add(resumeId)
      }
      setBusy(true)
      setError(null)
      try {
        // Read the transcript before registering a live session; a failed read
        // must not leave an invisible entry that excludes it from history.
        const history = resumeId ? await window.claude.loadHistory(target, resumeId) : null
        const permissionMode = useStore.getState().settings?.permissionMode ?? 'default'
        const created = await window.claude.createSession({ cwd: target, projectCwd, permissionMode, resume: resumeId })
        const state = newSessionState(created.localId, created.cwd, permissionMode, resumeId, projectCwd)
        if (history) state.items = history.items
        store.addSession(state)
      } catch (caught) {
        if (!resumeId) throw caught // Keep creation errors inside the Worktree dialog.
        setError(caught instanceof Error ? caught.message : String(caught))
      } finally {
        if (resumeId) resuming.current.delete(resumeId)
        setBusy(false)
      }
    },
    []
  )

  const send = (localId: string): void => {
    void runComposerAction(localId, 'send', async (current) => {
      if (current.effortUpdating) return
      const store = useStore.getState()
      const draft = store.composerDrafts[localId] ?? EMPTY_DRAFT
      const content = buildUserContent(draft.text.trim(), draft.attachments)
      if (content.length === 0) return
      await window.claude.sendMessage(localId, content, draft)
      store.updateComposerDraft(localId, (latest) => ({
        text: '',
        attachments: latest.attachments.slice(draft.attachments.length)
      }))
    })
  }

  const sendCommitPrompt = (localId: string): void => {
    void runComposerAction(localId, 'send', async (current) => {
      if (current.effortUpdating || current.queuePaused) return
      await window.claude.sendMessage(localId, [{ type: 'text', text: '提交当前branch代码' }])
    })
  }

  const recall = ({ localId, messageId, delivered }: RecallTarget): void => {
    setRecallTarget(null)
    void runComposerAction(localId, 'recall', async (current) => {
      const available = delivered
        ? !current.exited && current.items.some((item) => item.id === messageId && item.kind === 'user' && item.editable)
        : current.queued.some((item) => item.id === messageId)
      if (!available) throw new Error(t('recall.unavailable'))
      const store = useStore.getState()
      const previous = store.composerDrafts[localId] ?? EMPTY_DRAFT
      const draft = await window.claude.recallMessage(localId, messageId)
      store.updateComposerDraft(localId, (latest) => ({
        ...draft,
        // An attachment read started before recall may have just finished.
        attachments: [...draft.attachments, ...latest.attachments.slice(previous.attachments.length)]
      }))
    })
  }

  const requestRecall = (localId: string, messageId: string, delivered: boolean): void => {
    const target = { localId, messageId, delivered }
    const draft = useStore.getState().composerDrafts[localId] ?? EMPTY_DRAFT
    if (delivered || draft.text || draft.attachments.length) setRecallTarget(target)
    else recall(target)
  }

  const interrupt = async (localId: string): Promise<void> => {
    try {
      await window.claude.interrupt(localId)
    } catch (caught) {
      useStore.getState().setComposerStatus(localId, { composerError: errorText(caught) })
    }
  }

  const answerPermission = useCallback(
    async (decision: PermissionDecision) => {
      if (!session?.permission) return
      const requestId = session.permission.requestId
      useStore.getState().setPermissionPrompt(session.localId, null)
      await window.claude.answerPermission({
        requestId,
        sessionId: session.localId,
        decision
      })
    },
    [session]
  )

  const changeMode = useCallback(
    async (mode: PermissionMode) => {
      if (!session) return
      try {
        await window.claude.setPermissionMode(session.localId, mode)
        // The CLI echoes the authoritative mode in the next init frame.
        useStore.getState().applyEvents([
          {
            localId: session.localId,
            event: {
              type: 'init',
              init: {
                ...(session.init ?? {
                  claudeSessionId: '',
                  cwd: session.cwd,
                  model: session.model ?? '',
                  tools: [],
                  slashCommands: [],
                  mcpServers: [],
                  agents: []
                }),
                permissionMode: mode
              }
            }
          }
        ])
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught))
      }
    },
    [session]
  )

  const changeModel = useCallback(
    async (model: string) => {
      if (!session) return
      try {
        await window.claude.setModel(session.localId, model)
        // Echo the choice right away; the CLI's next init frame carries the
        // resolved model id and overwrites this.
        useStore.getState().applyEvents([
          {
            localId: session.localId,
            event: {
              type: 'init',
              init: {
                ...(session.init ?? {
                  claudeSessionId: '',
                  cwd: session.cwd,
                  model: '',
                  permissionMode: session.permissionMode,
                  tools: [],
                  slashCommands: [],
                  mcpServers: [],
                  agents: []
                }),
                model
              }
            }
          }
        ])
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught))
      }
    },
    [session]
  )

  const changeEffort = useCallback(async (effort: EffortLevel | null) => {
    if (!session) return
    const store = useStore.getState()
    const current = store.sessions.find(({ localId }) => localId === session.localId)
    if (!current || current.running || current.effortUpdating || current.effort === effort) return
    store.setSessionEffort(current.localId, { effortUpdating: true })
    setError(null)
    try {
      await window.claude.setEffort(current.localId, effort)
      store.setSessionEffort(current.localId, { effort })
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      store.setSessionEffort(current.localId, { effortUpdating: false })
    }
  }, [session])

  /** Specs run each task in a dedicated session. */
  const runSpecTask = useCallback(async (prompt: string) => {
    const target = useStore.getState().cwd
    if (!target) return
    try {
      const created = await window.claude.createSession({
        cwd: target,
        permissionMode: useStore.getState().settings?.permissionMode ?? 'default'
      })
      useStore
        .getState()
        .addSession(
          newSessionState(
            created.localId,
            target,
            useStore.getState().settings?.permissionMode ?? 'default'
          )
        )
      await window.claude.sendMessage(created.localId, [{ type: 'text', text: prompt }])
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    }
  }, [])

  const saveSettings = useCallback(async (patch: Partial<AppSettings>) => {
    const next = await window.claude.saveSettings(patch)
    useStore.getState().setSettings(next)
  }, [])

  /* ---------------- project deletion ---------------- */

  const forgetProject = useCallback(async (projectCwd: string) => {
    const next = await window.claude.forgetProject(projectCwd)
    useStore.getState().setSettings(next)
    clearProjectHistory(projectCwd)
    // The open project keeps working; only the sidebar entry disappears.
  }, [clearProjectHistory])

  const deleteProjectHistory = useCallback(
    async (projectCwd: string) => {
      const result = await window.claude.deleteProjectHistory(projectCwd)
      if (!result.removed) {
        setError(`Could not delete transcripts${result.path ? ` at ${result.path}` : ''}.`)
        return
      }
      const next = await window.claude.forgetProject(projectCwd)
      useStore.getState().setSettings(next)
      clearProjectHistory(projectCwd)
    },
    [clearProjectHistory]
  )

  const confirmProjectAction = useCallback(
    async (kind: ConfirmKind) => {
      const target = useStore.getState().pendingProjectDelete
      setPendingDelete(null)
      if (!target) return
      if (kind === 'forget') await forgetProject(target.cwd)
      else await deleteProjectHistory(target.cwd)
    },
    [deleteProjectHistory, forgetProject, setPendingDelete]
  )

  /* ---------------- render ---------------- */

  if (!booted) {
    return (
      <div className="boot">
        <Spinner size={18} />
        <span>{t('app.starting')}</span>
      </div>
    )
  }

  if (!binaryPath) {
    return <MissingCli onRetry={() => window.location.reload()} />
  }

  const visibleError = session?.composerError ?? error

  return (
    <div className="app">
      <div className="titlebar" />

      <div className="app-body">
        <Sidebar
          settings={settings}
          onPickDirectory={pickDirectory}
          onNewSession={() => setNewSessionProject(cwd)}
          onResumeSession={(projectCwd, directory, sessionId) => void startSession({
            cwd: directory, projectCwd, resume: sessionId
          })}
          onRefreshHistory={() => void refreshAllHistories()}
          onLoadHistory={loadProjectHistory}
          onSwitchProject={(next) => void openProject(next)}
          onForgetProject={(projectCwd) =>
            setPendingDelete({ cwd: projectCwd, name: basename(projectCwd), kind: 'forget' })
          }
          onDeleteProjectHistory={(projectCwd) =>
            setPendingDelete({
              cwd: projectCwd,
              name: basename(projectCwd),
              kind: 'deleteHistory'
            })
          }
          onOpenSpecs={(specId) => {
            setShowPanel(true)
            setPanelTab('specs')
            if (specId) useStore.getState().setActiveSpec(specId)
          }}
        />

        <main className="main">
          <header className="main-head">
            <div className="main-head-left">
              <span className="main-title">{cwd ? basename(cwd) : t('app.name')}</span>
              {session?.running && (
                <span className="running-pill">
                  <Spinner size={9} /> {t('main.working')}
                  {session.thinkingTokens
                    ? ` · ${t('main.tokens', { count: session.thinkingTokens })}`
                    : ''}
                </span>
              )}
            </div>
            <div className="main-head-right">
              <IconButton
                label={t('trash.open')}
                onClick={() => setShowTrash(true)}
                title={t('trash.open')}
              >
                <Trash2 size={15} />
              </IconButton>
              <IconButton
                label={t('settings.open')}
                onClick={() => setShowSettings(true)}
                className=""
                title={t('settings.open')}
              >
                <Settings size={15} />
              </IconButton>
              <IconButton
                label={showPanel ? t('main.hideDetails') : t('main.showDetails')}
                onClick={() => setShowPanel((v) => !v)}
                className={showPanel ? 'is-on' : ''}
              >
                {showPanel ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}
              </IconButton>
            </div>
          </header>

          {visibleError && (
            <div className="error-bar" role="alert">
              <AlertTriangle size={13} />
              <span>{visibleError}</span>
              <button type="button" onClick={() => {
                if (session?.composerError) useStore.getState().setComposerStatus(session.localId, { composerError: null })
                else setError(null)
              }}>
                {t('common.dismiss')}
              </button>
            </div>
          )}

          <div className="stage" ref={conversationRef}>
            {session ? (
              <LinkCwdContext value={session.cwd}>
                <ChatView
                  session={session}
                  showThinking={settings?.showThinking ?? true}
                  onRecall={(id) => requestRecall(session.localId, id, true)}
                />
                <Composer
                  key={session.localId}
                  dropAreaRef={conversationRef}
                  session={session}
                  models={models}
                  onLoadModels={() => void loadModels()}
                  onSend={() => send(session.localId)}
                  onInterrupt={() => void interrupt(session.localId)}
                  onRecallQueued={(id) => requestRecall(session.localId, id, false)}
                  onResumeQueue={() => void runComposerAction(session.localId, 'resume', () =>
                    window.claude.resumeQueue(session.localId))}
                  onChangeMode={(mode) => void changeMode(mode)}
                  onChangeModel={(model) => void changeModel(model)}
                  onChangeEffort={(effort) => void changeEffort(effort)}
                  onNewSession={() => setNewSessionProject(session.projectCwd)}
                />
              </LinkCwdContext>
            ) : (
              <NoSession
                cwd={cwd}
                busy={busy}
                onPick={pickDirectory}
                onStart={() => setNewSessionProject(cwd)}
              />
            )}
          </div>
        </main>

        {showPanel && cwd && (
          <aside className="right-panel">
            <div className="panel-tabs">
              <button
                type="button"
                className={`panel-tab ${panelTab === 'details' ? 'is-active' : ''}`}
                onClick={() => setPanelTab('details')}
              >
                {t('panel.context')}
              </button>
              <button
                type="button"
                className={`panel-tab ${panelTab === 'specs' ? 'is-active' : ''}`}
                onClick={() => setPanelTab('specs')}
              >
                {t('sidebar.specs')}
                {specs.length > 0 && <span className="section-count">{specs.length}</span>}
              </button>
              <button
                type="button"
                className={`panel-tab ${panelTab === 'chrome' ? 'is-active' : ''}`}
                onClick={() => setPanelTab('chrome')}
              >
                Chrome
              </button>
            </div>
            <ChromePanel
              key={session?.localId}
              localId={session?.localId}
              running={!!session?.running}
              visible={panelTab === 'chrome'}
              onDetected={showChrome}
            />
            {panelTab === 'details' ? (
              session ? (
                <RightPanelBody session={session} onCommit={sendCommitPrompt} />
              ) : (
                <div className="panel-body">
                  <div className="panel-empty">{t('common.notLoaded')}</div>
                </div>
              )
            ) : panelTab === 'specs' ? (
              <LinkCwdContext value={cwd}>
                <SpecPanel cwd={cwd} onRunTask={(prompt) => void runSpecTask(prompt)} />
              </LinkCwdContext>
            ) : null}
          </aside>
        )}
      </div>

      {session?.permission && (
        <PermissionDialog prompt={session.permission} onAnswer={(d) => void answerPermission(d)} />
      )}

      {recallTarget && session?.localId === recallTarget.localId && (
        <RecallDialog
          target={recallTarget}
          onConfirm={() => recall(recallTarget)}
          onCancel={() => setRecallTarget(null)}
        />
      )}

      {newSessionProject && (
        <NewSessionDialog
          key={newSessionProject}
          cwd={newSessionProject}
          onCancel={() => setNewSessionProject(null)}
          onStart={async (directory) => {
            await startSession({ cwd: directory, projectCwd: newSessionProject })
            setNewSessionProject(null)
          }}
        />
      )}

      {pendingDelete && (
        <ConfirmProjectDialog
          kind={pendingDelete.kind}
          name={pendingDelete.name}
          onConfirm={() => void confirmProjectAction(pendingDelete.kind)}
          onCancel={() => setPendingDelete(null)}
        />
      )}

      {showSettings && settings && (
        <SettingsDialog
          settings={settings}
          onChange={(patch) => void saveSettings(patch)}
          onClose={() => setShowSettings(false)}
        />
      )}

      {showTrash && (
        <TrashDialog
          onClose={() => setShowTrash(false)}
          onRestored={() => void refreshAllHistories()}
        />
      )}
    </div>
  )
}

function errorText(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught)
}

async function runComposerAction(
  localId: string,
  action: NonNullable<SessionState['composerAction']>,
  run: (session: SessionState) => Promise<void>
): Promise<void> {
  const store = useStore.getState()
  const current = store.sessions.find((item) => item.localId === localId)
  if (!current || current.composerAction) return
  store.setComposerStatus(localId, { composerAction: action, composerError: null })
  try {
    await run(current)
    store.setComposerStatus(localId, { composerAction: null })
  } catch (caught) {
    store.setComposerStatus(localId, { composerAction: null, composerError: errorText(caught) })
  }
}

function RecallDialog({ target, onConfirm, onCancel }: {
  target: RecallTarget
  onConfirm: () => void
  onCancel: () => void
}): React.JSX.Element {
  const t = useT()
  const ref = useRef<HTMLDialogElement>(null)
  const draft = useStore((s) => s.composerDrafts[target.localId] ?? EMPTY_DRAFT)
  const hasDraft = !!draft.text || draft.attachments.length > 0

  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])

  return (
    <dialog
      ref={ref}
      className="modal recall-dialog"
      aria-labelledby="recall-title"
      aria-describedby="recall-description"
      onCancel={(event) => {
        event.preventDefault()
        onCancel()
      }}
    >
      <header className="modal-head">
        {target.delivered && <AlertTriangle size={16} className="modal-icon" />}
        <div className="modal-title" id="recall-title">
          {t(target.delivered ? 'recall.sentTitle' : 'recall.queuedTitle')}
        </div>
      </header>
      <div className="modal-body" id="recall-description">
        <p className="confirm-body">{t(target.delivered ? 'recall.sentBody' : 'recall.queuedBody')}</p>
        {hasDraft && <p className="confirm-body recall-draft-warning">{t('recall.replaceDraft')}</p>}
      </div>
      <footer className="modal-foot recall-actions">
        <Button onClick={onCancel}>{t('common.cancel')}</Button>
        <Button variant={target.delivered || hasDraft ? 'danger' : 'primary'} onClick={onConfirm}>
          {t(hasDraft ? 'recall.replaceAndEdit' : 'recall.confirm')}
        </Button>
      </footer>
    </dialog>
  )
}

function NoSession({
  cwd,
  busy,
  onPick,
  onStart
}: {
  cwd: string | null
  busy: boolean
  onPick: () => void
  onStart: () => void
}): React.JSX.Element {
  const t = useT()
  return (
    <div className="no-session">
      <img className="no-session-mark" src={appIcon} alt="" />
      <h1>{t('app.name')}</h1>
      <p className="no-session-sub">
        {cwd ? t('noSession.project', { path: cwd }) : t('noSession.choose')}
      </p>
      <div className="no-session-actions">
        <button type="button" className="primary-action" onClick={onPick}>
          {t('noSession.chooseFolder')}
        </button>
        {cwd && (
          <button type="button" className="secondary-action" onClick={onStart} disabled={busy}>
            {busy ? t('noSession.starting') : t('noSession.start')}
          </button>
        )}
      </div>
    </div>
  )
}

function MissingCli({ onRetry }: { onRetry: () => void }): React.JSX.Element {
  const t = useT()
  return (
    <div className="no-session">
      <div className="no-session-mark">!</div>
      <h1>{t('missing.title')}</h1>
      <p className="no-session-sub">{t('missing.body')}</p>
      <div className="no-session-actions">
        <button type="button" className="primary-action" onClick={onRetry}>
          {t('missing.rescan')}
        </button>
      </div>
    </div>
  )
}
