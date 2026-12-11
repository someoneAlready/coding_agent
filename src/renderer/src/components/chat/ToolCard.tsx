import { useState } from 'react'
import {
  ChevronRight,
  FileText,
  FolderSearch,
  Globe,
  ListTree,
  Pencil,
  Search,
  Sparkles,
  SquareTerminal,
  Wrench
} from 'lucide-react'
import type { ToolResult, ToolUseBlock } from '@shared/types'
import { prettyJson, stripAnsi } from '../../lib/format'
import { MarkdownText } from './MarkdownText'
import { PreviewableImage } from './PreviewableImage'
import { useT } from '../../i18n'

const TOOL_ICONS: Record<string, React.ReactNode> = {
  Bash: <SquareTerminal size={12} />,
  Read: <FileText size={12} />,
  Write: <Pencil size={12} />,
  Edit: <Pencil size={12} />,
  Glob: <FolderSearch size={12} />,
  Grep: <Search size={12} />,
  WebFetch: <Globe size={12} />,
  WebSearch: <Globe size={12} />,
  Agent: <Sparkles size={12} />,
  Task: <Sparkles size={12} />,
  TodoWrite: <ListTree size={12} />
}

export function ToolCard({ block }: { block: ToolUseBlock }): React.JSX.Element {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [fullOutput, setFullOutput] = useState<string | null>(null)
  const [loadingFull, setLoadingFull] = useState(false)

  const status = block.result ? (block.result.isError ? 'error' : 'done') : block.partial ? 'streaming' : 'running'

  const summary = describeTool(block)
  const icon = TOOL_ICONS[block.name] ?? <Wrench size={12} />

  const loadFull = async (): Promise<void> => {
    if (!block.result?.payloadRef || fullOutput != null) return
    setLoadingFull(true)
    const text = await window.claude.getPayload(block.result.payloadRef)
    setFullOutput(text ?? block.result.content)
    setLoadingFull(false)
  }

  return (
    <div className={`tool-card tool-card--${status}`}>
      <button
        type="button"
        className="tool-head"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <ChevronRight size={12} className={`tool-chevron ${open ? 'is-open' : ''}`} />
        <span className="tool-icon">{icon}</span>
        <span className="tool-name">{block.name}</span>
        <span className="tool-summary">{summary}</span>
        <span className={`tool-status tool-status--${status}`}>
          {status === 'streaming'
            ? '…'
            : status === 'running'
              ? t('chat.toolRunning')
              : status === 'error'
                ? t('chat.toolFailed')
                : t('chat.toolDone')}
        </span>
      </button>

      {open && (
        <div className="tool-body">
          <ToolInput block={block} />
          {block.result && (
            <div className="tool-result">
              <div className="tool-result-label">
                {t('chat.output')}
                {block.result.truncated && (
                  <span className="tool-truncated">
                    {fullOutput == null ? (
                      <button type="button" onClick={loadFull} disabled={loadingFull}>
                        {loadingFull
                          ? t('common.loading')
                          : t('chat.showAll', { size: formatBytes(block.result.byteLength) })}
                      </button>
                    ) : (
                      <span className="muted">{t('chat.fullOutput')}</span>
                    )}
                  </span>
                )}
              </div>
              <ToolOutput result={block.result} override={fullOutput} />
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function ToolInput({ block }: { block: ToolUseBlock }): React.JSX.Element {
  const t = useT()
  const input = block.input as Record<string, unknown> | undefined

  if (block.name === 'Bash' && input && typeof input.command === 'string') {
    return (
      <div className="tool-section">
        <div className="tool-section-label">
          {t('chat.command')}
          {typeof input.description === 'string' && <span className="muted"> — {input.description}</span>}
        </div>
        <pre className="tool-pre">{input.command}</pre>
      </div>
    )
  }

  if ((block.name === 'Edit' || block.name === 'Write') && input) {
    return (
      <div className="tool-section">
        <div className="tool-section-label">{String(input.file_path ?? 'file')}</div>
        {typeof input.old_string === 'string' && (
          <pre className="tool-pre tool-pre--removed">{input.old_string}</pre>
        )}
        {typeof input.new_string === 'string' && (
          <pre className="tool-pre tool-pre--added">{input.new_string}</pre>
        )}
        {typeof input.content === 'string' && <pre className="tool-pre tool-pre--added">{input.content}</pre>}
      </div>
    )
  }

  if (block.name === 'Read' && input) {
    return (
      <div className="tool-section">
        <div className="tool-section-label">{String(input.file_path ?? 'file')}</div>
      </div>
    )
  }

  if (block.name === 'Glob' || block.name === 'Grep') {
    return (
      <div className="tool-section">
        <div className="tool-section-label">
          {String(input?.pattern ?? '')} {input?.path ? <span className="muted">in {String(input.path)}</span> : null}
        </div>
      </div>
    )
  }

  return (
    <div className="tool-section">
      <pre className="tool-pre">{prettyJson(block.input)}</pre>
    </div>
  )
}

function ToolOutput({ result, override }: { result: ToolResult; override: string | null }): React.JSX.Element {
  const t = useT()
  const text = stripAnsi(override ?? result.content ?? '')

  if (!text.trim() && !result.images?.length) {
    return (
      <div className="tool-empty">
        {result.isError ? t('chat.failedNoOutput') : t('chat.noOutput')}
      </div>
    )
  }

  // Render file reads and markdown-ish output as markdown; everything else raw.
  const looksLikeMarkdown = /^#{1,6}\s|\n\s*[-*]\s|\*\*[^*]+\*\*/.test(text) && text.length < 20_000

  return (
    <>
      {result.images?.map((image, i) => (
        <PreviewableImage
          key={i}
          className="tool-image"
          src={`data:${image.mediaType};base64,${image.data}`}
          alt={image.name ?? t('chat.output')}
        />
      ))}
      {looksLikeMarkdown ? (
        <MarkdownText text={text} />
      ) : (
        <pre className="tool-pre tool-pre--output">{text}</pre>
      )}
    </>
  )
}

function formatBytes(bytes?: number): string {
  if (!bytes) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** One-line description of what the tool call does. */
export function describeTool(block: ToolUseBlock): string {
  const input = (block.input ?? {}) as Record<string, unknown>
  switch (block.name) {
    case 'Bash':
      return typeof input.command === 'string' ? input.command.slice(0, 90) : ''
    case 'Read':
    case 'Write':
    case 'Edit':
      return shortFile(String(input.file_path ?? ''))
    case 'Glob':
    case 'Grep':
      return String(input.pattern ?? '')
    case 'WebFetch':
    case 'WebSearch':
      return String(input.url ?? input.query ?? '')
    case 'Agent':
    case 'Task':
      return String(input.description ?? input.prompt ?? '').slice(0, 70)
    case 'AskUserQuestion': {
      const questions = input.questions as Array<{ question?: string }> | undefined
      return questions?.[0]?.question?.slice(0, 80) ?? ''
    }
    default: {
      if (typeof input.description === 'string') return input.description.slice(0, 80)
      if (typeof input.path === 'string') return shortFile(input.path)
      return ''
    }
  }
}

function shortFile(path: string): string {
  if (!path) return ''
  const parts = path.split('/').filter(Boolean)
  return parts.length > 1 ? '…/' + parts.slice(-2).join('/') : path
}
