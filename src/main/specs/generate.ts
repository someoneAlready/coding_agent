import type { SpecDetail } from '@shared/types'
import { ClaudeProcess } from '../claude/ClaudeProcess'
import { saveSpecFile, getSpec } from './store'

/**
 * Generating a spec must never mutate the repo: the model only reads to ground
 * its design, then the host writes the three documents itself.
 */
const READ_ONLY_TOOLS = ['Read', 'Grep', 'Glob', 'LS']

const SECTIONS = ['requirements', 'design', 'tasks'] as const
type Section = (typeof SECTIONS)[number]

function buildPrompt(detail: SpecDetail, section: Section): string {
  const shared = `
You are writing one document of a spec-driven-development plan. This is a
document-writing task, not an implementation task: do not modify any files.

Feature title: ${detail.title}
User requirement:
"""
${detail.input}
"""
`

  if (section === 'requirements') {
    return `${shared}
Write \`requirements.md\`.

- Start with "# 需求" (or "# Requirements" if the requirement is in English).
- Add a short "## 背景" / "## Background" explaining why this is needed.
- Then a "## 需求" / "## Requirements" list. Give every requirement a stable ID
  (R1, R2, ...) and use "**必须**" / "**MUST**" or "**应该**" / "**SHOULD**".
- Then "## 验收标准" / "## Acceptance criteria": concrete, checkable statements.
- Explore the repository first if that helps you be precise.

Output ONLY the markdown document. No preamble, no code fence around it.`
  }

  if (section === 'design') {
    return `${shared}
Write \`design.md\`, the technical design that satisfies the requirements.

Explore the repository and reference real files and symbols you find.

- "# 设计" / "# Design"
- "## 总体方案" / "## Approach" — the chosen approach in a few paragraphs.
- "## 影响范围" / "## Affected areas" — actual file paths that will change.
- "## 数据与接口" / "## Data and interfaces" — types, APIs, schemas.
- "## 关键决策" / "## Key decisions" — include the alternatives you rejected and why.
- "## 风险" / "## Risks" — what could go wrong and how it is mitigated.

Output ONLY the markdown document. No preamble, no code fence around it.`
  }

  return `${shared}
Write \`tasks.md\`: an ordered implementation checklist that a developer (or an
agent) will execute one task at a time in separate sessions.

Rules — follow them exactly, a parser depends on the shape:

1. Use level-2 headings numbered like "## 1. Task title" (or "## 1. 任务标题").
2. Under each heading put ONE checkbox line: "- [ ] short imperative
   description". Optionally follow it with indented bullet points giving the
   concrete steps, file paths, and how to verify.
3. Each task must be independently completable and leave the project working.
4. Order tasks so dependencies come first. Aim for 3–8 tasks.
5. Do not check any box.

Output ONLY the markdown document. No preamble, no code fence around it.`
}

/** Run one read-only turn and return the assistant's final text. */
function runOneTurn(
  binary: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
  prompt: string,
  signal: AbortSignal
): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = new ClaudeProcess(
      binary,
      {
        cwd,
        permissionMode: 'default',
        allowedTools: READ_ONLY_TOOLS
      },
      env,
      // These are throwaway document-writing turns: keeping them out of
      // ~/.claude/projects means they never show up in the History list.
      ['--no-session-persistence']
    )

    let buffer = ''
    let settled = false
    const finish = (fn: () => void): void => {
      if (settled) return
      settled = true
      proc.kill()
      fn()
    }

    signal.addEventListener('abort', () => finish(() => reject(new Error('cancelled'))), { once: true })

    proc.on('frame', (frame: Record<string, unknown>) => {
      const type = frame.type
      if (type === 'assistant') {
        const message = frame.message as { content?: Array<{ type?: string; text?: string }> } | undefined
        for (const block of message?.content ?? []) {
          if (block.type === 'text' && typeof block.text === 'string') buffer += block.text
        }
        return
      }
      if (type === 'result') {
        const result = typeof frame.result === 'string' ? frame.result : ''
        finish(() => resolve(result.trim() || buffer.trim()))
        return
      }
      if (type === 'control_request') {
        const requestId = String(frame.request_id ?? '')
        const request = frame.request as { subtype?: string; tool_name?: string; input?: unknown } | undefined
        if (request?.subtype === 'can_use_tool' && READ_ONLY_TOOLS.includes(request.tool_name ?? '')) {
          proc.respondToControlRequest(requestId, {
            behavior: 'allow',
            updatedInput: request.input
          })
        } else {
          proc.respondToControlRequest(requestId, {
            behavior: 'deny',
            message: 'Spec generation is read-only.'
          })
        }
      }
    })

    proc.on('spawnError', (error) => finish(() => reject(error)))
    proc.on('exit', () => finish(() => reject(new Error('claude exited before returning a result'))))

    proc.sendUserText(prompt)
  })
}

export async function generateSpecPlan(
  binary: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
  specId: string,
  signal: AbortSignal
): Promise<SpecDetail> {
  const initial = getSpec(cwd, specId)
  if (!initial) throw new Error('Spec not found')

  let detail = initial
  // Sequential: each document builds on the ones before it.
  for (const section of SECTIONS) {
    if (signal.aborted) throw new Error('cancelled')
    const prompt = buildPrompt(detail, section)
    const text = await runOneTurn(binary, env, cwd, prompt, signal)
    if (!text.trim()) throw new Error(`The model returned an empty ${section} document.`)
    detail = saveSpecFile(cwd, specId, section, text)
  }
  return detail
}
