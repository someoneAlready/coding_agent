/**
 * Shared contract between the Electron main process, the preload bridge and the
 * renderer. Everything here must stay serializable over IPC.
 */

export type PermissionMode =
  | 'default'
  | 'acceptEdits'
  | 'plan'
  | 'bypassPermissions'
  | 'dontAsk'
  /** Classifier decides per call; escalates only what it judges risky. */
  | 'auto'

export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type EffortLevel = (typeof EFFORT_LEVELS)[number]

export type PermissionBehavior = 'allow' | 'deny' | 'ask'

export type PermissionUpdateDestination =
  | 'userSettings'
  | 'projectSettings'
  | 'localSettings'
  | 'session'
  | 'cliArg'

export interface PermissionRuleValue {
  toolName: string
  ruleContent?: string
}

export type PermissionUpdate =
  | {
      type: 'addRules'
      rules: PermissionRuleValue[]
      behavior: PermissionBehavior
      destination: PermissionUpdateDestination
    }
  | {
      type: 'replaceRules'
      rules: PermissionRuleValue[]
      behavior: PermissionBehavior
      destination: PermissionUpdateDestination
    }
  | {
      type: 'removeRules'
      rules: PermissionRuleValue[]
      behavior: PermissionBehavior
      destination: PermissionUpdateDestination
    }
  | {
      type: 'setMode'
      mode: PermissionMode
      destination: PermissionUpdateDestination
    }
  | { type: 'addDirectories'; directories: string[]; destination: PermissionUpdateDestination }
  | { type: 'removeDirectories'; directories: string[]; destination: PermissionUpdateDestination }

/* ------------------------------------------------------------------ */
/* Conversation model                                                  */
/* ------------------------------------------------------------------ */

export type ComposerAttachment =
  | { kind: 'image'; image: ImageAttachment }
  | { kind: 'file'; path: string; name: string }

export interface ComposerDraft {
  text: string
  attachments: ComposerAttachment[]
}

export interface QueuedMessage {
  id: string
  text: string
  attachmentCount: number
}

export interface ImageAttachment {
  mediaType: string
  /** base64, no data: prefix */
  data: string
  name?: string
}

export interface ToolResult {
  content: string
  images?: ImageAttachment[]
  isError: boolean
  /** Raw structured output the CLI attaches for well-known tools. */
  structured?: unknown
  permissionDecision?: { decision: string; source: string }
  /** Set when `content` was moved to the main-process payload store. */
  truncated?: boolean
  payloadRef?: string
  byteLength?: number
}

export interface TextBlock {
  type: 'text'
  text: string
  /** Still receiving deltas; replaced once the final frame lands. */
  partial?: boolean
}

export interface ThinkingBlock {
  type: 'thinking'
  thinking: string
  partial?: boolean
  durationMs?: number
}

export interface ToolUseBlock {
  type: 'tool_use'
  id: string
  name: string
  input: unknown
  /** True while input JSON is still streaming in. */
  partial?: boolean
  result?: ToolResult
  /** Set when the call came from a subagent. */
  agentId?: string
}

export type ContentBlock = TextBlock | ThinkingBlock | ToolUseBlock

export type ChatItem =
  | {
      kind: 'user'
      id: string
      text: string
      images: ImageAttachment[]
      ts: number
      uuid?: string
      editable?: boolean
    }
  | {
      kind: 'assistant'
      id: string
      messageId?: string
      model?: string
      blocks: ContentBlock[]
      streaming: boolean
      parentToolUseId?: string | null
      ts: number
    }
  | {
      kind: 'notice'
      id: string
      level: 'info' | 'warn' | 'error'
      text: string
      ts: number
    }

/* ------------------------------------------------------------------ */
/* Permission prompts                                                  */
/* ------------------------------------------------------------------ */

export interface PermissionRequest {
  requestId: string
  sessionId: string
  toolName: string
  toolUseId: string
  input: unknown
  title?: string
  displayName?: string
  description?: string
  decisionReason?: string
  decisionReasonType?: string
  requiresUserInteraction?: boolean
  defaultToNo?: boolean
  suppressAlwaysAllowRule?: boolean
  agentId?: string
  mcpServer?: { name: string; source?: string }
  suggestions: PermissionUpdate[]
}

