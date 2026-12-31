import { EventEmitter } from 'node:events'
import type { CreateSessionOptions, LocalSession, SessionEvent } from '@shared/types'
import { browserNamespace } from '../chromePreview'
import { cleanChildEnv } from './ClaudeProcess'
import { ClaudeSession } from './ClaudeSession'
import { refreshModelCatalog } from './models'
import { loadSettings } from '../settings'
import { loginShellPath, searchPath } from './resolveBinary'
import { canonicalCwd } from './sessionStore'

interface ManagedSession {
  session: ClaudeSession
  meta: LocalSession
}

/**
 * Owns every live ClaudeSession and forwards their events with the local id
 * attached, so a single renderer listener can demultiplex.
 */
export class SessionManager extends EventEmitter {
  private readonly sessions = new Map<string, ManagedSession>()

  constructor(
    private readonly binary: string,
    private readonly env: NodeJS.ProcessEnv
  ) {
    super()
  }

  list(): LocalSession[] {
    return [...this.sessions.values()].map((s) => ({ ...s.meta }))
  }

  historyIds(cwd: string): Set<string> {
    const project = canonicalCwd(cwd)
    const ids = new Set<string>()
    for (const { session, meta } of this.sessions.values()) {
      if (canonicalCwd(meta.cwd) !== project) continue
      if (meta.claudeSessionId) ids.add(meta.claudeSessionId)
      if (session.claudeSessionId) ids.add(session.claudeSessionId)
    }
    return ids
  }

  create(localId: string, options: CreateSessionOptions): LocalSession {
    const settings = loadSettings()
    const merged: CreateSessionOptions = {
      ...options,
      model: options.model ?? settings.model ?? undefined
    }
    const env = {
      ...this.env,
      AGENT_BROWSER_NAMESPACE: browserNamespace(localId),
      AGENT_BROWSER_HEADED: 'false',
      AGENT_BROWSER_AUTO_CONNECT: 'false'
    }
    const session = new ClaudeSession(localId, merged, this.binary, env, (event: SessionEvent) =>
      this.emit('session-event', { localId, event })
    )
    const meta: LocalSession = {
      localId,
      cwd: options.cwd,
      title: options.resume ? 'Resumed session' : 'New session',
      createdAt: Date.now(),
      running: false,
      exited: false,
      ...(options.resume ? { claudeSessionId: options.resume } : {})
    }
    this.sessions.set(localId, { session, meta })

    session.start()
    return { ...meta }
  }

  refreshModels() {
    return refreshModelCatalog(this.binary, this.env)
  }

  get(localId: string): ClaudeSession | undefined {
    return this.sessions.get(localId)?.session
  }

  close(localId: string): void {
    const managed = this.sessions.get(localId)
    if (!managed) return
    managed.session.dispose()
    this.sessions.delete(localId)
  }

  disposeAll(): void {
    for (const managed of this.sessions.values()) managed.session.dispose()
    this.sessions.clear()
  }
}

/**
 * GUI apps do not inherit the login shell PATH, so build one that contains the
 * resolved binary's directory plus the usual tool locations. Every session gets
 * this env, keeping user credential variables (ANTHROPIC_*) intact.
 */
export function buildSessionEnv(binaryPath: string): NodeJS.ProcessEnv {
  const binaryDir = binaryPath.replace(/\/[^/]+$/, '')
  const dirs = [...new Set([binaryDir, ...searchPath(binaryDir), ...loginShellPath()])]
  // PATH must not be an unbounded duplication of the shell's list.
  return cleanChildEnv(process.env, dirs.slice(0, 40))
}
