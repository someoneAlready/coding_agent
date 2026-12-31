import { create } from 'zustand'
import type {
  AppSettings,
  ChatItem,
  ComposerDraft,
  ContextUsage,
  EffortLevel,
  ModelOption,
  PermissionMode,
  PermissionRequest,
  QueuedMessage,
  SessionEvent,
  SessionEventEnvelope,
  SessionInit,
  SessionSummary,
  SpecSummary,
  TurnResult
} from '@shared/types'

export interface PermissionPrompt extends PermissionRequest {
  /** For AskUserQuestion: the parsed question payload. */
  answers?: Record<string, string>
}

export interface SessionState {
  localId: string
  /** The CLI runs here, independently of sidebar grouping. */
  cwd: string
  projectCwd: string
  /** The source transcript ID is available before the CLI emits init. */
  resumeId: string | null
  init: SessionInit | null
  items: ChatItem[]
  queued: QueuedMessage[]
  queuePaused: boolean
  composerAction: 'send' | 'recall' | 'resume' | null
  composerError: string | null
  running: boolean
  thinkingTokens: number | null
  lastResult: TurnResult | null
  permission: PermissionPrompt | null
  notice: string | null
  exited: boolean
  contextUsage: ContextUsage | null
  model: string | null
  permissionMode: PermissionMode
  effort: EffortLevel | null
  effortUpdating: boolean
}

interface AppStore {
  booted: boolean
  binaryPath: string | null
  binaryVersion: string | null
  settings: AppSettings | null
  /** OS locale, used when settings.language is 'system'. */
  locale: string
  cwd: string | null
  sessions: SessionState[]
  activeId: string | null
  /** Session history per project cwd, loaded lazily when a project expands. */
  projectHistories: Record<string, SessionSummary[]>
  historyLoading: Record<string, boolean>
  /** Cached startup catalog, replaced by the latest CLI response. */
  models: ModelOption[]
  composerDrafts: Record<string, ComposerDraft>
  /** Specs for the current project. */
  specs: SpecSummary[]
  specsLoading: boolean
  /** Spec open in the right-hand pane, if any. */
  activeSpecId: string | null
  /** Project awaiting confirmation, if any. */
  pendingProjectDelete: { cwd: string; name: string; kind: 'forget' | 'deleteHistory' } | null

  setBoot: (binaryPath: string | null, binaryVersion: string | null, settings: AppSettings) => void
  setSettings: (settings: AppSettings) => void
  setLocale: (locale: string) => void
  setCwd: (cwd: string) => void
  setProjectHistory: (cwd: string, sessions: SessionSummary[]) => void
  setHistoryLoading: (cwd: string, loading: boolean) => void
  /** Drop a project's cached history entirely (forgotten / deleted). */
  clearProjectHistory: (cwd: string) => void
  setModels: (models: ModelOption[]) => void
  setSpecs: (specs: SpecSummary[]) => void
  setSpecsLoading: (loading: boolean) => void
  setActiveSpec: (specId: string | null) => void
  setActive: (localId: string) => void
  addSession: (state: SessionState) => void
  removeSession: (localId: string) => void
  applyEvents: (batch: SessionEventEnvelope[]) => void
  updateComposerDraft: (localId: string, update: (draft: ComposerDraft) => ComposerDraft) => void
  setComposerStatus: (localId: string, patch: Partial<Pick<SessionState, 'composerAction' | 'composerError'>>) => void
  setSessionEffort: (localId: string, patch: Partial<Pick<SessionState, 'effort' | 'effortUpdating'>>) => void
  setPermissionPrompt: (localId: string, prompt: PermissionPrompt | null) => void
  setContextUsage: (localId: string, usage: ContextUsage | null) => void
  setPendingProjectDelete: (
    target: { cwd: string; name: string; kind: 'forget' | 'deleteHistory' } | null
  ) => void
}

export const EMPTY_DRAFT: ComposerDraft = { text: '', attachments: [] }

const emptySession = (
  localId: string,
  cwd: string,
  permissionMode: PermissionMode,
  resumeId: string | null = null,
  projectCwd: string = cwd
): SessionState => ({
  localId,
  cwd,
  projectCwd,
  resumeId,
  init: null,
  items: [],
  queued: [],
  queuePaused: false,
  composerAction: null,
  composerError: null,
  running: false,
  thinkingTokens: null,
  lastResult: null,
  permission: null,
  notice: null,
  exited: false,
  contextUsage: null,
  model: null,
  permissionMode,
  effort: null,
  effortUpdating: false
})

