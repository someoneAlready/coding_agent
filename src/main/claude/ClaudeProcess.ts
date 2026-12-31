import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import readline from 'node:readline'
import type {
  ContextUsage,
  CreateSessionOptions,
  EffortLevel,
  ImageAttachment,
  PermissionDecision,
  PermissionMode,
  PermissionUpdate,
  TurnResult,
  UsageInfo
} from '@shared/types'
import { parseContextUsage } from './contextUsage'

/**
 * Env vars that make a spawned `claude` believe it is a nested child of another
 * Claude Code session. Inheriting any of them breaks the child (it stops writing
 * frames correctly / mis-reports its state), so they are stripped before spawn.
 */
const CHILD_ENV_VARS_TO_STRIP = [
  'CLAUDECODE',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_ENTRYPOINT',
  'AI_AGENT',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_PID',
  'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_CODE_EXECPATH',
  'CLAUDE_CODE_CHILD_NOTES_DIR',
  'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_EFFORT'
]

export function cleanChildEnv(base: NodeJS.ProcessEnv, extraPath?: string[]): NodeJS.ProcessEnv {
  const env = { ...base }
  for (const key of CHILD_ENV_VARS_TO_STRIP) delete env[key]
  if (extraPath && extraPath.length) {
    const current = env.PATH ? env.PATH.split(':') : []
    const merged = [...extraPath, ...current.filter((p) => !extraPath.includes(p))]
    env.PATH = merged.join(':')
  }
  return env
}

/** Raw frame shapes as emitted by the CLI. Intentionally loose. */
interface RawFrame {
  type?: string
  subtype?: string
  [key: string]: unknown
}

export interface ClaudeProcessEvents {
  frame: (frame: RawFrame) => void
  stderr: (line: string) => void
  exit: (code: number | null, signal: NodeJS.Signals | null) => void
  spawnError: (error: Error) => void
}

/**
 * Owns one `claude` child process speaking newline-delimited stream-json, and
 * correlates control_request/control_response round trips.
 */
export class ClaudeProcess extends EventEmitter {
  readonly child: ChildProcessWithoutNullStreams
  private readonly pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  private requestCounter = 0
  private closed = false
  private stderrTail: string[] = []