export interface AskUserQuestionOption {
  label: string
  description?: string
  preview?: string
}

export interface AskUserQuestion {
  question: string
  header: string
  multiSelect?: boolean
  options: AskUserQuestionOption[]
}

export interface PermissionDecision {
  behavior: 'allow' | 'deny'
  /** Replacement tool input (used by AskUserQuestion to carry `answers`). */
  updatedInput?: unknown
  /** Permission rules to persist, echoed from `suggestions`. */
  updatedPermissions?: PermissionUpdate[]
  /** Reason shown to the model when denying. */
  message?: string
  interrupt?: boolean
}

/* ------------------------------------------------------------------ */
/* Session metadata                                                    */
/* ------------------------------------------------------------------ */

export interface McpServerInfo {
  name: string
  status: string
  source?: string
}

export interface SlashCommandInfo {
  name: string
  description?: string
  argumentHint?: string
}

export interface SessionInit {
  claudeSessionId: string
  cwd: string
  model: string
  permissionMode: string
  tools: string[]
  slashCommands: string[]
  mcpServers: McpServerInfo[]
  agents: string[]
  version?: string
}

export interface TurnResult {
  subtype: string
  isError: boolean
  result: string
  durationMs?: number
  totalCostUsd?: number
  numTurns?: number
  usage?: Record<string, unknown>
  /** The user stopped this turn; the CLI reports it as an error subtype. */
  interrupted?: boolean
}

export interface ContextUsageCategory {
  id: string
  name: string
  tokens: number
  isDeferred?: boolean
  kind?: 'used' | 'deferred' | 'buffer' | 'free'
}

export interface ContextMcpTool {
  name: string
  serverName?: string
  tokens: number
  isLoaded?: boolean
}

export interface ContextUsage {
  categories: ContextUsageCategory[]
  totalTokens?: number
  maxTokens?: number
  percentage?: number
  mcpTools?: ContextMcpTool[]
}

export interface ModelOption {
  value: string
  displayName: string
  description?: string
  resolvedModel?: string
  supportsEffort?: boolean
  supportedEffortLevels?: string[]
}

export interface UsageInfo {
  models: ModelOption[]
}

/* ------------------------------------------------------------------ */
/* Events pushed main -> renderer                                      */
/* ------------------------------------------------------------------ */

export type SessionEvent =
  | { type: 'init'; init: SessionInit }
  | { type: 'item:add'; item: ChatItem }
  | { type: 'item:update'; item: ChatItem }
  | { type: 'queue:update'; queued: QueuedMessage[]; paused: boolean }
  | { type: 'history:truncate'; messageId: string }
  | { type: 'result'; result: TurnResult }
  | { type: 'permission:request'; request: PermissionRequest }
  | { type: 'permission:cancel'; requestId: string }
  | { type: 'status'; state: 'idle' | 'running'; thinkingTokens?: number }
  | { type: 'notice'; level: 'info' | 'warn' | 'error'; text: string }
  | { type: 'exit'; code: number | null; signal: string | null }
  | { type: 'error'; message: string }

/* ------------------------------------------------------------------ */
/* API shapes                                                          */
/* ------------------------------------------------------------------ */

export interface WorktreeInfo {
  path: string
  branch: string | null
  head: string | null
}

export interface WorktreeContext {
  worktrees: WorktreeInfo[]
  current: WorktreeInfo | null
}

export interface WorktreeChanges extends WorktreeInfo {
  added: number
  deleted: number
  /** Some untracked files could not be safely counted. */
  partial: boolean
}

export interface CreateSessionOptions {
  cwd: string
  /** Keep the session under its sidebar project even when cwd is a worktree. */
  projectCwd?: string
  /** Claude Code session id to resume. */
  resume?: string
  permissionMode?: PermissionMode
  model?: string
  effort?: EffortLevel
  additionalDirectories?: string[]
  /** Extra MCP servers, passed through --mcp-config. */
  mcpServers?: Record<string, unknown>
  /** Restrict the tool set (comma separated). Omit for the CLI default. */
  allowedTools?: string[]
  disallowedTools?: string[]
}