export const useStore = create<AppStore>((set) => ({
  booted: false,
  binaryPath: null,
  binaryVersion: null,
  settings: null,
  locale: 'en',
  cwd: null,
  sessions: [],
  activeId: null,
  projectHistories: {},
  historyLoading: {},
  models: [],
  composerDrafts: {},
  specs: [],
  specsLoading: false,
  activeSpecId: null,
  pendingProjectDelete: null,

  setBoot: (binaryPath, binaryVersion, settings) =>
    set({ booted: true, binaryPath, binaryVersion, settings, models: settings.modelCatalog ?? [] }),

  setSettings: (settings) => set({ settings }),

  setLocale: (locale) => set({ locale }),

  setPendingProjectDelete: (pendingProjectDelete) => set({ pendingProjectDelete }),

  setCwd: (cwd) => set({ cwd }),

  setProjectHistory: (cwd, sessions) =>
    set((s) => ({ projectHistories: { ...s.projectHistories, [cwd]: sessions } })),

  setHistoryLoading: (cwd, loading) =>
    set((s) => {
      if (!loading) {
        if (!(cwd in s.historyLoading)) return s
        const next = { ...s.historyLoading }
        delete next[cwd]
        return { historyLoading: next }
      }
      return { historyLoading: { ...s.historyLoading, [cwd]: true } }
    }),

  clearProjectHistory: (cwd) =>
    set((s) => {
      if (!(cwd in s.projectHistories)) return s
      const histories = { ...s.projectHistories }
      delete histories[cwd]
      return { projectHistories: histories }
    }),

  setModels: (models) => set({ models }),

  setSpecs: (specs) => set({ specs }),
  setSpecsLoading: (specsLoading) => set({ specsLoading }),
  setActiveSpec: (activeSpecId) => set({ activeSpecId }),

  setActive: (activeId) => set({ activeId }),

  addSession: (state) => set((s) => ({ sessions: [...s.sessions, state], activeId: state.localId })),

  removeSession: (localId) =>
    set((s) => {
      const sessions = s.sessions.filter((x) => x.localId !== localId)
      const composerDrafts = { ...s.composerDrafts }
      delete composerDrafts[localId]
      return {
        sessions,
        composerDrafts,
        activeId: s.activeId === localId ? (sessions.at(-1)?.localId ?? null) : s.activeId
      }
    }),

  setSessionEffort: (localId, patch) =>
    set((s) => updateSession(s, localId, (session) => ({ ...session, ...patch }))),

  setPermissionPrompt: (localId, prompt) =>
    set((s) => updateSession(s, localId, (session) => ({ ...session, permission: prompt }))),

  setContextUsage: (localId, usage) =>
    set((s) => updateSession(s, localId, (session) => ({ ...session, contextUsage: usage }))),

  updateComposerDraft: (localId, update) =>
    set((s) => {
      if (!s.sessions.some((session) => session.localId === localId)) return s
      return {
        composerDrafts: {
          ...s.composerDrafts,
          [localId]: update(s.composerDrafts[localId] ?? EMPTY_DRAFT)
        }
      }
    }),

  setComposerStatus: (localId, patch) =>
    set((s) => updateSession(s, localId, (session) => ({ ...session, ...patch }))),

  applyEvents: (batch) =>
    set((s) => {
      // Fold a whole IPC batch into one state update so React renders once per
      // frame instead of once per delta.
      const bySession = new Map<string, SessionState>()
      for (const session of s.sessions) bySession.set(session.localId, session)
      let changed = false
      for (const envelope of batch) {
        const current = bySession.get(envelope.localId)
        if (!current) continue
        bySession.set(envelope.localId, reduceEvent(current, envelope.event))
        changed = true
      }
      if (!changed) return s
      return {
        sessions: s.sessions.map((session) => bySession.get(session.localId) ?? session)
      }
    })
}))

function updateSession(
  state: { sessions: SessionState[] },
  localId: string,
  fn: (session: SessionState) => SessionState
): { sessions: SessionState[] } {
  return {
    sessions: state.sessions.map((session) => (session.localId === localId ? fn(session) : session))
  }
}

function reduceEvent(session: SessionState, event: SessionEvent): SessionState {
  switch (event.type) {
    case 'init':
      return {
        ...session,
        init: event.init,
        model: event.init.model || session.model,
        permissionMode: (event.init.permissionMode as PermissionMode) || session.permissionMode
      }
    case 'item:add':
      return { ...session, items: [...session.items, event.item] }
    case 'item:update': {
      const index = session.items.findIndex((item) => item.id === event.item.id)
      if (index === -1) return { ...session, items: [...session.items, event.item] }
      const items = session.items.slice()
      items[index] = event.item
      return { ...session, items }
    }
    case 'queue:update':
      return { ...session, queued: event.queued, queuePaused: event.paused }
    case 'history:truncate': {
      const index = session.items.findIndex((item) => item.kind === 'user' && item.id === event.messageId)
      if (index === -1) return session
      return { ...session, items: session.items.slice(0, index), lastResult: null, contextUsage: null }
    }
    case 'result':
      return {
        ...session,
        lastResult: event.result,
        running: false,
        thinkingTokens: null
      }
    case 'status':
      return {
        ...session,
        running: event.state === 'running',
        exited: event.state === 'running' ? false : session.exited,
        thinkingTokens: event.thinkingTokens ?? null
      }
    case 'permission:request':
      return { ...session, permission: event.request }
    case 'permission:cancel':
      return session.permission?.requestId === event.requestId
        ? { ...session, permission: null }
        : session
    case 'notice':
      return { ...session, notice: event.text }
    case 'exit':
      return { ...session, running: false, exited: true, permission: null }
    case 'error':
      return { ...session, running: false, notice: event.message }
    default:
      return session
  }
}

export const newSessionState = emptySession

export function useActiveSession(): SessionState | null {
  return useStore((s) => s.sessions.find((session) => session.localId === s.activeId) ?? null)
}

export function getActiveSession(): SessionState | null {
  const { sessions, activeId } = useStore.getState()
  return sessions.find((session) => session.localId === activeId) ?? null
}