  constructor(
    binary: string,
    options: CreateSessionOptions,
    env: NodeJS.ProcessEnv,
    extraArgs: string[] = []
  ) {
    super()
    const args = [
      '-p',
      '--output-format',
      'stream-json',
      '--input-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      // Without this the CLI auto-denies every ask instead of forwarding it.
      '--permission-prompt-tool',
      'stdio',
      ...extraArgs
    ]

    if (options.resume) args.push('--resume', options.resume)
    if (options.model) args.push('--model', options.model)
    if (options.effort) args.push('--effort', options.effort)
    if (options.permissionMode) args.push('--permission-mode', options.permissionMode)
    for (const dir of options.additionalDirectories ?? []) args.push('--add-dir', dir)
    if (options.allowedTools?.length) args.push('--allowedTools', options.allowedTools.join(','))
    if (options.disallowedTools?.length) args.push('--disallowedTools', options.disallowedTools.join(','))
    if (options.mcpServers && Object.keys(options.mcpServers).length) {
      args.push('--mcp-config', JSON.stringify({ mcpServers: options.mcpServers }))
    }

    this.child = spawn(binary, args, {
      cwd: options.cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe']
    })

    this.child.on('error', (error) => {
      this.emit('spawnError', error)
    })

    // The CLI writes one JSON document per line on stdout.
    const rl = readline.createInterface({ input: this.child.stdout, crlfDelay: Infinity })
    rl.on('line', (line) => {
      const trimmed = line.trim()
      if (!trimmed) return
      if (!trimmed.startsWith('{')) {
        // Non-JSON stdout (banners, debug noise) — surface as stderr-ish info.
        this.emit('stderr', trimmed)
        return
      }
      let frame: RawFrame
      try {
        frame = JSON.parse(trimmed) as RawFrame
      } catch {
        this.emit('stderr', trimmed)
        return
      }
      this.handleControlResponse(frame)
      this.emit('frame', frame)
    })

    this.child.stderr.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) {
        if (!line.trim()) continue
        this.stderrTail.push(line)
        if (this.stderrTail.length > 40) this.stderrTail.shift()
        this.emit('stderr', line)
      }
    })

    this.child.stdin.on('error', () => {
      /* EPIPE after exit — the exit handler reports it */
    })

    this.child.on('exit', (code, signal) => {
      this.closed = true
      for (const [, p] of this.pending) p.reject(new Error('claude process exited'))
      this.pending.clear()
      this.emit('exit', code, signal)
    })
  }

  get stderrSummary(): string {
    return this.stderrTail.join('\n')
  }

  /* ---------------- stdin ---------------- */

  private write(payload: unknown): void {
    if (this.closed) return
    try {
      this.child.stdin.write(JSON.stringify(payload) + '\n')
    } catch {
      /* handled by exit */
    }
  }

  sendUserText(text: string, images: ImageAttachment[] = []): void {
    const content: unknown[] = []
    // Images first: the model sees the attachment before the question.
    for (const image of images) {
      content.push({
        type: 'image',
        source: { type: 'base64', media_type: image.mediaType, data: image.data }
      })
    }
    content.push({ type: 'text', text })
    this.sendUserContent(content)
  }

  sendUserContent(content: unknown[], uuid?: string): void {
    this.write({ type: 'user', uuid, message: { role: 'user', content } })
  }

  async rewindConversation(target: string, lastSeen: string): Promise<void> {
    const response = await this.request('rewind_conversation', {
      target_message_uuid: target,
      last_seen_user_message_uuid: lastSeen,
      interrupt_if_running: true,
      expires_at: new Date(Date.now() + 15000).toISOString()
    }, 20000) as { rewound?: boolean; reason?: string } | null
    if (!response?.rewound) {
      throw new Error(`Claude Code could not rewind this conversation${response?.reason ? `: ${response.reason}` : '.'}`)
    }
  }

  /* ---------------- control requests ---------------- */

  request(subtype: string, fields: Record<string, unknown> = {}, timeoutMs?: number): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('claude process exited'))
    const requestId = `host-${++this.requestCounter}-${Date.now().toString(36)}`
    let timer: NodeJS.Timeout | undefined
    const promise = new Promise<unknown>((resolve, reject) => {
      this.pending.set(requestId, { resolve, reject })
      if (timeoutMs !== undefined) {
        timer = setTimeout(() => {
          this.pending.delete(requestId)
          reject(new Error(`Claude Code did not acknowledge ${subtype} in time.`))
        }, timeoutMs)
        timer.unref()
      }
    })
    this.write({ type: 'control_request', request_id: requestId, request: { subtype, ...fields } })
    return timer ? promise.finally(() => clearTimeout(timer)) : promise
  }

  interrupt(): Promise<unknown> {
    return this.request('interrupt')
  }

  setPermissionMode(mode: PermissionMode): Promise<unknown> {
    return this.request('set_permission_mode', { mode })
  }

  setModel(model: string): Promise<unknown> {
    return this.request('set_model', { model })
  }

  setEffort(effort: EffortLevel | null): Promise<unknown> {
    // Session-local flag layer: null clears the override without writing settings.
    return this.request('apply_flag_settings', { settings: { effortLevel: effort } }, 8000)
  }

  async getContextUsage(): Promise<ContextUsage | null> {
    return parseContextUsage(await this.request('get_context_usage', { detail: 'summary' }, 8000))
  }

  async getSessionCost(): Promise<string | null> {
    const reply = (await this.request('get_session_cost')) as { text?: string }
    return reply?.text ?? null
  }

  async listModels(): Promise<UsageInfo | null> {
    const reply = (await this.request('list_models', {}, 8000)) as UsageInfo | null
    return Array.isArray(reply?.models) && reply.models.length ? reply : null
  }

  respondToControlRequest(
    requestId: string,
    decision: PermissionDecision
  ): void {
    if (decision.behavior === 'allow') {
      const response: Record<string, unknown> = {
        behavior: 'allow',
        updatedInput: decision.updatedInput ?? {}
      }
      if (decision.updatedPermissions?.length) {
        response.updatedPermissions = decision.updatedPermissions as PermissionUpdate[]
      }
      this.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } })
    } else {
      this.write({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: requestId,
          response: {
            behavior: 'deny',
            message: decision.message ?? 'The user declined this tool call.',
            interrupt: decision.interrupt ?? false
          }
        }
      })
    }
  }

  /** Reject an unknown control request so the CLI does not hang on it. */
  rejectControlRequest(requestId: string, error: string): void {
    this.write({
      type: 'control_response',
      response: { subtype: 'error', request_id: requestId, error }
    })
  }

  private handleControlResponse(frame: RawFrame): void {
    if (frame.type !== 'control_response') return
    const response = frame.response as
      | { subtype: 'success'; request_id: string; response?: unknown }
      | { subtype: 'error'; request_id: string; error?: string }
      | undefined
    if (!response?.request_id) return
    const entry = this.pending.get(response.request_id)
    if (!entry) return
    this.pending.delete(response.request_id)
    if (response.subtype === 'success') entry.resolve(response.response ?? {})
    else entry.reject(new Error(response.error ?? 'control request failed'))
  }

  kill(): void {
    if (this.closed) return
    try {
      this.child.stdin.end()
    } catch {
      /* noop */
    }
    try {
      this.child.kill('SIGTERM')
    } catch {
      /* noop */
    }
    // Escalate if it ignores SIGTERM.
    setTimeout(() => {
      if (!this.closed) {
        try {
          this.child.kill('SIGKILL')
        } catch {
          /* noop */
        }
      }
    }, 3000).unref?.()
  }
}

/** Shape of a `result` frame, narrowed. */
export function parseTurnResult(frame: RawFrame): TurnResult {
  return {
    subtype: String(frame.subtype ?? 'unknown'),
    isError: Boolean(frame.is_error),
    result: typeof frame.result === 'string' ? frame.result : '',
    durationMs: typeof frame.duration_ms === 'number' ? frame.duration_ms : undefined,
    totalCostUsd: typeof frame.total_cost_usd === 'number' ? frame.total_cost_usd : undefined,
    numTurns: typeof frame.num_turns === 'number' ? frame.num_turns : undefined,
    usage: (frame.usage as Record<string, unknown>) ?? undefined
  }
}