export interface LocalSession {
  /** App-side identifier; stable for the lifetime of this window. */
  localId: string
  /** Claude Code session id (differs from localId once init arrives). */
  claudeSessionId?: string
  cwd: string
  title: string
  createdAt: number
  running: boolean
  exited: boolean
}

export interface SessionSummary {
  sessionId: string
  summary: string
  firstPrompt?: string
  lastModified: number
  createdAt?: number
  gitBranch?: string
  cwd?: string
  messageCount?: number
}

export interface HistoryResult {
  items: ChatItem[]
  cwd: string
  sessionId: string
}

/** A deleted conversation sitting in the trash, grouped by its project. */
export interface TrashedSession {
  cwd: string
  sessionId: string
  summary: string
  firstPrompt?: string
  lastModified: number
  messageCount?: number
}

export interface SessionEventEnvelope {
  localId: string
  event: SessionEvent
}

export interface RuntimeInfo {
  binaryPath: string | null
  version: string | null
}

/* ------------------------------------------------------------------ */
/* Spec-driven development                                             */
/* ------------------------------------------------------------------ */

export type SpecPhase = 'draft' | 'generated'

export type SpecFileKind = 'requirements' | 'design' | 'tasks'

export interface SpecTask {
  /** Stable within one parse: `t<line>` in tasks.md. */
  id: string
  title: string
  details: string[]
  done: boolean
  /** 0-based line index inside tasks.md, used when toggling. */
  line: number
}

export interface SpecSummary {
  id: string
  cwd: string
  title: string
  phase: SpecPhase
  createdAt: number
  updatedAt: number
  done: number
  total: number
}

export interface SpecDetail extends SpecSummary {
  /** The raw requirement the user typed. */
  input: string
  requirementsMd: string | null
  designMd: string | null
  tasksMd: string | null
  tasks: SpecTask[]
}

export interface CreateSpecOptions {
  cwd: string
  title: string
  requirement: string
}

export interface ChromeViewport {
  width: number
  height: number
}

export type ChromeInput =
  | { type: 'back' }
  | { type: 'reload' }
  | { type: 'input_text'; text: string }
  | { type: 'input_composition'; text: string }
  | { type: 'input_mouse'; eventType: 'mousePressed' | 'mouseReleased' | 'mouseMoved' | 'mouseWheel'; x: number; y: number; button: 'left' | 'middle' | 'right' | 'none'; buttons: number; clickCount: number; modifiers: number; deltaX?: number; deltaY?: number }
  | { type: 'input_keyboard'; eventType: 'keyDown' | 'keyUp'; key: string; code: string; text: string; windowsVirtualKeyCode: number; modifiers: number }

export interface ChromeSubscription {
  send(stream: number, input: ChromeInput): void
  stop(): void
}

export type ChromePreviewEvent =
  | { type: 'sessions'; names: string[]; active: string | null }
  | ({ type: 'frame'; jpeg: string; stream: number } & ChromeViewport)
  | { type: 'page'; host: string }
  | { type: 'history'; stream: number; canGoBack: boolean }
  | { type: 'inputError' }
  | { type: 'disconnected' }

export interface ClaudeApi {
  platform: string

  getRuntimeInfo(): Promise<RuntimeInfo>

  pickDirectory(): Promise<string | null>
  /** Open a file with its default app (resolves `~` and cwd-relative paths). */
  openPath(path: string, cwd: string): Promise<void>
  /** Open a web page in the default browser. */
  openExternal(url: string): Promise<void>
  /** Reveal a path in Finder, highlighted. */
  revealInFolder(path: string, cwd: string): Promise<void>
  /** Does the path exist, and is it a directory? */
  statPath(path: string, cwd: string): Promise<{ exists: boolean; isDirectory: boolean }>

