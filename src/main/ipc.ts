import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'
import { statSync } from 'node:fs'
import { IPC } from '@shared/ipc'
import { EFFORT_LEVELS } from '@shared/types'
import type {
  AppSettings,
  ComposerDraft,
  ContextUsage,
  CreateSessionOptions,
  CreateSpecOptions,
  EffortLevel,
  ImageAttachment,
  LocalSession,
  PermissionDecision,
  PermissionMode,
  SessionEventEnvelope,
  SessionSummary,
  HistoryResult,
  RuntimeInfo as RuntimeInfoView,
  SpecFileKind,
  TrashedSession,
  UsageInfo,
  WorktreeContext
} from '@shared/types'

import { SessionManager, buildSessionEnv } from './claude/SessionManager'
import { cachedModelCatalog } from './claude/models'
import { EventBus } from './eventBus'
import { watchChrome } from './chromePreview'
import { readPayload } from './payloadStore'
import { loadSettings, forgetProject, rememberProject, saveSettings } from './settings'
import { canonicalCwd, deleteProjectHistory, loadHistory } from './claude/sessionStore'
import { createWorktree, listWorktrees } from './worktrees'
import { getWorktreeChanges } from './worktreeChanges'
import { listProjectHistory } from './claude/sessionHistory'
import { listTrashedSessions, purgeProjectTrash, purgeSession, restoreSession, trashSession } from './claude/trashStore'
import {
  createSpec,
  deleteProjectSpecs,
  deleteSpec,
  getSpec,
  listSpecs,
  saveSpecFile,
  toggleSpecTask
} from './specs/store'
import { generateSpecPlan } from './specs/generate'
import { probeVersionAsync, resolveClaudeBinary, type ResolvedBinary } from './claude/resolveBinary'

export interface RuntimeInfo {
  binary: ResolvedBinary | null
  manager: SessionManager | null
}

let runtime: RuntimeInfo = { binary: null, manager: null }
let runtimeReady: Promise<RuntimeInfo> | null = null

export async function initRuntime(): Promise<RuntimeInfo> {
  if (runtimeReady) return runtimeReady
  runtimeReady = (async () => {
    const settings = loadSettings()
    const resolved = resolveClaudeBinary(settings.claudeBinary)
    if (!resolved) {
      runtime = { binary: null, manager: null }
      return runtime
    }
    const version = await probeVersionAsync(resolved.path)
    const binary: ResolvedBinary = { ...resolved, version }
    const env = buildSessionEnv(binary.path)
    if (process.platform === 'darwin' && process.arch === 'arm64') {
      // Use the standalone shell rather than launching Google Chrome.app (even headless).
      const dir = app.isPackaged
        ? join(process.resourcesPath, 'browser-engine')
        : join(app.getAppPath(), 'node_modules/.cache/ca-chrome/chrome-headless-shell-mac-arm64')
      env.AGENT_BROWSER_EXECUTABLE_PATH = join(dir, 'chrome-headless-shell')
    }
    runtime = { binary, manager: new SessionManager(binary.path, env) }
    return runtime
  })()
  return runtimeReady
}

/** Renderer calls this on boot; it waits for the probe instead of racing it. */
export async function awaitRuntime(): Promise<RuntimeInfo> {
  return runtimeReady ?? initRuntime()
}

export function getRuntime(): RuntimeInfo {
  return runtime
}

