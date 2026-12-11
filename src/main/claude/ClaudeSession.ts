import { randomUUID } from 'node:crypto'
import type {
  ChatItem,
  ComposerDraft,
  ContentBlock,
  CreateSessionOptions,
  EffortLevel,
  ImageAttachment,
  PermissionDecision,
  PermissionMode,
  PermissionRequest,
  PermissionUpdate,
  SessionEvent,
  SessionInit,
  TextBlock,
  ThinkingBlock,
  ToolResult,
  ToolUseBlock
} from '@shared/types'
import { ClaudeProcess, parseTurnResult } from './ClaudeProcess'
import { parkPayload } from '../payloadStore'
import { recallInit, rememberInit } from './initCache'

interface RawFrame {
  type?: string
  subtype?: string
  [key: string]: unknown
}

interface PendingTurn {
  queueId: string
  content: unknown[]
  draft: ComposerDraft
  text: string
  images: ImageAttachment[]
}

interface StreamBlock {
  index: number
  block: ContentBlock
  jsonBuffer: string
  itemId: string
}

/**
 * One conversational session: owns the child process and folds the CLI's frame
 * stream into an ordered list of renderable items.
 */
export class ClaudeSession {
  readonly localId: string
  readonly cwd: string
  claudeSessionId: string | null = null
  running = false

  private proc: ClaudeProcess | null = null
  private readonly emit: (event: SessionEvent) => void
  private readonly binary: string
  private readonly baseOptions: CreateSessionOptions
  private readonly env: NodeJS.ProcessEnv

  /** Items in display order. */
  private items: ChatItem[] = []
  private readonly queued: PendingTurn[] = []
  private readonly sentDrafts = new Map<string, ComposerDraft>()
  private queuePaused = false
  private rewinding = false
  /** tool_use id -> the assistant item that owns it. */
  private toolOwners = new Map<string, { itemId: string; block: ToolUseBlock }>()
  /** Pending permission prompts keyed by request id. */
  private pendingPermissions = new Map<
    string,
    { request: PermissionRequest; toolInput: unknown; toolName: string }
  >()

  /** Per-turn streaming state. */
  private turnItemId: string | null = null
  private streamBlocks = new Map<number, StreamBlock>()
  private lastThinkingEmit = 0
  private pendingThinkingTokens: number | null = null
  private thinkingTimer: NodeJS.Timeout | null = null
  private lastAssistantItemId: string | null = null
  /** Set when the user stops the turn, so the result can be reported as such. */
  private interruptRequested = false
  /** Model chosen before the lazy process existed; applied at spawn. */
  private pendingModel: string | null = null
  private effort: EffortLevel | null
  /** Sessions start lazily: no child until the first message. */
  private disposed = false

  constructor(
    localId: string,
    options: CreateSessionOptions,
    binary: string,
    env: NodeJS.ProcessEnv,
    emit: (event: SessionEvent) => void
  ) {
    this.localId = localId
    this.cwd = options.cwd
    this.binary = binary
    this.env = env
    this.baseOptions = options
    this.effort = options.effort ?? null
    this.emit = emit
  }

  get history(): ChatItem[] {
    return this.items
  }

  get claudeSession(): string | null {
    return this.claudeSessionId
  }

  /**
   * Spawning eagerly would require an empty user message to learn the tool and
   * slash-command list (the CLI only emits `system/init` after the first write),
   * and an empty message pollutes the transcript and costs a model call. So the
   * child is created on the first real message instead.
   */
  start(): void {
    // Intentionally does not spawn; see ensureProcess(). Replay cached catalog
    // metadata so the composer's slash palette is usable before the first turn.
    const cached = recallInit(this.cwd)
    if (cached) {
      this.emit({
        type: 'init',
        init: {
          claudeSessionId: this.baseOptions.resume ?? '',
          cwd: this.cwd,
          model: cached.model ?? this.baseOptions.model ?? '',
          permissionMode: this.baseOptions.permissionMode ?? 'default',
          tools: cached.tools ?? [],
          slashCommands: cached.slashCommands ?? [],
          mcpServers: cached.mcpServers ?? [],
          agents: cached.agents ?? [],
          ...(cached.version ? { version: cached.version } : {})
        }
      })
    }
  }