  createSession(options: CreateSessionOptions): Promise<LocalSession>
  closeSession(localId: string): Promise<void>
  sendMessage(localId: string, content: unknown[], draft?: ComposerDraft): Promise<void>
  recallMessage(localId: string, messageId: string): Promise<ComposerDraft>
  resumeQueue(localId: string): Promise<void>
  interrupt(localId: string): Promise<void>
  setPermissionMode(localId: string, mode: PermissionMode): Promise<void>
  setModel(localId: string, model: string): Promise<void>
  setEffort(localId: string, effort: EffortLevel | null): Promise<void>
  answerPermission(request: { requestId: string; sessionId: string; decision: PermissionDecision }): Promise<void>
  getContextUsage(localId: string): Promise<ContextUsage | null>
  getSessionCost(localId: string): Promise<string | null>
  /** null: discover only; empty string: follow the newest browser. */
  watchChrome(localId: string, name: string | null, listener: (event: ChromePreviewEvent) => void): ChromeSubscription
  /** Omit localId to refresh the global catalog from a new CLI process. */
  listModels(localId?: string): Promise<UsageInfo | null>
  listWorktrees(cwd: string): Promise<WorktreeContext>
  getWorktreeChanges(localId: string): Promise<WorktreeChanges | null>
  createWorktree(cwd: string, name: string): Promise<WorktreeInfo>

  listSessions(cwd: string): Promise<SessionSummary[]>
  loadHistory(cwd: string, sessionId: string): Promise<HistoryResult>
  /** Move a transcript into the trash; it disappears from resume lists. */
  trashAdd(cwd: string, sessionId: string): Promise<void>
  trashList(): Promise<TrashedSession[]>
  trashRestore(cwd: string, sessionId: string): Promise<void>
  /** Permanently delete a trashed transcript. */
  trashPurge(cwd: string, sessionId: string): Promise<void>
  /** Drop a project from the sidebar list without touching any files. */
  forgetProject(cwd: string): Promise<AppSettings>
  /** Delete the project's transcript directory under ~/.claude/projects. */
  deleteProjectHistory(cwd: string): Promise<{ removed: boolean; path: string | null }>
  /** OS locale, used when the language setting is 'system'. */
  getLocale(): Promise<string>

  /* ---- specs ---- */
  listSpecs(cwd: string): Promise<SpecSummary[]>
  getSpec(cwd: string, specId: string): Promise<SpecDetail | null>
  createSpec(options: CreateSpecOptions): Promise<SpecDetail>
  /** Ask the CLI to turn the requirement into requirements/design/tasks. */
  generateSpecPlan(cwd: string, specId: string): Promise<SpecDetail>
  saveSpecFile(
    cwd: string,
    specId: string,
    file: SpecFileKind,
    content: string
  ): Promise<SpecDetail>
  toggleSpecTask(cwd: string, specId: string, line: number): Promise<SpecDetail>
  deleteSpec(cwd: string, specId: string): Promise<void>
  /** The prompt to send for one task, used when the user clicks "Run". */
  specTaskPrompt(cwd: string, specId: string, taskId: string): Promise<string>

  getSettings(): Promise<AppSettings>
  saveSettings(settings: Partial<AppSettings>): Promise<AppSettings>
  /** Chromium-level zoom, used for the font-size setting (1 = 100%). */
  setZoomFactor(factor: number): void
  readClipboardImage(): Promise<ImageAttachment | null>
  /** Returns the native path of a file the renderer received from a picker. */
  getPathForFile(file: File): string
  getPayload(ref: string): Promise<string | null>

  onSessionEvents(listener: (batch: SessionEventEnvelope[]) => void): () => void
  /** Fires when the app menu's Settings item (⌘,) is used. */
  onOpenSettings(listener: () => void): () => void
}

export interface AppSettings {
  recentProjects: Array<{ cwd: string; lastOpened: number }>
  permissionMode: PermissionMode
  model: string | null
  claudeBinary: string | null
  theme: 'system' | 'light' | 'dark'
  showThinking: boolean
  /** 'system' follows the OS locale. */
  language: 'system' | 'en' | 'zh'
  /** Base UI font size in px; 14 renders at 100% zoom. */
  fontSize: number
  /** Model catalog the CLI last reported, so new sessions can pick a model too. */
  modelCatalog?: ModelOption[]
}
