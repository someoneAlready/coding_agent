import { useState } from 'react'
import { Brain, ChevronRight } from 'lucide-react'
import type { ChatItem, ThinkingBlock, TextBlock, ToolUseBlock } from '@shared/types'
import { MarkdownText } from './MarkdownText'
import { ToolCard } from './ToolCard'
import { useT } from '../../i18n'

export function AssistantMessage({
  item,
  showThinking,
  compact
}: {
  item: Extract<ChatItem, { kind: 'assistant' }>
  showThinking: boolean
  /** True when the previous item is also an assistant message from the same turn. */
  compact?: boolean
}): React.JSX.Element {
  const t = useT()
  if (item.parentToolUseId) {
    // Subagent chatter: keep it in the transcript but visually subordinate.
    return (
      <div className={`message message--subagent ${compact ? 'is-compact' : ''}`}>
        <div className="subagent-label">{t('chat.subagent')}</div>
        <BlockList item={item} showThinking={showThinking} />
      </div>
    )
  }

  return (
    <div className={`message message--assistant ${compact ? 'is-compact' : ''}`}>
      <BlockList item={item} showThinking={showThinking} />
      {item.streaming && item.blocks.length === 0 && <span className="caret" />}
    </div>
  )
}

function BlockList({
  item,
  showThinking
}: {
  item: Extract<ChatItem, { kind: 'assistant' }>
  showThinking: boolean
}): React.JSX.Element {
  return (
    <>
      {item.blocks.map((block, index) => {
        if (block.type === 'thinking') {
          if (!showThinking) return null
          return <ThinkingView key={index} block={block} />
        }
        if (block.type === 'text') {
          return <TextBlockView key={index} block={block} />
        }
        return <ToolCard key={(block as ToolUseBlock).id || index} block={block as ToolUseBlock} />
      })}
    </>
  )
}

function TextBlockView({ block }: { block: TextBlock }): React.JSX.Element {
  if (!block.text.trim()) {
    return block.partial ? <span className="caret" /> : <></>
  }
  return (
    <div className="text-block">
      <MarkdownText text={block.text} />
      {block.partial && <span className="caret" />}
    </div>
  )
}

function ThinkingView({ block }: { block: ThinkingBlock }): React.JSX.Element {
  const t = useT()
  const [open, setOpen] = useState(false)
  const preview = block.thinking.replace(/\s+/g, ' ').trim().slice(0, 70)

  return (
    <div className={`thinking ${open ? 'is-open' : ''}`}>
      <button type="button" className="thinking-head" onClick={() => setOpen((v) => !v)}>
        <ChevronRight size={12} className={`tool-chevron ${open ? 'is-open' : ''}`} />
        <Brain size={12} />
        <span>{t('chat.thinking')}</span>
        {!open && <span className="thinking-preview">{preview}…</span>}
        {block.partial && <span className="thinking-live">…</span>}
      </button>
      {open && <div className="thinking-body">{block.thinking}</div>}
    </div>
  )
}