  private ensureProcess(): boolean {
    if (this.proc) return true
    if (this.disposed) return false
    this.spawnProcess({
      ...this.baseOptions,
      model: this.pendingModel ?? this.baseOptions.model,
      effort: this.effort ?? undefined,
      resume: this.claudeSessionId ?? this.baseOptions.resume
    })
    return this.proc !== null
  }

  private spawnProcess(options: CreateSessionOptions): void {
    const proc = new ClaudeProcess(this.binary, options, this.env)
    this.proc = proc

    proc.on('frame', (frame: RawFrame) => {
      if (this.proc === proc) this.handleFrame(frame)
    })
    proc.on('stderr', (line: string) => {
      // The CLI writes a benign notice for non-Anthropic models; don't spam the UI.
      if (line.includes('[claude-code:unrecognized_model]')) return
      if (line.startsWith('Error:') || line.includes('error')) {
        this.emit({ type: 'notice', level: 'warn', text: line })
      }
    })
    const onExit = (code: number | null, signal: string | null): void => {
      if (this.proc !== proc) return
      this.proc = null
      this.finishTurn()
      this.clearPermissions()
      for (const id of this.sentDrafts.keys()) {
        this.updateItem(id, (item) => { if (item.kind === 'user') item.editable = false })
      }
      this.sentDrafts.clear()
      // An exit is not a turn result. Do not silently restart and drain tasks.
      if (this.queued.length) this.queuePaused = true
      this.emitQueue()
      this.emit({ type: 'exit', code, signal })
    }
    proc.on('spawnError', (error: Error) => {
      this.emit({ type: 'error', message: `Could not start claude: ${error.message}` })
      onExit(null, null)
    })
    proc.on('exit', onExit)
  }

  /* ------------------------------------------------------------------ */
  /* Outbound                                                            */
  /* ------------------------------------------------------------------ */

