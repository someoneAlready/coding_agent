import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createWorktree, listWorktrees } from '../src/main/worktrees'

function setEnv(t: TestContext, key: string, value?: string): void {
  const previous = process.env[key]
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
  t.after(() => {
    if (previous === undefined) delete process.env[key]
    else process.env[key] = previous
  })
}

function fixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'desktop-worktrees-test-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('GIT_') && key !== 'GIT_CONFIG_NOSYSTEM' && key !== 'GIT_CONFIG_GLOBAL') setEnv(t, key)
  }
  const home = join(root, '应用 data')
  setEnv(t, 'CLAUDE_DESKTOP_HOME', home)
  setEnv(t, 'GIT_CONFIG_NOSYSTEM', '1')
  setEnv(t, 'GIT_CONFIG_GLOBAL', join(root, 'unused-git-config'))
  return { root, home, repo: join(root, 'project 中文 with spaces') }
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd()
}

function init(repo: string): string {
  mkdirSync(repo, { recursive: true })
  git(repo, 'init', '--quiet', '--initial-branch=main', '--template=')
  git(repo, 'config', 'user.name', 'Worktree Test')
  git(repo, 'config', 'user.email', 'worktree@example.invalid')
  writeFileSync(join(repo, 'tracked.txt'), 'committed\n')
  git(repo, 'add', 'tracked.txt')
  git(repo, 'commit', '--quiet', '-m', 'initial commit')
  return git(repo, 'rev-parse', 'HEAD')
}

test('lists linked and detached worktrees without quoting paths, omitting bare and prunable entries', async (t) => {
  const { root, repo } = fixture(t)
  const head = init(repo)
  const bare = join(root, 'bare repo.git')
  git(root, 'clone', '--quiet', '--bare', repo, bare)
  const linked = join(root, 'linked\n项目 path')
  const detached = join(root, 'detached 项目')
  const stale = join(root, 'stale path')
  git(bare, 'worktree', 'add', '--quiet', '-b', 'topic/branch', linked, 'HEAD')
  git(bare, 'worktree', 'add', '--quiet', '--detach', detached, 'HEAD')
  git(bare, 'worktree', 'add', '--quiet', '-b', 'stale', stale, 'HEAD')
  rmSync(stale, { recursive: true })

  const expected = [
    { path: detached, branch: null, head },
    { path: linked, branch: 'topic/branch', head }
  ]
  assert.deepEqual((await listWorktrees(linked)).sort((a, b) => a.path.localeCompare(b.path)), expected)
  assert.deepEqual(await listWorktrees(repo), [{ path: repo, branch: 'main', head }])
  const raw = execFileSync('git', ['worktree', 'list', '--porcelain', '-z'], { cwd: bare, encoding: 'utf8' })
  assert.ok(raw.includes('\0bare\0'))
  assert.ok(raw.includes('\0prunable '))
})

test('returns an empty list for a non-repository, missing directory, or unavailable Git', async (t) => {
  const { root, repo } = fixture(t)
  assert.deepEqual(await listWorktrees(root), [])
  assert.deepEqual(await listWorktrees(repo), [])
  init(repo)
  const emptyPath = join(root, 'empty-path')
  mkdirSync(emptyPath)
  setEnv(t, 'PATH', emptyPath)
  assert.deepEqual(await listWorktrees(repo), [])
})