export function registerIpc(getWindow: () => BrowserWindow | null): void {
  ipcMain.handle(IPC.runtimeInfo, async (): Promise<RuntimeInfoView> => {
    const info = await awaitRuntime()
    // Bind the bus to the manager if init happened after the window was wired.
    refreshBridge()
    return { binaryPath: info.binary?.path ?? null, version: info.binary?.version ?? null }
  })

  ipcMain.handle(IPC.pickDirectory, async () => {
    const win = getWindow()
    const result = win
      ? await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] })
      : await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
    if (result.canceled || !result.filePaths.length) return null
    return result.filePaths[0]
  })

  ipcMain.handle(IPC.openPath, async (_event, path: string, cwd: string): Promise<void> => {
    await shell.openPath(resolveTargetPath(path, cwd))
  })

  ipcMain.handle(IPC.openExternal, async (_event, url: string): Promise<void> => {
    if (!/^https?:\/\//i.test(url)) throw new Error('Refusing to open non-http URL')
    await shell.openExternal(url)
  })

  ipcMain.handle(IPC.revealInFolder, async (_event, path: string, cwd: string): Promise<void> => {
    shell.showItemInFolder(resolveTargetPath(path, cwd))
  })

  ipcMain.handle(IPC.statPath, (_event, path: string, cwd: string): { exists: boolean; isDirectory: boolean } => {
    try {
      const stat = statSync(resolveTargetPath(path, cwd))
      return { exists: true, isDirectory: stat.isDirectory() }
    } catch {
      return { exists: false, isDirectory: false }
    }
  })

  ipcMain.handle(IPC.getSettings, () => loadSettings())
  ipcMain.handle(IPC.saveSettings, (_event, patch: Partial<AppSettings>) => saveSettings(patch))

  ipcMain.handle(IPC.readClipboardImage, async (): Promise<ImageAttachment | null> => {
    try {
      const items = await clipboard.read()
      for (const item of items) {
        const imageType = item.types.find((type) => type.startsWith('image/'))
        if (!imageType) continue
        const blob = (await item.getType(imageType)) as Blob
        const buffer = Buffer.from(await blob.arrayBuffer())
        if (!buffer.length) continue
        return { mediaType: imageType, data: buffer.toString('base64') }
      }
    } catch {
      /* clipboard may be unavailable */
    }
    return null
  })

  ipcMain.handle(IPC.worktreeList, (_event, cwd: string) => getWorktreeContext(cwd))
  ipcMain.handle(IPC.worktreeCreate, (_event, cwd: string, name: string) => createWorktree(cwd, name))
  ipcMain.handle(IPC.worktreeChanges, (_event, localId: string) => {
    const session = runtime.manager?.get(localId)
    return session ? getWorktreeChanges(session.cwd) : null
  })

  ipcMain.handle(IPC.sessionCreate, async (_event, options: CreateSessionOptions): Promise<LocalSession> => {
    const manager = runtime.manager
    if (!manager) throw new Error('claude CLI was not found on this machine.')
    const projectCwd = options.projectCwd ?? options.cwd
    if (projectCwd !== options.cwd) {
      const { worktrees } = await getWorktreeContext(projectCwd)
      if (!worktrees.some((tree) => canonicalCwd(tree.path) === canonicalCwd(options.cwd))) {
        throw new Error('The selected worktree is no longer available in this repository.')
      }
    }
    if (!statSync(options.cwd, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error('The working directory is no longer available.')
    }
    rememberProject(projectCwd)
    return manager.create(randomUUID(), options)
  })

  // Only the foreground conversation can subscribe; never accept a path or port from the renderer.
  let preview: { id: string; localId: string } & ReturnType<typeof watchChrome> | undefined
  ipcMain.on(IPC.chromeWatch, ({ sender }, id: string, localId: string, name: string | null) => {
    if (sender !== getWindow()?.webContents || !runtime.manager?.get(localId)) return
    preview?.stop()
    const subscription = watchChrome(localId, name, (event) => {
      if (!sender.isDestroyed()) sender.send(IPC.chromePreview, id, event)
    })
    const stop = (): void => {
      subscription.stop()
      sender.off('destroyed', stop)
      sender.off('did-start-loading', stop)
      preview = undefined
    }
    preview = { id, localId, stop, send: subscription.send }
    sender.once('destroyed', stop)
    sender.once('did-start-loading', stop)
  })
  ipcMain.on(IPC.chromeInput, ({ sender }, id: string, stream: number, input) => {
    if (sender === getWindow()?.webContents && preview?.id === id) preview.send(stream, input)
  })
  ipcMain.on(IPC.chromeStop, ({ sender }, id: string) => {
    if (sender === getWindow()?.webContents && preview?.id === id) preview.stop()
  })

  ipcMain.handle(IPC.sessionClose, (_event, localId: string) => {
    if (preview?.localId === localId) preview.stop()
    runtime.manager?.close(localId)
  })

  ipcMain.handle(IPC.sessionSend, (_event, localId: string, content: unknown[], draft?: ComposerDraft) => {
    const session = runtime.manager?.get(localId)
    if (!session) throw new Error('Unknown session')
    session.sendRawContent(content, draft)
  })

  ipcMain.handle(IPC.sessionRecall, (_event, localId: string, messageId: string) => {
    const session = runtime.manager?.get(localId)
    if (!session) throw new Error('Unknown session')
    return session.recallMessage(messageId)
  })

  ipcMain.handle(IPC.sessionResumeQueue, (_event, localId: string) => {
    const session = runtime.manager?.get(localId)
    if (!session) throw new Error('Unknown session')
    session.resumeQueue()
  })

  ipcMain.handle(IPC.sessionInterrupt, async (_event, localId: string) => {
    await runtime.manager?.get(localId)?.interrupt()
  })

  ipcMain.handle(IPC.sessionSetPermissionMode, async (_event, localId: string, mode: PermissionMode) => {
    await runtime.manager?.get(localId)?.setPermissionMode(mode)
    saveSettings({ permissionMode: mode })
  })

  ipcMain.handle(IPC.sessionSetModel, async (_event, localId: string, model: string) => {
    await runtime.manager?.get(localId)?.setModel(model)
    saveSettings({ model })
  })

  ipcMain.handle(IPC.sessionSetEffort, async (_event, localId: string, effort: EffortLevel | null) => {
    if (effort !== null && !EFFORT_LEVELS.includes(effort)) throw new Error('Invalid effort level')
    const session = runtime.manager?.get(localId)
    if (!session) throw new Error('Unknown session')
    await session.setEffort(effort)
  })

  ipcMain.handle(
    IPC.sessionAnswerPermission,
    (_event, payload: { requestId: string; sessionId: string; decision: PermissionDecision }) => {
      runtime.manager?.get(payload.sessionId)?.answerPermission(payload.requestId, payload.decision)
    }
  )

  ipcMain.handle(IPC.sessionContextUsage, async (_event, localId: string): Promise<ContextUsage | null> => {
    return (await runtime.manager?.get(localId)?.getContextUsage()) ?? null
  })

  ipcMain.handle(IPC.sessionCost, async (_event, localId: string): Promise<string | null> => {
    return (await runtime.manager?.get(localId)?.getSessionCost()) ?? null
  })

  ipcMain.handle(IPC.sessionListModels, async (_event, localId?: string): Promise<UsageInfo | null> => {
    const { manager } = await awaitRuntime()
    if (localId) {
      const info = await manager?.get(localId)?.listModels().catch(() => null)
      const available = info ?? cachedModelCatalog()
      if (available) return available
    }
    // A request without a session id is a fresh global refresh, even on cache hits.
    return manager ? manager.refreshModels() : cachedModelCatalog()
  })

  ipcMain.handle(IPC.historyList, async (_event, cwd: string): Promise<SessionSummary[]> => {
    const { current, worktrees } = await getWorktreeContext(cwd)
    const directories = [cwd, ...worktrees.filter((tree) => tree !== current).map((tree) => tree.path)]
    const histories = await Promise.all(directories.map(async (directory) => {
      const sessions = await listProjectHistory(directory, () => runtime.manager?.historyIds(directory) ?? [])
      return sessions.map((session) => ({ ...session, cwd: directory }))
    }))
    const seen = new Set<string>()
    return histories.flat().sort((a, b) => b.lastModified - a.lastModified).filter(({ sessionId }) => {
      if (seen.has(sessionId)) return false
      seen.add(sessionId)
      return true
    })
  })

  ipcMain.handle(IPC.historyLoad, async (_event, cwd: string, sessionId: string): Promise<HistoryResult> => {
    return loadHistory(cwd, sessionId)
  })

  ipcMain.handle(IPC.trashAdd, async (_event, cwd: string, sessionId: string): Promise<void> => {
    await trashSession(cwd, sessionId)
  })

  ipcMain.handle(IPC.trashList, (): Promise<TrashedSession[]> => listTrashedSessions())

  ipcMain.handle(IPC.trashRestore, (_event, cwd: string, sessionId: string): void => {
    restoreSession(cwd, sessionId)
  })

  ipcMain.handle(IPC.trashPurge, (_event, cwd: string, sessionId: string): void => {
    purgeSession(cwd, sessionId)
  })

  ipcMain.handle(IPC.projectForget, (_event, cwd: string): AppSettings => forgetProject(cwd))

  ipcMain.handle(
    IPC.projectDeleteHistory,
    (_event, cwd: string): { removed: boolean; path: string | null } => {
      const result = deleteProjectHistory(cwd)
      // Specs are this app's own data for the project; drop them with it.
      deleteProjectSpecs(cwd)
      // Trashed conversations of that project are not worth keeping either.
      purgeProjectTrash(cwd)
      return result
    }
  )

  ipcMain.handle(IPC.getLocale, (): string => app.getLocale() || 'en')

  /* ---- specs ---- */

  ipcMain.handle(IPC.specList, (_event, cwd: string) => listSpecs(cwd))

  ipcMain.handle(IPC.specGet, (_event, cwd: string, specId: string) => getSpec(cwd, specId))

  ipcMain.handle(IPC.specCreate, (_event, options: CreateSpecOptions) => createSpec(options))

  ipcMain.handle(IPC.specSaveFile, (_event, cwd: string, specId: string, file: SpecFileKind, content: string) =>
    saveSpecFile(cwd, specId, file, content)
  )

  ipcMain.handle(IPC.specToggleTask, (_event, cwd: string, specId: string, line: number) =>
    toggleSpecTask(cwd, specId, line)
  )

  ipcMain.handle(IPC.specDelete, (_event, cwd: string, specId: string) => deleteSpec(cwd, specId))

  ipcMain.handle(IPC.specTaskPrompt, async (_event, cwd: string, specId: string, taskId: string) => {
    const detail = getSpec(cwd, specId)
    if (!detail) throw new Error('Spec not found')
    const task = detail.tasks.find((candidate) => candidate.id === taskId)
    if (!task) throw new Error('Task not found')
    return buildTaskPrompt(detail, task.title, task.details)  })

  // Generation runs three CLI turns; the renderer awaits it and shows progress.
  const specGeneration = new AbortController()
  ipcMain.handle(IPC.specGenerate, async (_event, cwd: string, specId: string) => {
    const binary = runtime.binary
    if (!binary) throw new Error('claude CLI was not found')
    app.once('before-quit', () => specGeneration.abort())
    return generateSpecPlan(binary.path, buildSessionEnv(binary.path), cwd, specId, specGeneration.signal)
  })

  ipcMain.handle(IPC.getPayload, (_event, ref: string): string | null => readPayload(ref))
}

async function getWorktreeContext(cwd: string): Promise<WorktreeContext> {
  const worktrees = await listWorktrees(cwd)
  const directory = canonicalCwd(cwd)
  const current = worktrees.reduce<WorktreeContext['current']>((best, tree) => {
    const root = canonicalCwd(tree.path)
    const suffix = relative(root, directory)
    const contains = suffix !== '..' && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix)
    return contains && (!best || root.length > canonicalCwd(best.path).length) ? tree : best
  }, null)
  return { worktrees, current }
}