  send(text: string, images: ImageAttachment[] = []): void {
    this.sendRawContent([
      ...images.map((image) => ({
        type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.data }
      })),
      ...(text ? [{ type: 'text', text }] : [])
    ])
  }

  sendRawContent(content: unknown[], draft?: ComposerDraft): void {
    if (this.disposed) throw new Error('Session is closed.')
    if (this.rewinding) throw new Error('Wait for the conversation to finish rewinding.')
    const texts: string[] = []
    const images: ImageAttachment[] = []
    for (const block of content) {
      if (typeof block !== 'object' || block === null) continue
      const typed = block as { type?: string; text?: unknown; source?: { data?: string; media_type?: string } }
      if (typed.type === 'text' && typeof typed.text === 'string' && typed.text) texts.push(typed.text)
      if (typed.type === 'image' && typed.source?.data) {
        images.push({ mediaType: typed.source.media_type ?? 'image/png', data: typed.source.data })
      }
    }
    if (!texts.length && !images.length) return
    const text = texts.join('\n')
    const turn: PendingTurn = {
      queueId: `queue:${randomUUID()}`,
      content,
      draft: draft ?? { text, attachments: images.map((image) => ({ kind: 'image', image })) },
      text,
      images
    }
    if (this.queuePaused) {
      // A revised message goes back ahead of the follow-up tasks.
      this.queuePaused = false
      this.queued.unshift(turn)
    } else {
      this.queued.push(turn)
    }
    this.drainQueue()
    this.emitQueue()
  }

  async recallMessage(messageId: string): Promise<ComposerDraft> {
    if (this.disposed) throw new Error('Session is closed.')
    const queuedIndex = this.queued.findIndex((turn) => turn.queueId === messageId)
    if (queuedIndex !== -1) {
      const [turn] = this.queued.splice(queuedIndex, 1)
      this.emitQueue()
      return turn.draft
    }
    if (messageId.startsWith('queue:')) throw new Error('This task is no longer queued.')
    if (this.rewinding) throw new Error('A rewind is already in progress.')
    const draft = this.sentDrafts.get(messageId)
    const target = this.items.findIndex((item) => item.id === messageId)
    const lastSeen = this.items.findLast((item) => this.sentDrafts.has(item.id))?.id
    const proc = this.proc
    if (!proc || !draft || target === -1 || !lastSeen) throw new Error('This message cannot be rewound.')

    const wasPaused = this.queuePaused
    this.rewinding = true
    try {
      await proc.rewindConversation(messageId, lastSeen)
      if (this.proc !== proc) throw new Error('The session went away while rewinding.')
      this.finishTurn()
      this.interruptRequested = false
      this.clearPermissions()
      for (const item of this.items.splice(target)) this.sentDrafts.delete(item.id)
      this.toolOwners.clear()
      this.lastAssistantItemId = null
      this.queuePaused = true
      this.emit({ type: 'history:truncate', messageId })
      this.emitQueue()
      return draft
    } catch (error) {
      // Keep pending work paused on any uncertainty; the user can resume it.
      this.queuePaused = wasPaused || this.queued.length > 0
      this.emitQueue()
      throw error
    } finally {
      this.rewinding = false
    }
  }

  resumeQueue(): void {
    if (this.rewinding) throw new Error('Wait for the conversation to finish rewinding.')
    this.queuePaused = false
    this.drainQueue()
    this.emitQueue()
  }

  private drainQueue(): void {
    if (this.running || this.rewinding || this.queuePaused || !this.queued.length || !this.ensureProcess()) return
    const turn = this.queued.shift()!
    const id = randomUUID()
    const item: ChatItem = { kind: 'user', id, uuid: id, text: turn.text, images: turn.images, ts: Date.now(), editable: true }
    this.sentDrafts.set(id, turn.draft)
    this.items.push(item)
    this.emit({ type: 'item:add', item })
    this.beginTurn()
    this.proc?.sendUserContent(turn.content, id)
  }

  private emitQueue(): void {
    this.emit({ type: 'queue:update', paused: this.queuePaused, queued: this.queued.map((turn) => ({
      id: turn.queueId,
      text: turn.draft.text,
      attachmentCount: turn.draft.attachments.length
    })) })
  }

  private clearPermissions(): void {
    for (const requestId of this.pendingPermissions.keys()) this.emit({ type: 'permission:cancel', requestId })
    this.pendingPermissions.clear()
  }

  async interrupt(): Promise<void> {
    if (!this.proc || !this.running) return
    this.interruptRequested = true
    try {
      await this.proc.interrupt()
    } catch {
      /* the turn may already be over */
    }
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    await this.proc?.setPermissionMode(mode)
  }

  async setModel(model: string): Promise<void> {
    if (this.proc) {
      await this.proc.setModel(model)
    } else {
      // Sessions start lazily: remember the choice and pass it to the spawn,
      // otherwise it would silently vanish until the CLI reports back.
      this.pendingModel = model
    }
  }

  async setEffort(effort: EffortLevel | null): Promise<void> {
    if (this.running) throw new Error('Effort can only be changed between turns.')
    await this.proc?.setEffort(effort)
    this.effort = effort
  }

  answerPermission(requestId: string, decision: PermissionDecision): void {
    const pending = this.pendingPermissions.get(requestId)
    this.pendingPermissions.delete(requestId)
    if (!this.proc) return
    // Always echo the original input unless the host replaced it; the CLI
    // rejects an allow whose updatedInput is missing required fields.
    const updatedInput = decision.updatedInput ?? pending?.toolInput
    this.proc.respondToControlRequest(requestId, { ...decision, updatedInput })
  }

  async getContextUsage() {
    return (await this.proc?.getContextUsage()) ?? null
  }

  async getSessionCost() {
    return (await this.proc?.getSessionCost()) ?? null
  }

  async listModels() {
    return (await this.proc?.listModels()) ?? null
  }

  dispose(): void {
    this.disposed = true
    this.queued.length = 0
    this.sentDrafts.clear()
    this.proc?.kill()
    this.proc = null
    this.finishTurn()
    if (this.thinkingTimer) {
      clearTimeout(this.thinkingTimer)
      this.thinkingTimer = null
    }
  }

  /* ------------------------------------------------------------------ */
  /* Turn bookkeeping                                                    */
  /* ------------------------------------------------------------------ */

  private beginTurn(): void {
    this.running = true
    this.turnItemId = null
    this.streamBlocks.clear()
    this.emit({ type: 'status', state: 'running' })
  }

  private finishTurn(): void {
    if (this.turnItemId) {
      this.updateItem(this.turnItemId, (item) => {
        if (item.kind === 'assistant') item.streaming = false
      })
    }
    // Any block left marked partial never got its final frame — settle it.
    for (const item of this.items) {
      if (item.kind !== 'assistant') continue
      let changed = false
      for (const block of item.blocks) {
        if (block.partial) {
          block.partial = false
          changed = true
        }
      }
      if (changed) this.emit({ type: 'item:update', item })
      if (item.streaming) {
        item.streaming = false
        this.emit({ type: 'item:update', item })
      }
    }
    this.turnItemId = null
    this.streamBlocks.clear()
    this.pendingThinkingTokens = null
    if (this.thinkingTimer) clearTimeout(this.thinkingTimer)
    this.thinkingTimer = null
    this.running = false
  }

  /* ------------------------------------------------------------------ */
  /* Frame dispatch                                                      */
  /* ------------------------------------------------------------------ */

  private handleFrame(frame: RawFrame): void {
    const type = frame.type
    if (type === 'system') {
      this.handleSystemFrame(frame)
      return
    }
    if (type === 'stream_event') {
      this.handleStreamEvent(frame)
      return
    }
    if (type === 'assistant') {
      this.handleAssistantFrame(frame)
      return
    }
    if (type === 'user') {
      this.handleUserFrame(frame)
      return
    }
    if (type === 'result') {
      this.handleResultFrame(frame)
      return
    }
    if (type === 'control_request') {
      this.handleControlRequest(frame)
      return
    }
    if (type === 'control_cancel_request') {
      const requestId = String(frame.request_id ?? '')
      if (this.pendingPermissions.delete(requestId)) {
        this.emit({ type: 'permission:cancel', requestId })
      }
    }
  }

  private handleSystemFrame(frame: RawFrame): void {
    switch (frame.subtype) {
      case 'init': {
        this.claudeSessionId = String(frame.session_id ?? '') || this.claudeSessionId
        const init: SessionInit = {
          claudeSessionId: this.claudeSessionId ?? '',
          cwd: String(frame.cwd ?? this.cwd),
          model: String(frame.model ?? ''),
          permissionMode: String(frame.permissionMode ?? frame.permission_mode ?? 'default'),
          tools: Array.isArray(frame.tools) ? (frame.tools as string[]) : [],
          slashCommands: Array.isArray(frame.slash_commands) ? (frame.slash_commands as string[]) : [],
          mcpServers: Array.isArray(frame.mcp_servers)
            ? (frame.mcp_servers as Array<{ name: string; status: string; source?: string }>)
            : [],
          agents: Array.isArray(frame.agents) ? (frame.agents as string[]) : [],
          version: typeof frame.claude_code_version === 'string' ? frame.claude_code_version : undefined
        }
        rememberInit(this.cwd, init)
        this.emit({ type: 'init', init })
        return
      }
      case 'thinking_tokens': {
        const total = typeof frame.estimated_tokens === 'number' ? frame.estimated_tokens : 0
        this.pendingThinkingTokens = total
        const now = Date.now()
        if (now - this.lastThinkingEmit > 200) {
          this.lastThinkingEmit = now
          this.emit({ type: 'status', state: 'running', thinkingTokens: total })
        } else if (!this.thinkingTimer) {
          this.thinkingTimer = setTimeout(() => {
            this.thinkingTimer = null
            if (this.pendingThinkingTokens != null) {
              this.lastThinkingEmit = Date.now()
              this.emit({
                type: 'status',
                state: 'running',
                thinkingTokens: this.pendingThinkingTokens
              })
            }
          }, 220)
        }
        return
      }
      case 'permission_denied': {
        const tool = String(frame.tool_name ?? 'tool')
        const message = String(frame.message ?? '')
        this.emit({ type: 'notice', level: 'warn', text: `${tool} was not run: ${message}` })
        return
      }
      default:
        return
    }
  }

  /* ---------------- streaming ---------------- */

  private handleStreamEvent(frame: RawFrame): void {
    const event = frame.event as Record<string, unknown> | undefined
    if (!event) return
    const eventType = event.type as string | undefined

    if (eventType === 'message_start') {
      // A new assistant message begins. Subagent messages are separate.
      const parentToolUseId = (frame.parent_tool_use_id as string | null) ?? null
      const item: ChatItem = {
        kind: 'assistant',
        id: randomUUID(),
        messageId: undefined,
        model: undefined,
        blocks: [],
        streaming: true,
        parentToolUseId,
        ts: Date.now()
      }
      this.items.push(item)
      this.turnItemId = item.id
      this.lastAssistantItemId = item.id
      this.emit({ type: 'item:add', item })
      return
    }

    if (eventType === 'content_block_start') {
      const index = Number(event.index ?? 0)
      const raw = event.content_block as Record<string, unknown> | undefined
      if (!raw) return
      const block = this.createBlockFromStart(raw)
      if (!block) return
      const itemId = this.turnItemId
      if (!itemId) return
      this.streamBlocks.set(index, { index, block, jsonBuffer: '', itemId })
      this.updateItem(itemId, (item) => {
        if (item.kind === 'assistant') item.blocks.push(block)
      })
      return
    }

    if (eventType === 'content_block_delta') {
      const index = Number(event.index ?? 0)
      const entry = this.streamBlocks.get(index)
      if (!entry) return
      const delta = event.delta as Record<string, unknown> | undefined
      if (!delta) return
      const deltaType = delta.type as string | undefined
      if (deltaType === 'text_delta' && entry.block.type === 'text') {
        ;(entry.block as TextBlock).text += String(delta.text ?? '')
      } else if (deltaType === 'thinking_delta' && entry.block.type === 'thinking') {
        ;(entry.block as ThinkingBlock).thinking += String(delta.thinking ?? '')
      } else if (deltaType === 'input_json_delta' && entry.block.type === 'tool_use') {
        entry.jsonBuffer += String(delta.partial_json ?? '')
        const parsed = tryParseJson(entry.jsonBuffer)
        if (parsed !== undefined) (entry.block as ToolUseBlock).input = parsed
      } else {
        return
      }
      this.updateItem(entry.itemId, () => {
        /* mutate in place; the update frame carries the new value */
      })
      return
    }

    if (eventType === 'content_block_stop') {
      const index = Number(event.index ?? 0)
      const entry = this.streamBlocks.get(index)
      if (!entry) return
      if (entry.block.type === 'tool_use' && entry.jsonBuffer) {
        const parsed = tryParseJson(entry.jsonBuffer)
        if (parsed !== undefined) (entry.block as ToolUseBlock).input = parsed
      }
      entry.block.partial = false
      this.updateItem(entry.itemId, () => {
        /* already mutated */
      })
      return
    }

    if (eventType === 'message_stop') {
      // The authoritative `assistant` frame(s) and `result` follow.
      return
    }
  }

  private createBlockFromStart(raw: Record<string, unknown>): ContentBlock | null {
    const blockType = raw.type as string | undefined
    if (blockType === 'text') {
      return { type: 'text', text: String(raw.text ?? ''), partial: true }
    }
    if (blockType === 'thinking' || blockType === 'redacted_thinking') {
      return { type: 'thinking', thinking: String(raw.thinking ?? ''), partial: true }
    }
    if (blockType === 'tool_use') {
      return {
        type: 'tool_use',
        id: String(raw.id ?? ''),
        name: String(raw.name ?? ''),
        input: raw.input ?? {},
        partial: true
      }
    }
    return null
  }

  /* ---------------- authoritative assistant frames ---------------- */

  private handleAssistantFrame(frame: RawFrame): void {
    const message = frame.message as Record<string, unknown> | undefined
    if (!message) return
    const parentToolUseId = (frame.parent_tool_use_id as string | null) ?? null

    // Pick the item this frame belongs to: the live turn item, or the one that
    // matches the frame's parent tool.
    let itemId = this.turnItemId
    if (!itemId || this.lastItemParentMismatch(parentToolUseId)) {
      itemId = this.lastAssistantItemId
    }
    if (!itemId) {
      const created: ChatItem = {
        kind: 'assistant',
        id: randomUUID(),
        model: undefined,
        blocks: [],
        streaming: this.running,
        parentToolUseId,
        ts: Date.now()
      }
      this.items.push(created)
      itemId = created.id
      this.turnItemId = itemId
      this.lastAssistantItemId = itemId
      this.emit({ type: 'item:add', item: created })
    }

    const content = Array.isArray(message.content) ? (message.content as Array<Record<string, unknown>>) : []
    const model = typeof message.model === 'string' ? message.model : undefined
    const messageId = typeof message.id === 'string' ? message.id : undefined

    this.updateItem(itemId, (item) => {
      if (item.kind !== 'assistant') return
      if (model) item.model = model
      if (messageId) item.messageId = messageId
      for (const rawBlock of content) {
        const blockType = rawBlock.type as string | undefined
        if (blockType === 'text') {
          const text = String(rawBlock.text ?? '')
          this.mergeBlock(item, { type: 'text', text, partial: false }, 'text', text)
        } else if (blockType === 'thinking' || blockType === 'redacted_thinking') {
          const thinking = String(rawBlock.thinking ?? '')
          this.mergeBlock(item, { type: 'thinking', thinking, partial: false }, 'thinking', thinking)
        } else if (blockType === 'tool_use') {
          const id = String(rawBlock.id ?? '')
          const existing = item.blocks.find(
            (b): b is ToolUseBlock => b.type === 'tool_use' && b.id === id
          )
          if (existing) {
            existing.name = String(rawBlock.name ?? existing.name)
            existing.input = rawBlock.input ?? existing.input
            existing.partial = false
          } else {
            const block: ToolUseBlock = {
              type: 'tool_use',
              id,
              name: String(rawBlock.name ?? 'unknown'),
              input: rawBlock.input ?? {},
              partial: false
            }
            item.blocks.push(block)
          }
          const owner = this.toolOwners.get(id)
          if (!owner) {
            const block = item.blocks.find(
              (b): b is ToolUseBlock => b.type === 'tool_use' && b.id === id
            )
            if (block) this.toolOwners.set(id, { itemId: item.id, block })
          }
        }
      }
    })
  }

  /** Replace a partial block with authoritative content, or append if absent. */
  private mergeBlock(
    item: Extract<ChatItem, { kind: 'assistant' }>,
    fresh: ContentBlock,
    kind: 'text' | 'thinking',
    content: string
  ): void {
    // Prefer the trailing still-partial block of the same kind.
    for (let i = item.blocks.length - 1; i >= 0; i--) {
      const block = item.blocks[i]
      if (block.type !== kind) continue
      if (!block.partial) continue
      if (kind === 'text') (block as TextBlock).text = content
      else (block as ThinkingBlock).thinking = content
      block.partial = false
      return
    }
    const duplicate = item.blocks.some(
      (b) =>
        (b.type === 'text' && kind === 'text' && b.text === content) ||
        (b.type === 'thinking' && kind === 'thinking' && b.thinking === content)
    )
    if (duplicate) return
    item.blocks.push(fresh)
  }

  private lastItemParentMismatch(parentToolUseId: string | null): boolean {
    if (!this.lastAssistantItemId) return false
    const item = this.items.find((i) => i.id === this.lastAssistantItemId)
    if (!item || item.kind !== 'assistant') return false
    return (item.parentToolUseId ?? null) !== parentToolUseId
  }

  /* ---------------- tool results ---------------- */

  private handleUserFrame(frame: RawFrame): void {
    const message = frame.message as Record<string, unknown> | undefined
    const content = message && Array.isArray(message.content) ? (message.content as Array<Record<string, unknown>>) : []
    const structured = frame.tool_use_result
    const meta = Array.isArray(frame.tool_result_meta) ? (frame.tool_result_meta as Array<Record<string, unknown>>) : []

    for (const raw of content) {
      if (raw.type !== 'tool_result') continue
      const toolUseId = String(raw.tool_use_id ?? '')
      const owner = this.toolOwners.get(toolUseId)
      if (!owner) continue

      const { content: text, images } = extractToolResultContent(raw.content)
      const decision = meta.find((m) => m.id === toolUseId)?.permission_decision as
        | { decision: string; source: string }
        | undefined
      // Keep big outputs off the IPC wire; the renderer pulls them on expand.
      const parked = images?.length ? null : parkPayload(text)
      const result: ToolResult = {
        content: parked ? parked.preview : text,
        isError: Boolean(raw.is_error),
        structured,
        permissionDecision: decision,
        ...(images?.length ? { images } : {}),
        ...(parked ? { truncated: true, payloadRef: parked.ref, byteLength: parked.bytes } : {})
      }
      owner.block.result = result
      owner.block.partial = false
      this.updateItem(owner.itemId, () => {
        /* mutated in place */
      })
    }
  }

  private handleResultFrame(frame: RawFrame): void {
    if (!this.running) return
    const result = parseTurnResult(frame)
    // A user interrupt surfaces as a *error_during_execution result with no
    // message; reporting that as a failure would be misleading.
    if (this.interruptRequested) {
      result.interrupted = true
      result.isError = false
    }
    this.interruptRequested = false
    this.finishTurn()
    this.emit({ type: 'result', result })
    this.emit({ type: 'status', state: 'idle' })
    if (this.queued.length && !this.rewinding && !this.queuePaused) {
      this.drainQueue()
      this.emitQueue()
    }
  }

  /* ---------------- permission prompts ---------------- */

  private handleControlRequest(frame: RawFrame): void {
    const requestId = String(frame.request_id ?? '')
    const request = frame.request as Record<string, unknown> | undefined
    if (!requestId || !request) return
    const subtype = request.subtype as string | undefined

    if (subtype !== 'can_use_tool') {
      // Dialog kinds we do not render: refuse so the CLI degrades gracefully.
      this.proc?.rejectControlRequest(requestId, `Unsupported control request: ${subtype}`)
      return
    }

    const permissionRequest: PermissionRequest = {
      requestId,
      sessionId: this.localId,
      toolName: String(request.tool_name ?? 'unknown'),
      toolUseId: String(request.tool_use_id ?? ''),
      input: request.input ?? {},
      title: maybeString(request.title),
      displayName: maybeString(request.display_name),
      description: maybeString(request.description),
      decisionReason: maybeString(request.decision_reason),
      decisionReasonType: maybeString(request.decision_reason_type),
      requiresUserInteraction: Boolean(request.requires_user_interaction),
      defaultToNo: Boolean(request.default_to_no),
      suppressAlwaysAllowRule: Boolean(request.suppress_always_allow_rule),
      agentId: maybeString(request.agent_id),
      mcpServer: request.mcp_server as PermissionRequest['mcpServer'],
      suggestions: Array.isArray(request.permission_suggestions)
        ? (request.permission_suggestions as PermissionUpdate[])
        : []
    }
    this.pendingPermissions.set(requestId, {
      request: permissionRequest,
      toolInput: request.input,
      toolName: permissionRequest.toolName
    })
    this.emit({ type: 'permission:request', request: permissionRequest })
  }

  /* ---------------- item helpers ---------------- */

  private updateItem(itemId: string, mutate: (item: ChatItem) => void): void {
    const item = this.items.find((i) => i.id === itemId)
    if (!item) return
    mutate(item)
    // Send a shallow copy so structured cloning sees fresh values.
    this.emit({ type: 'item:update', item: cloneItem(item) })
  }
}

function maybeString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length ? value : undefined
}

function cloneItem(item: ChatItem): ChatItem {
  if (item.kind === 'assistant') {
    return { ...item, blocks: item.blocks.map((b) => ({ ...b })) }
  }
  return { ...item }
}

function tryParseJson(text: string): unknown {
  if (!text.trim()) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function extractToolResultContent(raw: unknown): { content: string; images?: ImageAttachment[] } {
  if (typeof raw === 'string') return { content: raw }
  if (!Array.isArray(raw)) return { content: raw == null ? '' : JSON.stringify(raw) }
  const textParts: string[] = []
  const images: ImageAttachment[] = []
  for (const part of raw as Array<Record<string, unknown>>) {
    if (part.type === 'text') textParts.push(String(part.text ?? ''))
    else if (part.type === 'image') {
      const source = part.source as Record<string, unknown> | undefined
      if (source && typeof source.data === 'string') {
        images.push({ mediaType: String(source.media_type ?? 'image/png'), data: source.data })
      }
    } else if (part.type === 'document') {
      textParts.push('[document]')
    }
  }
  return { content: textParts.join('\n'), ...(images.length ? { images } : {}) }
}