test('creates outside the checkout from its HEAD, leaving the branch, index and working files alone', async (t) => {
  const { home, repo } = fixture(t)
  const head = init(repo)
  writeFileSync(join(repo, 'tracked.txt'), 'staged\n')
  git(repo, 'add', 'tracked.txt')
  writeFileSync(join(repo, 'tracked.txt'), 'unstaged\n')
  writeFileSync(join(repo, 'untracked.txt'), 'untracked\n')
  const before = git(repo, 'status', '--porcelain')
  const subdir = join(repo, 'nested directory')
  mkdirSync(subdir)
  const hooks = join(repo, '.git', 'fixture-hooks')
  mkdirSync(hooks)
  writeFileSync(join(hooks, 'post-checkout'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  git(repo, 'config', 'core.hooksPath', hooks)

  const worktree = await createWorktree(subdir, 'Feature_1-test')
  assert.equal(dirname(dirname(worktree.path)), join(home, 'worktrees'))
  assert.equal(worktree.path, join(dirname(worktree.path), 'Feature_1-test'))
  assert.equal(worktree.branch, 'Feature_1-test')
  assert.equal(worktree.head, head)
  assert.equal(git(worktree.path, 'symbolic-ref', '--short', 'HEAD'), worktree.branch)
  assert.equal(git(worktree.path, 'rev-parse', 'HEAD'), head)
  assert.equal(readFileSync(join(worktree.path, 'tracked.txt'), 'utf8'), 'committed\n')
  assert.equal(existsSync(join(worktree.path, 'untracked.txt')), false)
  assert.equal(git(repo, 'status', '--porcelain'), before)
  assert.equal(git(repo, 'symbolic-ref', '--short', 'HEAD'), 'main')
  assert.equal(git(repo, 'rev-parse', 'HEAD'), head)
  assert.equal(readFileSync(join(repo, 'tracked.txt'), 'utf8'), 'unstaged\n')
  assert.equal(readFileSync(join(repo, 'untracked.txt'), 'utf8'), 'untracked\n')
  assert.ok((await listWorktrees(repo)).some((entry) => entry.path === worktree.path))
})

test('groups by repository, basing linked worktrees on the selected detached HEAD', async (t) => {
  const { root, repo } = fixture(t)
  const head = init(repo)
  const mainWorktree = await createWorktree(repo, 'from-main')
  const detached = join(root, 'linked 项目')
  git(repo, 'worktree', 'add', '--quiet', '--detach', detached, head)
  git(detached, 'commit', '--quiet', '--allow-empty', '-m', 'linked-only commit')
  const linkedHead = git(detached, 'rev-parse', 'HEAD')
  assert.notEqual(linkedHead, head)

  const linkedWorktree = await createWorktree(detached, 'from-linked')
  assert.equal(dirname(linkedWorktree.path), dirname(mainWorktree.path))
  assert.equal(linkedWorktree.head, linkedHead)
  assert.equal(git(linkedWorktree.path, 'rev-parse', 'HEAD'), linkedHead)
  assert.equal(git(detached, 'rev-parse', 'HEAD'), linkedHead)
  assert.equal(git(detached, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD')
  const secondRepo = join(root, 'other', 'project 中文 with spaces')
  init(secondRepo)
  const secondWorktree = await createWorktree(secondRepo, 'from-main')
  assert.notEqual(dirname(secondWorktree.path), dirname(mainWorktree.path))
})

test('rejects invalid names without reserving a path or creating a branch', async (t) => {
  const { home, repo } = fixture(t)
  init(repo)
  for (const name of ['', '../outside', 'a/b', 'a\\b', '-option', '_leading', 'two words', '项目', 'a\n', 'x'.repeat(65)]) {
    await assert.rejects(createWorktree(repo, name), /Invalid worktree name/)
  }
  assert.equal(git(repo, 'branch', '--list', '--format=%(refname:short)'), 'main')
  assert.equal(existsSync(home), false)
})

test('rejects an existing branch or target without modifying it', async (t) => {
  const { repo } = fixture(t)
  const head = init(repo)
  const managed = await createWorktree(repo, 'first')
  const group = dirname(managed.path)
  git(repo, 'branch', 'taken', 'HEAD')
  await assert.rejects(createWorktree(repo, 'taken'), /Branch already exists/)
  assert.equal(git(repo, 'rev-parse', 'taken'), head)
  assert.equal(existsSync(join(group, 'taken')), false)

  const empty = join(group, 'empty')
  mkdirSync(empty)
  await assert.rejects(createWorktree(repo, 'empty'), { code: 'EEXIST' })
  assert.deepEqual(readdirSync(empty), [])
  const occupied = join(group, 'occupied')
  writeFileSync(occupied, 'keep me')
  await assert.rejects(createWorktree(repo, 'occupied'), { code: 'EEXIST' })
  assert.equal(readFileSync(occupied, 'utf8'), 'keep me')
  assert.equal(git(repo, 'branch', '--list', 'empty', 'occupied'), '')
})

test('rejects a managed home resolving inside the checkout', async (t) => {
  const { home, repo } = fixture(t)
  init(repo)
  symlinkSync(repo, home, 'dir')
  await assert.rejects(createWorktree(repo, 'inside'), /outside existing checkouts/)
  assert.equal(existsSync(join(repo, 'worktrees')), false)
  assert.equal(git(repo, 'branch', '--list', 'inside'), '')
})
