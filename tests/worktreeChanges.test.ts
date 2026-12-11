import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { getWorktreeChanges } from '../src/main/worktreeChanges'

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd()
}

function fixture(t: TestContext, initial = true): { temp: string; root: string } {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'desktop-code-stats-')))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const root = join(temp, 'main checkout')
  mkdirSync(root)
  git(root, 'init', '-b', 'main')
  if (initial) {
    writeFileSync(join(root, 'tracked.txt'), 'one\ntwo\nthree\n')
    writeFileSync(join(root, '.gitignore'), '*.ignored\n')
    git(root, 'add', '.')
    git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'fixture')
  }
  return { temp, root }
}

test('combines staged and unstaged text without double-counting, plus untracked text', async (t) => {
  const { temp, root } = fixture(t)
  writeFileSync(join(root, 'tracked.txt'), 'one\nstaged\nthree\n')
  git(root, 'add', 'tracked.txt')
  writeFileSync(join(root, 'tracked.txt'), 'one\nunstaged\nthree\nextra\n')
  writeFileSync(join(root, '新文件.txt'), 'new\nno final newline')
  writeFileSync(join(root, 'auto.ignored'), 'ignored\n')
  writeFileSync(join(root, 'binary.dat'), Buffer.from([0, 10, 0, 10]))
  const external = join(temp, 'external')
  writeFileSync(external, 'not included\n')
  symlinkSync(external, join(root, 'link'))
  mkdirSync(join(root, 'subdir'))
  const index = readFileSync(join(root, '.git', 'index'))
  const result = await getWorktreeChanges(join(root, 'subdir'))
  assert.deepEqual(result, { path: root, branch: 'main', head: git(root, 'rev-parse', 'HEAD'), added: 4, deleted: 1, partial: false })
  assert.deepEqual(readFileSync(join(root, '.git', 'index')), index)
})

test('reports only the selected linked worktree, including a detached HEAD', async (t) => {
  const { temp, root } = fixture(t)
  const linked = join(temp, 'linked checkout')
  git(root, 'worktree', 'add', '--detach', linked)
  writeFileSync(join(root, 'tracked.txt'), 'change in main\n')
  writeFileSync(join(linked, 'tracked.txt'), 'one\nthree\n')
  const result = await getWorktreeChanges(linked)
  assert.deepEqual(result, { path: linked, branch: null, head: git(root, 'rev-parse', 'HEAD'), added: 0, deleted: 1, partial: false })
})

test('counts an unborn branch against an empty tree and handles non-Git folders', async (t) => {
  const { temp, root } = fixture(t, false)
  writeFileSync(join(root, 'draft.txt'), 'staged\n')
  git(root, 'add', 'draft.txt')
  writeFileSync(join(root, 'draft.txt'), 'staged\nunstaged\n')
  assert.deepEqual(await getWorktreeChanges(root), { path: root, branch: 'main', head: null, added: 2, deleted: 0, partial: false })
  assert.equal(await getWorktreeChanges(temp), null)
})

test('does not execute configured clean filters when refreshing the panel', async (t) => {
  const { root } = fixture(t)
  writeFileSync(join(root, '.gitattributes'), 'tracked.txt filter=probe\n')
  git(root, 'config', 'filter.probe.clean', 'touch filter-ran; cat')
  git(root, 'config', 'filter.probe.required', 'true')
  writeFileSync(join(root, 'tracked.txt'), 'four\n')
  const result = await getWorktreeChanges(root)
  assert.equal(result?.added, 2)
  assert.equal(result?.deleted, 3)
  assert.equal(existsSync(join(root, 'filter-ran')), false)
})
