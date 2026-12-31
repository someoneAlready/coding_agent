import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron'
import { IPC } from '@shared/ipc'
import type {
  AppSettings,
  ClaudeApi,
  ChromePreviewEvent,
  ContextUsage,
  CreateSessionOptions,
  CreateSpecOptions,
  HistoryResult,
  ImageAttachment,
  PermissionDecision,
  PermissionMode,
  SessionEventEnvelope,
  SessionSummary,
  SpecFileKind,
  TrashedSession
} from '@shared/types'

const api: ClaudeApi = {
  platform: process.platform,

  getRuntimeInfo: () => ipcRenderer.invoke(IPC.runtimeInfo),

  pickDirectory: () => ipcRenderer.invoke(IPC.pickDirectory),
  openPath: (path: string, cwd: string): Promise<void> => ipcRenderer.invoke(IPC.openPath, path, cwd),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke(IPC.openExternal, url),
  revealInFolder: (path: string, cwd: string): Promise<void> =>
    ipcRenderer.invoke(IPC.revealInFolder, path, cwd),
  statPath: (path: string, cwd: string): Promise<{ exists: boolean; isDirectory: boolean }> =>
    ipcRenderer.invoke(IPC.statPath, path, cwd),

  createSession: (options: CreateSessionOptions) => ipcRenderer.invoke(IPC.sessionCreate, options),
  closeSession: (localId: string) => ipcRenderer.invoke(IPC.sessionClose, localId),
  sendMessage: (localId, content, draft) => ipcRenderer.invoke(IPC.sessionSend, localId, content, draft),
  recallMessage: (localId, messageId) => ipcRenderer.invoke(IPC.sessionRecall, localId, messageId),
  resumeQueue: (localId) => ipcRenderer.invoke(IPC.sessionResumeQueue, localId),
  interrupt: (localId: string) => ipcRenderer.invoke(IPC.sessionInterrupt, localId),
  setPermissionMode: (localId: string, mode: PermissionMode) =>
    ipcRenderer.invoke(IPC.sessionSetPermissionMode, localId, mode),
  setModel: (localId: string, model: string) => ipcRenderer.invoke(IPC.sessionSetModel, localId, model),
  setEffort: (localId, effort) => ipcRenderer.invoke(IPC.sessionSetEffort, localId, effort),
  answerPermission: (payload: { requestId: string; sessionId: string; decision: PermissionDecision }) =>
    ipcRenderer.invoke(IPC.sessionAnswerPermission, payload),
  getContextUsage: (localId: string): Promise<ContextUsage | null> =>
    ipcRenderer.invoke(IPC.sessionContextUsage, localId),
  getSessionCost: (localId: string): Promise<string | null> => ipcRenderer.invoke(IPC.sessionCost, localId),
  watchChrome: (localId, name, listener) => {
    const id = crypto.randomUUID()
    const handler = (_event: unknown, subscription: string, event: ChromePreviewEvent): void => {
      if (subscription === id) listener(event)
    }
    ipcRenderer.on(IPC.chromePreview, handler)
    ipcRenderer.send(IPC.chromeWatch, id, localId, name)
    return {
      send: (stream, input) => ipcRenderer.send(IPC.chromeInput, id, stream, input),
      stop: () => {
        ipcRenderer.removeListener(IPC.chromePreview, handler)
        ipcRenderer.send(IPC.chromeStop, id)
      }
    }
  },
  listModels: (localId?: string) => ipcRenderer.invoke(IPC.sessionListModels, localId),
  listWorktrees: (cwd) => ipcRenderer.invoke(IPC.worktreeList, cwd),
  getWorktreeChanges: (localId) => ipcRenderer.invoke(IPC.worktreeChanges, localId),
  createWorktree: (cwd, name) => ipcRenderer.invoke(IPC.worktreeCreate, cwd, name),

  listSessions: (cwd: string): Promise<SessionSummary[]> => ipcRenderer.invoke(IPC.historyList, cwd),
  loadHistory: (cwd: string, sessionId: string): Promise<HistoryResult> =>
    ipcRenderer.invoke(IPC.historyLoad, cwd, sessionId),
  trashAdd: (cwd: string, sessionId: string): Promise<void> =>
    ipcRenderer.invoke(IPC.trashAdd, cwd, sessionId),
  trashList: (): Promise<TrashedSession[]> => ipcRenderer.invoke(IPC.trashList),
  trashRestore: (cwd: string, sessionId: string): Promise<void> =>
    ipcRenderer.invoke(IPC.trashRestore, cwd, sessionId),
  trashPurge: (cwd: string, sessionId: string): Promise<void> =>
    ipcRenderer.invoke(IPC.trashPurge, cwd, sessionId),
  forgetProject: (cwd: string): Promise<AppSettings> => ipcRenderer.invoke(IPC.projectForget, cwd),
  deleteProjectHistory: (cwd: string): Promise<{ removed: boolean; path: string | null }> =>
    ipcRenderer.invoke(IPC.projectDeleteHistory, cwd),
  getLocale: (): Promise<string> => ipcRenderer.invoke(IPC.getLocale),

  listSpecs: (cwd: string) => ipcRenderer.invoke(IPC.specList, cwd),
  getSpec: (cwd: string, specId: string) => ipcRenderer.invoke(IPC.specGet, cwd, specId),
  createSpec: (options: CreateSpecOptions) => ipcRenderer.invoke(IPC.specCreate, options),
  generateSpecPlan: (cwd: string, specId: string) =>
    ipcRenderer.invoke(IPC.specGenerate, cwd, specId),
  saveSpecFile: (cwd: string, specId: string, file: SpecFileKind, content: string) =>
    ipcRenderer.invoke(IPC.specSaveFile, cwd, specId, file, content),
  toggleSpecTask: (cwd: string, specId: string, line: number) =>
    ipcRenderer.invoke(IPC.specToggleTask, cwd, specId, line),
  deleteSpec: (cwd: string, specId: string) => ipcRenderer.invoke(IPC.specDelete, cwd, specId),
  specTaskPrompt: (cwd: string, specId: string, taskId: string) =>
    ipcRenderer.invoke(IPC.specTaskPrompt, cwd, specId, taskId),

  getSettings: (): Promise<AppSettings> => ipcRenderer.invoke(IPC.getSettings),
  saveSettings: (settings: Partial<AppSettings>): Promise<AppSettings> =>
    ipcRenderer.invoke(IPC.saveSettings, settings),
  setZoomFactor: (factor: number): void => webFrame.setZoomFactor(factor),
  readClipboardImage: (): Promise<ImageAttachment | null> => ipcRenderer.invoke(IPC.readClipboardImage),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  getPayload: (ref: string): Promise<string | null> => ipcRenderer.invoke(IPC.getPayload, ref),

  onSessionEvents: (listener: (batch: SessionEventEnvelope[]) => void) => {
    const handler = (_event: unknown, batch: SessionEventEnvelope[]): void => listener(batch)
    ipcRenderer.on(IPC.sessionEvent, handler)
    return () => ipcRenderer.removeListener(IPC.sessionEvent, handler)
  },

  onOpenSettings: (listener: () => void) => {
    const handler = (): void => listener()
    ipcRenderer.on(IPC.openSettings, handler)
    return () => ipcRenderer.removeListener(IPC.openSettings, handler)
  }
}

contextBridge.exposeInMainWorld('claude', api)
