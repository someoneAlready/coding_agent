import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type {
  CreateSpecOptions,
  SpecDetail,
  SpecPhase,
  SpecSummary,
  SpecTask
} from '@shared/types'
import { encodeProjectPath, canonicalCwd } from '../claude/sessionStore'

/**
 * Specs live outside the project so they never pollute the user's repo:
 *
 *   ~/.claude-desktop/specs/<encoded-cwd>/<spec-id>/
 *     meta.json
 *     requirements.md
 *     design.md
 *     tasks.md
 *
 * tasks.md is the source of truth for task state — editing the checkboxes there
 * is exactly what the UI toggles do.
 */

interface SpecMeta {
  id: string
  cwd: string
  title: string
  input: string
  phase: SpecPhase
  createdAt: number
  updatedAt: number
}

function specsRoot(): string {
  const base = process.env.CLAUDE_DESKTOP_HOME ?? join(homedir(), '.claude-desktop')
  return join(base, 'specs')
}

function projectDir(cwd: string): string {
  return join(specsRoot(), encodeProjectPath(canonicalCwd(cwd)))
}

function specDir(cwd: string, specId: string): string {
  return join(projectDir(cwd), specId)
}

function readFileIfExists(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function writeFile(path: string, content: string): void {
  const dir = path.replace(/\/[^/]+$/, '')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  writeFileSync(path, content, 'utf8')
}

function readMeta(cwd: string, specId: string): SpecMeta | null {
  const raw = readFileIfExists(join(specDir(cwd, specId), 'meta.json'))
  if (!raw) return null
  try {
    return JSON.parse(raw) as SpecMeta
  } catch {
    return null
  }
}

function writeMeta(cwd: string, meta: SpecMeta): void {
  meta.updatedAt = Date.now()
  writeFile(join(specDir(cwd, meta.id), 'meta.json'), JSON.stringify(meta, null, 2))
}

/**
 * Parse tasks.md. Supported shape mirrors what the spec prompt asks for:
 *
 *   ## 1. Title
 *   - [ ] detail line
 *   - [x] another detail
 *   ## 2. Next task
 *
 * Everything else is ignored, so prose around the checklist is harmless.
 */
export function parseTasks(markdown: string | null): SpecTask[] {
  if (!markdown) return []
  const lines = markdown.split(/\r?\n/)
  const tasks: SpecTask[] = []
  let current: SpecTask | null = null

  const headingRe = /^(#{2,4})\s*(?:\d+[.)]\s*)?(.+?)\s*$/
  const checklistRe = /^\s*[-*]\s*\[([ xX])\]\s*(.*)$/

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const box = checklistRe.exec(line)
    if (box) {
      const text = box[2].trim()
      if (!current) {
        // A loose checklist item with no heading still counts as a task.
        current = { id: `t${i}`, title: text, details: [], done: false, line: i }
        tasks.push(current)
      } else {
        current.details.push(text)
      }
      continue
    }
    // Only level 2+ headings are task headings; a level-1 title is the doc title.
    const heading = headingRe.exec(line)
    if (heading) {
      current = { id: `t${i}`, title: heading[2], details: [], done: false, line: i }
      tasks.push(current)
      continue
    }
    if (line.trim()) {
      current = null
    }
  }

  // A task is done only when its own checkbox is checked. The prompt asks for
  // one `- [ ]` line per task, so that first checkbox is the state.
  for (const task of tasks) {
    const section = lines.slice(task.line + 1)
    for (const line of section) {
      if (/^#{2,4}\s/.test(line)) break
      const box = checklistRe.exec(line)
      if (box) {
        task.done = box[1].toLowerCase() === 'x'
        break
      }
    }
  }
  // Headings with no checkbox underneath are section titles, not tasks.
  return tasks.filter((task) => {
    const section = lines.slice(task.line + 1)
    return section.some((line) => {
      if (/^#{2,4}\s/.test(line)) return false
      return checklistRe.test(line)
    })
  })
}

/** Flip the first checkbox belonging to the heading at `line`. */
export function toggleTaskInMarkdown(markdown: string, line: number): string {
  const lines = markdown.split(/\r?\n/)
  if (line < 0 || line >= lines.length) return markdown
  const checklistRe = /^(\s*[-*]\s*\[)([ xX])(\]\s*)/
  for (let i = line + 1; i < lines.length; i++) {
    if (/^#{2,4}\s/.test(lines[i])) break
    const match = checklistRe.exec(lines[i])
    if (match) {
      const next = match[2].toLowerCase() === 'x' ? ' ' : 'x'
      lines[i] = lines[i].replace(checklistRe, `$1${next}$3`)
      return lines.join('\n')
    }
  }
  // Also handle the case where the checkbox is on the heading line itself.
  const self = checklistRe.exec(lines[line])
  if (self) {
    const next = self[2].toLowerCase() === 'x' ? ' ' : 'x'
    lines[line] = lines[line].replace(checklistRe, `$1${next}$3`)
  }
  return lines.join('\n')
}

export function listSpecs(cwd: string): SpecSummary[] {
  const dir = projectDir(cwd)
  if (!existsSync(dir)) return []
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return []
  }

  const summaries: SpecSummary[] = []
  for (const entry of entries) {
    const meta = readMeta(cwd, entry)
    if (!meta) continue
    const tasks = parseTasks(readFileIfExists(join(dir, entry, 'tasks.md')))
    summaries.push({
      id: meta.id,
      cwd: meta.cwd,
      title: meta.title,
      phase: meta.phase,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
      done: tasks.filter((task) => task.done).length,
      total: tasks.length
    })
  }
  return summaries.sort((a, b) => b.updatedAt - a.updatedAt)
}

export function getSpec(cwd: string, specId: string): SpecDetail | null {
  const meta = readMeta(cwd, specId)
  if (!meta) return null
  const dir = specDir(cwd, specId)
  const tasksMd = readFileIfExists(join(dir, 'tasks.md'))
  const tasks = parseTasks(tasksMd)
  return {
    ...meta,
    requirementsMd: readFileIfExists(join(dir, 'requirements.md')),
    designMd: readFileIfExists(join(dir, 'design.md')),
    tasksMd,
    tasks,
    done: tasks.filter((task) => task.done).length,
    total: tasks.length
  }
}

export function createSpec(options: CreateSpecOptions): SpecDetail {
  const id = `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`
  const meta: SpecMeta = {
    id,
    cwd: options.cwd,
    title: options.title,
    input: options.requirement,
    phase: 'draft',
    createdAt: Date.now(),
    updatedAt: Date.now()
  }
  const dir = specDir(options.cwd, id)
  mkdirSync(dir, { recursive: true })
  writeMeta(options.cwd, meta)

  const detail = getSpec(options.cwd, id)
  if (!detail) throw new Error('Failed to create spec')
  return detail
}

export function saveSpecFile(
  cwd: string,
  specId: string,
  file: 'requirements' | 'design' | 'tasks',
  content: string
): SpecDetail {
  const meta = readMeta(cwd, specId)
  if (!meta) throw new Error('Spec not found')

  // The model may wrap the whole reply in a ```markdown fence; strip it so the
  // files stay readable and the checklist parser keeps working.
  const cleaned = stripFence(content)
  writeFile(join(specDir(cwd, specId), `${file}.md`), cleaned)

  const hasAll = ['requirements', 'design', 'tasks'].every((name) =>
    existsSync(join(specDir(cwd, specId), `${name}.md`))
  )
  meta.phase = hasAll ? 'generated' : meta.phase
  writeMeta(cwd, meta)

  const detail = getSpec(cwd, specId)
  if (!detail) throw new Error('Spec not found')
  return detail
}

export function toggleSpecTask(cwd: string, specId: string, line: number): SpecDetail {
  const path = join(specDir(cwd, specId), 'tasks.md')
  const current = readFileIfExists(path)
  if (current == null) throw new Error('tasks.md not found')
  writeFile(path, toggleTaskInMarkdown(current, line))
  const meta = readMeta(cwd, specId)
  if (meta) writeMeta(cwd, meta)
  const detail = getSpec(cwd, specId)
  if (!detail) throw new Error('Spec not found')
  return detail
}

export function deleteSpec(cwd: string, specId: string): void {
  const dir = specDir(cwd, specId)
  // Guard: never remove anything outside the spec root.
  if (!dir.startsWith(specsRoot())) return
  rmSync(dir, { recursive: true, force: true })
}

/** Remove the whole project's spec folder. Used when a project is deleted. */
export function deleteProjectSpecs(cwd: string): void {
  const dir = projectDir(cwd)
  if (!dir.startsWith(specsRoot())) return
  rmSync(dir, { recursive: true, force: true })
}

function stripFence(text: string): string {
  const trimmed = text.trim()
  const match = /^```[a-zA-Z]*\n([\s\S]*?)\n```$/.exec(trimmed)
  return match ? match[1] : trimmed + '\n'
}