/**
 * Turn a link target from the chat into an absolute path: strip a trailing
 * `:line:col`, expand `~`, and resolve cwd-relative paths.
 */
function resolveTargetPath(raw: string, cwd: string): string {
  let path = raw.trim().replace(/:\d+(?::\d+)?$/, '')
  if (path.startsWith('~')) path = join(homedir(), path.slice(1))
  if (!path.startsWith('/')) path = join(cwd || homedir(), path)
  return path
}

function buildTaskPrompt(
  detail: { title: string; input: string; designMd: string | null },
  taskTitle: string,
  taskDetails: string[]
): string {
  return `Implement one task from the spec "${detail.title}".

Task: ${taskTitle}
${taskDetails.length ? `\nSteps:\n${taskDetails.map((line) => `- ${line}`).join('\n')}\n` : ''}
Original requirement:
"""
${detail.input}
"""

Design (follow it unless the code says otherwise):
"""
${(detail.designMd ?? '').slice(0, 8000)}
"""

Working rules:
- Only do this one task. Do not start the next one.
- Read the relevant code before editing; follow existing patterns.
- When done, give a short summary of what changed and how you verified it.
- Do not edit tasks.md; the app tracks task state.`
}

/** Wire SessionManager events to the renderer through the batching bus. */
export function bridgeSessionEvents(getWindow: () => BrowserWindow | null): void {
  const bus = new EventBus((batch) => {
    const win = getWindow()
    if (!win || win.isDestroyed()) return
    win.webContents.send(IPC.sessionEvent, batch)
  })
  eventBus = bus

  // Keep a stable forwarder and remember which manager it is attached to, so
  // repeated calls (window reload, late runtime init) never double-send.
  forwarder = (payload: SessionEventEnvelope): void => bus.push(payload)
  attachToManager()
}

let eventBus: EventBus | null = null
let forwarder: ((payload: SessionEventEnvelope) => void) | null = null
let attachedManager: SessionManager | null = null

function attachToManager(): void {
  const manager = runtime.manager
  if (!manager || !forwarder || attachedManager === manager) return
  if (attachedManager) attachedManager.removeListener('session-event', forwarder)
  manager.on('session-event', forwarder)
  attachedManager = manager
}

/** Re-bind after a late runtime init. Safe to call repeatedly. */
export function refreshBridge(): void {
  attachToManager()
}

export function disposeEventBus(): void {
  eventBus?.dispose()
  eventBus = null
  if (attachedManager && forwarder) attachedManager.removeListener('session-event', forwarder)
  attachedManager = null
  forwarder = null
}
