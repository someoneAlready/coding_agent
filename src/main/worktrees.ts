import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import type { WorktreeInfo } from '@shared/types'

const execFileAsync = promisify(execFile)
const branchPrefix = 'refs/heads/'
const safeName = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

type WorktreeRecord = WorktreeInfo & { bare: boolean; prunable: boolean }

export async function gitInWorktree(cwd: string, args: string[], readOnly = false): Promise<string> {
  const env = { ...process.env }
  // Discover the repository from cwd, not from another Git process's environment.
  for (const key of [
    'GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE',
    'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT'
  ]) delete env[key]
  env.GIT_NO_LAZY_FETCH = '1'
  env.GIT_ALLOW_PROTOCOL = ''
  if (readOnly) env.GIT_OPTIONAL_LOCKS = '0'

  const { stdout } = await execFileAsync('git', [
    '-c', `core.hooksPath=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`,
    '-c', 'core.fsmonitor=false',
    ...args
  ], { cwd, env, encoding: 'utf8', ...(readOnly ? { timeout: 8000, maxBuffer: 4 * 1024 * 1024 } : {}) })
  return stdout
}

async function readWorktrees(cwd: string): Promise<WorktreeRecord[]> {
  const output = await gitInWorktree(cwd, ['worktree', 'list', '--porcelain', '-z'])
  const records: WorktreeRecord[] = []

  for (const entry of output.split('\0\0')) {
    const [worktree, ...fields] = entry.split('\0')
    if (!worktree.startsWith('worktree ')) continue
    const branch = fields.find((field) => field.startsWith('branch '))?.slice(7)
    records.push({
      path: worktree.slice(9),
      branch: branch?.startsWith(branchPrefix) ? branch.slice(branchPrefix.length) : branch ?? null,
      head: fields.find((field) => field.startsWith('HEAD '))?.slice(5) || null,
      bare: fields.includes('bare'),
      prunable: fields.some((field) => field === 'prunable' || field.startsWith('prunable '))
    })
  }
  return records
}

export async function listWorktrees(cwd: string): Promise<WorktreeInfo[]> {
  try {
    return (await readWorktrees(cwd))
      .filter(({ bare, prunable }) => !bare && !prunable)
      .map(({ path, branch, head }) => ({ path, branch, head }))
  } catch {
    return []
  }
}

// Resolve symlinks even when the destination and some of its parents don't exist yet.
async function canonicalPath(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch (error) {
    const parent = dirname(path)
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === path) throw error
    return join(await canonicalPath(parent), basename(path))
  }
}

function isInside(directory: string, path: string): boolean {
  const rel = relative(directory, path)
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

export async function createWorktree(cwd: string, name: string): Promise<WorktreeInfo> {
  if (typeof name !== 'string' || !safeName.test(name)) {
    throw new Error('Invalid worktree name: use 1–64 ASCII letters, digits, underscores or hyphens, starting with a letter or digit')
  }

  const checkout = (await gitInWorktree(cwd, ['rev-parse', '--show-toplevel'])).replace(/\n$/, '')
  const head = (await gitInWorktree(cwd, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim()
  const worktrees = await readWorktrees(cwd)
  // The first porcelain record is always the main worktree, even from a linked checkout.
  const main = await canonicalPath(worktrees[0]?.path ?? checkout)
  const repoName = basename(main).replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'repo'
  const hash = createHash('sha256').update(main).digest('hex').slice(0, 16)
  const desktopHome = await canonicalPath(resolve(process.env.CLAUDE_DESKTOP_HOME ?? join(homedir(), '.claude-desktop')))
  const parent = join(desktopHome, 'worktrees', `${repoName}-${hash}`)
  const path = join(parent, name)

  if (await canonicalPath(parent) !== parent) {
    throw new Error('The managed worktree directory must not redirect through a symlink')
  }
  for (const root of new Set([checkout, ...worktrees.map((entry) => entry.path)])) {
    if (isInside(await canonicalPath(root), path)) {
      throw new Error('The new worktree must be outside existing checkouts')
    }
  }

  const branchExists = await gitInWorktree(cwd, ['show-ref', '--verify', '--quiet', `${branchPrefix}${name}`]).then(
    () => true,
    (error: { code?: string | number }) => {
      if (error.code === 1) return false
      throw error
    }
  )
  if (branchExists) throw new Error(`Branch already exists: ${name}`)

  await mkdir(parent, { recursive: true })
  // Reserve a new empty directory atomically; Git itself would accept an existing one.
  await mkdir(path)
  await gitInWorktree(cwd, ['worktree', 'add', '--no-track', '-b', name, '--', path, head])
  return { path, branch: name, head }
}
