import { execFile, execFileSync } from 'node:child_process'
import { existsSync, accessSync, constants } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * macOS GUI apps launched from Finder do not inherit the login shell's PATH, so
 * `claude` (usually installed into a user-managed prefix) would not be found.
 * Resolve it explicitly, preferring a user-configured path.
 */
const CANDIDATE_DIRS = [
  '.npm-global/bin',
  '.local/bin',
  '.claude/local',
  '.bun/bin',
  '.volta/bin',
  'bin',
  '.mavis/bin'
]

const EXTRA_PREFIXES = [
  '/opt/homebrew/bin',
  '/usr/local/bin',
  '/usr/bin',
  '/bin'
]

export function loginShellPath(): string[] {
  try {
    const shell = process.env.SHELL || '/bin/zsh'
    // `-i` matters: most people export PATH from .zshrc, which non-interactive
    // zsh never reads. A marker line separates rc-file noise from the value.
    const out = execFileSync(shell, ['-ilc', 'printf "__PATH_START__%s__PATH_END__" "$PATH"'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore']
    })
    const match = out.match(/__PATH_START__(.*?)__PATH_END__/s)
    if (!match) return []
    return match[1].split(':').filter(Boolean)
  } catch {
    return []
  }
}

export function searchPath(preferred?: string | null): string[] {
  const dirs: string[] = []
  if (preferred) dirs.push(preferred)
  const shellPath = loginShellPath()
  dirs.push(...shellPath)
  for (const candidate of CANDIDATE_DIRS) dirs.push(join(homedir(), candidate))
  dirs.push(...EXTRA_PREFIXES)

  const seen = new Set<string>()
  return dirs.filter((dir) => {
    if (!dir || seen.has(dir)) return false
    seen.add(dir)
    return true
  })
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export interface ResolvedBinary {
  path: string
  version: string | null
}

export function resolveClaudeBinary(preferred?: string | null): ResolvedBinary | null {
  const candidates: string[] = []
  if (preferred) candidates.push(preferred)
  if (process.env.CLAUDE_CODE_EXECPATH) candidates.push(process.env.CLAUDE_CODE_EXECPATH)
  for (const dir of searchPath(preferred)) candidates.push(join(dir, 'claude'))

  for (const candidate of candidates) {
    if (!existsSync(candidate) || !isExecutable(candidate)) continue
    return { path: candidate, version: probeVersion(candidate) }
  }
  return null
}

function probeVersion(binary: string): string | null {
  try {
    const out = execFileSync(binary, ['--version'], {
      encoding: 'utf8',
      timeout: 15000,
      stdio: ['ignore', 'pipe', 'ignore']
    })
    const match = out.match(/(\d+\.\d+\.\d+)/)
    return match ? match[1] : out.trim() || null
  } catch {
    return null
  }
}

export function probeVersionAsync(binary: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(binary, ['--version'], { timeout: 15000 }, (error, stdout) => {
      if (error) return resolve(null)
      const match = stdout.match(/(\d+\.\d+\.\d+)/)
      resolve(match ? match[1] : stdout.trim() || null)
    })
  })
}
