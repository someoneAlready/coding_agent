import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ShieldQuestion, X } from 'lucide-react'
import type { AskUserQuestion, PermissionDecision, PermissionUpdate } from '@shared/types'
import type { PermissionPrompt } from '../../store'
import { Button } from '../common/Button'
import { prettyJson } from '../../lib/format'
import { useT } from '../../i18n'

const DESTINATION_KEY = {
  userSettings: 'permission.allProjects',
  projectSettings: 'permission.thisProject',
  localSettings: 'permission.thisProject',
  session: 'permission.thisSession',
  cliArg: 'permission.thisSession'
} as const

export function PermissionDialog({
  prompt,
  onAnswer
}: {
  prompt: PermissionPrompt
  onAnswer: (decision: PermissionDecision) => void
}): React.JSX.Element {
  const questions = useMemo(() => extractQuestions(prompt), [prompt])
  if (questions) {
    return <AskUserQuestionDialog prompt={prompt} questions={questions} onAnswer={onAnswer} />
  }
  return <ToolPermissionDialog prompt={prompt} onAnswer={onAnswer} />
}

function extractQuestions(prompt: PermissionPrompt): AskUserQuestion[] | null {
  if (prompt.toolName !== 'AskUserQuestion') return null
  const input = prompt.input as { questions?: unknown } | undefined
  if (!input || !Array.isArray(input.questions)) return null
  return input.questions as AskUserQuestion[]
}

