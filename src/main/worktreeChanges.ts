import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { WorktreeChanges } from '@shared/types'
import { gitInWorktree } from './worktrees'

const MAX_UNTRACKED_BYTES = 32 * 1024 * 1024
const MAX_UNTRACKED_FILES = 1000
const EMPTY_FILE = process.platform === 'win32' ? 'NUL' : '/dev/null'

function readStatus(output: string): { branch: string | null; head: string | null; untracked: string[] } {
  let branch: string | null = null
  let head: string | null = null
  const untracked: string[] = []
  const records = output.split('\0')
  for (let i = 0; i < records.length; i++) {
    const row = records[i]
    if (row.startsWith('# branch.head ')) {
      const value = row.slice(14)
      if (value !== '(detached)' && value !== '(unknown)') branch = value
    } else if (row.startsWith('# branch.oid ')) {
      const value = row.slice(13)
      if (/^[a-f0-9]{40,64}$/.test(value)) head = value
    } else if (row.startsWith('? ')) {
      untracked.push(row.slice(2))
    } else if (row.startsWith('2 ')) {
      i++ // Rename/copy records have a second path, which is not a status record.
    }
  }
  return { branch, head, untracked }
}

function trackedChanges(output: string): { added: number; deleted: number } {
  let added = 0
  let deleted = 0
  const records = output.split('\0')
  for (let i = 0; i < records.length; i++) {
    const match = /^([\d-]+)\t([\d-]+)\t([\s\S]*)$/.exec(records[i])
    if (!match) continue
    if (!match[3]) i += 2 // NUL-delimited old and new paths follow a rename.
    if (match[1] !== '-' && match[2] !== '-') {
      added += Number(match[1])
      deleted += Number(match[2])
    }
  }
  return { added, deleted }
}

async function countUntracked(path: string, remaining: number): Promise<{ lines: number; bytes: number } | null> {
  // Do not follow symlinks or block on a path replaced with a FIFO.
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile()) return { lines: 0, bytes: 0 }
    if (stat.size > remaining) return null
    const data = Buffer.allocUnsafe(stat.size)
    let bytes = 0
    while (bytes < data.length) {
      const read = await file.read(data, bytes, data.length - bytes, bytes)
      if (!read.bytesRead) break
      bytes += read.bytesRead
    }
    // Like Git's default binary detection, check for NUL in the first 8 KiB.
    if (data.subarray(0, Math.min(bytes, 8000)).includes(0)) return { lines: 0, bytes }
    let lines = bytes > 0 && data[bytes - 1] !== 10 ? 1 : 0
    for (let i = 0; i < bytes; i++) if (data[i] === 10) lines++
    return { lines, bytes }
  } finally {
    await file.close()
  }
}

/** Net text changes versus HEAD in the session's checkout, including untracked text. */
export async function getWorktreeChanges(cwd: string): Promise<WorktreeChanges | null> {
  let root: string
  try {
    const top = await gitInWorktree(cwd, ['rev-parse', '--show-toplevel'], true)
    root = await realpath(top.replace(/\r?\n$/, ''))
  } catch {
    return null
  }
  // Status/diff can invoke a repository's configured clean filters. A passive
  // panel must not run those commands (or mark them required).
  const filterKeys = await gitInWorktree(root, ['config', '--null', '--name-only', '--get-regexp', '^filter\\..*\\.(clean|process|required)$'], true)
    .catch((error: { code?: string | number }) => {
      if (error.code === 1) return ''
      throw error
    })
  const filterOverrides = [...new Set(filterKeys.split('\0').filter(Boolean).map((key) => key.slice(0, key.lastIndexOf('.'))))]
    .flatMap((filter) => ['-c', `${filter}.clean=`, '-c', `${filter}.process=`, '-c', `${filter}.required=false`])
  const git = (args: string[]) => gitInWorktree(root, [...filterOverrides, ...args], true)
  const { branch, head, untracked } = readStatus(await git([
    'status', '--porcelain=v2', '--branch', '--untracked-files=all', '--ignore-submodules=all', '-z'
  ]))
  const base = head ?? (await git(['hash-object', '-t', 'tree', EMPTY_FILE])).trim()
  const diff = await git([
    'diff', '--numstat', '-z', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', '--find-renames', base, '--'
  ])
  const tally = trackedChanges(diff)
  let remaining = MAX_UNTRACKED_BYTES
  let partial = untracked.length > MAX_UNTRACKED_FILES
  for (const name of untracked.slice(0, MAX_UNTRACKED_FILES)) {
    const path = resolve(root, name)
    const suffix = relative(root, path)
    if (!suffix || suffix === '..' || suffix.startsWith(`..${sep}`) || isAbsolute(suffix)) continue
    try {
      if (await realpath(path) !== path) continue
      const counted = await countUntracked(path, remaining)
      if (counted) {
        tally.added += counted.lines
        remaining -= counted.bytes
      } else {
        partial = true
      }
    } catch (error) {
      if (!['ENOENT', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) partial = true
    }
  }
  return { path: root, branch, head, ...tally, partial }
}
