import { useEffect, useRef, useState } from 'react'
import { ArrowDown } from 'lucide-react'
import appIcon from '../../assets/icon.png'
import type { SessionState } from '../../store'
import { useT } from '../../i18n'
import { AssistantMessage } from './AssistantMessage'
import { NoticeMessage, UserMessage } from './UserMessage'
import { TurnFooter } from './TurnFooter'

export function ChatView({
  session,
  showThinking,
  onRecall
}: {
  session: SessionState
  showThinking: boolean
  onRecall: (messageId: string) => void
}): React.JSX.Element {
  const t = useT()
  const scrollerRef = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)
  const [showJump, setShowJump] = useState(false)

  // Follow the tail while streaming, but never fight the user's scroll.
  useEffect(() => {
    if (!stickToBottom.current) return
    const el = scrollerRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [session.items, session.running])

  const onScroll = (): void => {
    const el = scrollerRef.current
    if (!el) return
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80
    stickToBottom.current = atBottom
    setShowJump(!atBottom)
  }

  const jumpToLatest = (): void => {
    stickToBottom.current = true
    setShowJump(false)
    const el = scrollerRef.current
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }

  // A fresh session starts at the bottom again.
  useEffect(() => {
    stickToBottom.current = true
    setShowJump(false)
  }, [session.localId])

  return (
    <div className="chat-wrap">
      <div className="chat-scroll" ref={scrollerRef} onScroll={onScroll}>
        <div className="chat-inner">
          {session.items.length === 0 && <EmptyState cwd={session.cwd} />}
          {session.items.map((item, index) => {
            if (item.kind === 'user') {
              return (
                <UserMessage
                  key={item.id}
                  item={item}
                  onRecall={item.editable && !session.exited ? () => onRecall(item.id) : undefined}
                  recallDisabled={!!session.composerAction || session.effortUpdating}
                />
              )
            }
            if (item.kind === 'notice') return <NoticeMessage key={item.id} item={item} />
            // Consecutive assistant messages belong to the same turn; pull them
            // together so the transcript does not look double-spaced.
            const prev = session.items[index - 1]
            const compact = prev?.kind === 'assistant' && prev.parentToolUseId === item.parentToolUseId
            return (
              <AssistantMessage
                key={item.id}
                item={item}
                showThinking={showThinking}
                compact={compact}
              />
            )
          })}
          {session.lastResult && <TurnFooter result={session.lastResult} />}
        </div>
      </div>
      {showJump && (
        <button type="button" className="jump-bottom" onClick={jumpToLatest}>
          <ArrowDown size={13} /> {t('chat.jumpToLatest')}
        </button>
      )}
    </div>
  )
}

function EmptyState({ cwd }: { cwd: string }): React.JSX.Element {
  const t = useT()
  return (
    <div className="empty-state">
      <img className="empty-mark" src={appIcon} alt="" />
      <h2>{t('empty.title')}</h2>
      <p className="empty-cwd">{cwd}</p>
      <ul className="empty-hints">
        <li>
          <kbd>⏎</kbd> {t('empty.send')} · <kbd>⇧⏎</kbd> {t('empty.newline')}
        </li>
        <li>
          <kbd>/</kbd> {t('empty.slash')} · <kbd>⌘V</kbd> {t('empty.paste')}
        </li>
        <li>{t('empty.approval')}</li>
      </ul>
    </div>
  )
}