function ToolPermissionDialog({
  prompt,
  onAnswer
}: {
  prompt: PermissionPrompt
  onAnswer: (decision: PermissionDecision) => void
}): React.JSX.Element {
  const t = useT()
  const allowRef = useRef<HTMLButtonElement>(null)
  const denyRef = useRef<HTMLButtonElement>(null)
  const [showSuggestions, setShowSuggestions] = useState(false)

  // Respect the CLI's "do not let a stray keystroke approve" hint.
  useEffect(() => {
    if (prompt.defaultToNo) denyRef.current?.focus()
    else allowRef.current?.focus()
  }, [prompt.defaultToNo, prompt.requestId])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onAnswer({ behavior: 'deny', message: 'The user dismissed the request.' })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onAnswer])

  const allowOnce = (): void => onAnswer({ behavior: 'allow', updatedInput: prompt.input })

  const allowAlways = (update: PermissionUpdate): void =>
    onAnswer({
      behavior: 'allow',
      updatedInput: prompt.input,
      updatedPermissions: [update]
    })

  const title = prompt.title ?? prompt.displayName ?? prompt.toolName
  const ruleSuggestions = prompt.suggestions.filter((s) => s.type === 'addRules' || s.type === 'addDirectories')

  return (
    <div className="modal-backdrop">
      <div className="modal permission-modal" role="dialog" aria-modal="true">
        <header className="modal-head">
          <ShieldQuestion size={16} className="modal-icon" />
          <div>
            <div className="modal-title">
              {t('permission.allow', { tool: title })}
            </div>
            {prompt.decisionReason && <div className="modal-sub">{stripAnsi(prompt.decisionReason)}</div>}
          </div>
        </header>

        <div className="modal-body">
          <PermissionInput prompt={prompt} />
        </div>

        <footer className="modal-foot">
          <div className="modal-foot-left">
            {!prompt.suppressAlwaysAllowRule && ruleSuggestions.length > 0 && (
              <Button variant="ghost" size="sm" onClick={() => setShowSuggestions((v) => !v)}>
                {t('permission.alwaysAllow')}
              </Button>
            )}
          </div>
          <div className="modal-foot-right">
            <Button
              ref={denyRef}
              variant="secondary"
              onClick={() => onAnswer({ behavior: 'deny', message: 'The user declined this tool call.' })}
            >
              <X size={13} /> {t('permission.deny')}
            </Button>
            <Button ref={allowRef} variant="primary" onClick={allowOnce}>
              <Check size={13} /> {t('permission.allowOnce')}
            </Button>
          </div>
        </footer>

        {showSuggestions && (
          <div className="suggestion-list">
            {ruleSuggestions.map((suggestion, index) => (
              <button
                key={index}
                type="button"
                className="suggestion"
                onClick={() => allowAlways(suggestion as PermissionUpdate)}
              >
                <span className="suggestion-main">{describeSuggestion(suggestion, t)}</span>
                <span className="suggestion-scope">
                  {'destination' in suggestion
                    ? t(
                        DESTINATION_KEY[
                          suggestion.destination as keyof typeof DESTINATION_KEY
                        ] ?? 'permission.thisSession'
                      )
                    : ''}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function describeSuggestion(
  suggestion: PermissionUpdate,
  t: (key: 'permission.addDirectories' | 'permission.switchMode', vars: Record<string, string>) => string
): string {
  if (suggestion.type === 'addRules') {
    return suggestion.rules
      .map((rule) => (rule.ruleContent ? `${rule.toolName}(${rule.ruleContent})` : rule.toolName))
      .join(', ')
  }
  if (suggestion.type === 'addDirectories') {
    return t('permission.addDirectories', { dirs: suggestion.directories.join(', ') })
  }
  if (suggestion.type === 'setMode') return t('permission.switchMode', { mode: suggestion.mode })
  return suggestion.type
}

function PermissionInput({ prompt }: { prompt: PermissionPrompt }): React.JSX.Element {
  const t = useT()
  const input = prompt.input as Record<string, unknown> | undefined

  if (prompt.toolName === 'Bash' && typeof input?.command === 'string') {
    return (
      <>
        <div className="perm-label">{t('permission.command')}</div>
        <pre className="perm-pre">{input.command}</pre>
        {typeof input.description === 'string' && <div className="perm-desc">{input.description}</div>}
      </>
    )
  }

  if ((prompt.toolName === 'Edit' || prompt.toolName === 'Write') && input) {
    return (
      <>
        <div className="perm-label">{String(input.file_path ?? 'File')}</div>
        {typeof input.old_string === 'string' && (
          <pre className="perm-pre perm-pre--removed">{input.old_string}</pre>
        )}
        {(typeof input.new_string === 'string' || typeof input.content === 'string') && (
          <pre className="perm-pre perm-pre--added">
            {String(input.new_string ?? input.content ?? '')}
          </pre>
        )}
      </>
    )
  }

  return (
    <>
      <div className="perm-label">{t('permission.input')}</div>
      <pre className="perm-pre">{prettyJson(prompt.input)}</pre>
    </>
  )
}

function AskUserQuestionDialog({
  prompt,
  questions,
  onAnswer
}: {
  prompt: PermissionPrompt
  questions: AskUserQuestion[]
  onAnswer: (decision: PermissionDecision) => void
}): React.JSX.Element {
  const t = useT()
  const [answers, setAnswers] = useState<Record<string, string[]>>({})

  const toggle = (question: string, label: string, multiSelect: boolean): void => {
    setAnswers((current) => {
      const selected = current[question] ?? []
      const next = multiSelect
        ? selected.includes(label)
          ? selected.filter((l) => l !== label)
          : [...selected, label]
        : [label]
      return { ...current, [question]: next }
    })
  }

  const complete = questions.every((q) => (answers[q.question] ?? []).length > 0)

  const submit = (): void => {
    const flat: Record<string, string> = {}
    for (const question of questions) {
      const selected = answers[question.question] ?? []
      if (selected.length) flat[question.question] = selected.join(', ')
    }
    onAnswer({
      behavior: 'allow',
      updatedInput: { ...(prompt.input as object), answers: flat }
    })
  }

  return (
    <div className="modal-backdrop">
      <div className="modal question-modal" role="dialog" aria-modal="true">
        <header className="modal-head">
          <div className="modal-title">{t('question.title')}</div>
        </header>
        <div className="modal-body">
          {questions.map((question) => (
            <div key={question.question} className="question">
              <div className="question-head">
                <span className="question-chip">{question.header}</span>
                <span className="question-text">{question.question}</span>
              </div>
              <div className="question-options">
                {question.options.map((option) => {
                  const selected = (answers[question.question] ?? []).includes(option.label)
                  return (
                    <button
                      key={option.label}
                      type="button"
                      className={`option ${selected ? 'is-selected' : ''}`}
                      onClick={() => toggle(question.question, option.label, Boolean(question.multiSelect))}
                    >
                      <span className="option-check">{selected ? <Check size={12} /> : null}</span>
                      <span className="option-body">
                        <span className="option-label">{option.label}</span>
                        {option.description && <span className="option-desc">{option.description}</span>}
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
        <footer className="modal-foot">
          <div className="modal-foot-left" />
          <div className="modal-foot-right">
            <Button
              variant="secondary"
              onClick={() => onAnswer({ behavior: 'deny', message: 'The user dismissed the question.' })}
            >
              {t('common.cancel')}
            </Button>
            <Button variant="primary" onClick={submit} disabled={!complete}>
              {t('question.submit')}
            </Button>
          </div>
        </footer>
      </div>
    </div>
  )
}

function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001B\[[0-9;?]*[a-zA-Z]/g, '')
}
