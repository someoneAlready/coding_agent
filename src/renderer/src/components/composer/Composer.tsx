import { useEffect, useEffectEvent, useMemo, useRef, useState, type RefObject } from 'react'
import { ArrowUp, FileText, ListOrdered, Paperclip, Square } from 'lucide-react'
import type { ComposerAttachment, EffortLevel, ImageAttachment, ModelOption, PermissionMode } from '@shared/types'
import { collectFileAttachments, isFileDrag } from '../../lib/fileAttachments'
import { EMPTY_DRAFT, useStore, type SessionState } from '../../store'
import { Button, IconButton } from '../common/Button'
import { EffortMenu, ModeMenu, ModelMenu } from './ModeMenu'
import { WorktreeMenu } from './WorktreeMenu'
import { useT } from '../../i18n'

export interface ComposerProps {
  dropAreaRef: RefObject<HTMLDivElement | null>
  session: SessionState
  models: ModelOption[]
  onLoadModels: () => void
  onSend: () => void
  onInterrupt: () => void
  onRecallQueued: (id: string) => void
  onResumeQueue: () => void
  onChangeMode: (mode: PermissionMode) => void
  onChangeModel: (model: string) => void
  onChangeEffort: (effort: EffortLevel | null) => void
  onNewSession: () => void
}

export function Composer({
  dropAreaRef,
  session,
  models,
  onLoadModels,
  onSend,
  onInterrupt,
  onRecallQueued,
  onResumeQueue,
  onChangeMode,
  onChangeModel,
  onChangeEffort,
  onNewSession
}: ComposerProps): React.JSX.Element {
  const t = useT()
  const [paletteIndex, setPaletteIndex] = useState(0)
  const [importingFiles, setImportingFiles] = useState(false)
  const [attachmentError, setAttachmentError] = useState(false)
  const [draggingFiles, setDraggingFiles] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const attachmentInput = useRef<HTMLInputElement>(null)
  const previousAction = useRef(session.composerAction)
  const { localId, composerAction, composerError } = session
  const { text, attachments } = useStore((s) => s.composerDrafts[localId] ?? EMPTY_DRAFT)
  const updateDraft = useStore((s) => s.updateComposerDraft)

  const setText = (next: string): void => updateDraft(localId, (draft) => ({ ...draft, text: next }))
  const appendAttachments = (added: ComposerAttachment[]): void => {
    if (!added.length) return
    updateDraft(localId, (draft) => ({ ...draft, attachments: [...draft.attachments, ...added] }))
  }

  useEffect(() => {
    if (previousAction.current === 'recall' && !composerAction && !composerError) {
      textareaRef.current?.focus()
    }
    previousAction.current = composerAction
  }, [composerAction, composerError])

  const commands = session.init?.slashCommands ?? []
  const palette = useMemo(() => {
    const match = text.match(/^\/([a-zA-Z0-9:_-]*)$/)
    if (!match) return []
    const query = match[1].toLowerCase()
    return commands.filter((name) => name.toLowerCase().includes(query)).slice(0, 12)
  }, [text, commands])

  useEffect(() => {
    setPaletteIndex(0)
  }, [text])

  // Auto-grow the textarea up to a cap.
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`
  }, [text])

  const attachmentsDisabled = !!composerAction || importingFiles
  const canSend = !attachmentsDisabled && !session.effortUpdating &&
    (text.trim().length > 0 || attachments.length > 0)
  const sendLabel = t(session.queuePaused ? 'queue.sendRevision'
    : session.running || session.queued.length > 0 ? 'queue.add' : 'composer.send')

  const send = (): void => {
    if (!canSend) return
    setAttachmentError(false)
    onSend()
  }

  const pickPalette = (name: string): void => {
    setText(`/${name} `)
    textareaRef.current?.focus()
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (composerAction || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    if (palette.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setPaletteIndex((i) => (i + 1) % palette.length)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setPaletteIndex((i) => (i - 1 + palette.length) % palette.length)
        return
      }
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
        event.preventDefault()
        pickPalette(palette[paletteIndex] ?? palette[0])
        return
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      send()
    }
  }

  const onPaste = async (event: React.ClipboardEvent<HTMLTextAreaElement>): Promise<void> => {
    if (composerAction) return
    const items = [...event.clipboardData.items]
    const imageItem = items.find((item) => item.type.startsWith('image/'))
    if (imageItem) {
      event.preventDefault()
      const file = imageItem.getAsFile()
      if (file) {
        const image = await fileToImage(file)
        if (image) appendAttachments([{ kind: 'image', image }])
        else setAttachmentError(true)
      }
      return
    }
    // Fall back to the OS clipboard: some apps only expose images there.
    if (event.clipboardData.getData('text')) return
    event.preventDefault()
    try {
      const image = await window.claude.readClipboardImage()
      if (image) appendAttachments([{ kind: 'image', image }])
    } catch {
      setAttachmentError(true)
    }
  }

  const addFiles = async (files: File[]): Promise<void> => {
    if (attachmentsDisabled) return
    setImportingFiles(true)
    setAttachmentError(false)
    try {
      const { added, failed } = await collectFileAttachments(files, fileToImage, (file) =>
        window.claude.getPathForFile(file))
      appendAttachments(added)
      setAttachmentError(failed > 0)
    } finally {
      setImportingFiles(false)
    }
  }

  const addFromDisk = (event: React.ChangeEvent<HTMLInputElement>): void => {
    const files = Array.from(event.currentTarget.files ?? [])
    event.currentTarget.value = '' // Allow the same file to be selected again.
    if (files.length) void addFiles(files)
  }

  const onFileDragOver = useEffectEvent((transfer: DataTransfer): void => {
    transfer.dropEffect = attachmentsDisabled ? 'none' : 'copy'
    setDraggingFiles(true)
  })

  const onFileDrop = useEffectEvent((files: File[]): void => {
    if (attachmentsDisabled) return
    if (!files.length) {
      setAttachmentError(true)
      return
    }
    textareaRef.current?.focus()
    void addFiles(files)
  })

  useEffect(() => {
    const area = dropAreaRef.current
    if (!area) return
    // Moving over children also fires dragenter/leave. Keep the hint visible
    // until the pointer leaves the whole conversation.
    let depth = 0
    const enter = (event: DragEvent): void => {
      if (!isFileDrag(event.dataTransfer)) return
      event.preventDefault()
      depth++
    }
    const over = (event: DragEvent): void => {
      const transfer = event.dataTransfer
      if (!transfer || !isFileDrag(transfer)) return
      event.preventDefault()
      onFileDragOver(transfer)
    }
    const leave = (): void => {
      depth = Math.max(0, depth - 1)
      if (!depth) setDraggingFiles(false)
    }
    const drop = (event: DragEvent): void => {
      depth = 0
      setDraggingFiles(false)
      const transfer = event.dataTransfer
      if (!transfer || !isFileDrag(transfer)) return
      event.preventDefault()
      onFileDrop(Array.from(transfer.files))
    }
    area.addEventListener('dragenter', enter)
    area.addEventListener('dragover', over)
    area.addEventListener('dragleave', leave)
    area.addEventListener('drop', drop)
    return () => {
      area.removeEventListener('dragenter', enter)
      area.removeEventListener('dragover', over)
      area.removeEventListener('dragleave', leave)
      area.removeEventListener('drop', drop)
    }
  }, [dropAreaRef])

  return (
    <div className="composer-wrap">
      <ComposerQueue session={session} onRecall={onRecallQueued} onResume={onResumeQueue} />
      <div className="composer">
        {!composerAction && palette.length > 0 && (
          <div className="palette" role="listbox">
            {palette.map((name, index) => (
              <button
                key={name}
                type="button"
                role="option"
                aria-selected={index === paletteIndex}
                className={`palette-item ${index === paletteIndex ? 'is-active' : ''}`}
                onMouseEnter={() => setPaletteIndex(index)}
                onClick={() => pickPalette(name)}
              >
                <span className="palette-name">/{name}</span>
              </button>
            ))}
          </div>
        )}

        {attachments.length > 0 && (
          <div className="composer-images">
            {attachments.map((attachment, index) => (
              <div key={index} className={attachment.kind === 'image' ? 'composer-image' : 'composer-file'}>
                {attachment.kind === 'image' ? (
                  <img
                    src={`data:${attachment.image.mediaType};base64,${attachment.image.data}`}
                    alt={attachment.image.name ?? t('composer.attachImage')}
                  />
                ) : (
                  <span className="composer-file-label" title={attachment.path}>
                    <FileText size={15} />
                    <span>{attachment.name}</span>
                  </span>
                )}
                <button
                  type="button"
                  className={attachment.kind === 'image' ? 'composer-image-remove' : 'composer-file-remove'}
                  disabled={!!composerAction}
                  onClick={() => updateDraft(localId, (draft) => ({
                    ...draft, attachments: draft.attachments.filter((item) => item !== attachment)
                  }))}
                  aria-label={t('composer.removeAttachment')}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
        {attachmentError && <div className="composer-attachment-error" role="status">{t('composer.attachmentError')}</div>}
        {draggingFiles && !attachmentsDisabled && (
          <div className="composer-drop-hint" role="status">
            <Paperclip size={17} aria-hidden="true" />
            {t('composer.dropHint')}
          </div>
        )}

        <textarea
          ref={textareaRef}
          className="composer-input"
          value={text}
          readOnly={!!composerAction}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          placeholder={
            session.exited
              ? t('composer.placeholderExited')
              : session.running
                ? t('composer.placeholderRunning')
                : t('composer.placeholder')
          }
          rows={1}
          spellCheck
        />

        <div className="composer-actions">
          <div className="composer-actions-left">
            <input type="file" ref={attachmentInput} multiple hidden onChange={addFromDisk} />
            <IconButton
              label={t('composer.attach')}
              onClick={() => attachmentInput.current?.click()}
              disabled={attachmentsDisabled}
              className="composer-icon"
            >
              <Paperclip size={15} />
            </IconButton>
            <ModeMenu mode={session.permissionMode} onChangeMode={onChangeMode} />
            <ModelMenu
              currentModel={session.model}
              models={models}
              onLoadModels={onLoadModels}
              onChangeModel={onChangeModel}
            />
            <EffortMenu
              effort={session.effort}
              model={models.find((option) => option.value === (session.model ?? 'default')) ??
                models.find((option) => option.resolvedModel === session.model)}
              disabled={session.running || session.effortUpdating || !!composerAction}
              onChangeEffort={onChangeEffort}
            />
            <WorktreeMenu key={session.cwd} cwd={session.cwd} onNewSession={onNewSession} />
          </div>
          <div className="composer-actions-right">
            {session.running && (
              <button
                type="button"
                className="send-btn send-btn--stop"
                onClick={onInterrupt}
                disabled={composerAction === 'recall'}
                aria-label={t('composer.stop')}
                title={t('composer.stop')}
              >
                <Square size={13} fill="currentColor" />
              </button>
            )}
            <button
              type="button"
              className="send-btn"
              onClick={send}
              disabled={!canSend}
              aria-label={sendLabel}
              title={sendLabel}
            >
              <ArrowUp size={15} />
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

function ComposerQueue({ session, onRecall, onResume }: {
  session: SessionState
  onRecall: (id: string) => void
  onResume: () => void
}): React.JSX.Element | null {
  const t = useT()
  const { queued, queuePaused, composerAction, effortUpdating } = session
  if (!queued.length && !queuePaused) return null

  return (
    <section className="composer-queue" aria-label={t('queue.label')}>
      <div className="composer-queue-head">
        <span className="composer-queue-title" role="status">
          <ListOrdered size={14} aria-hidden="true" />
          {t('queue.count', { count: queued.length })}
          {queuePaused && <span className="composer-queue-paused">{t('queue.paused')}</span>}
        </span>
        {queuePaused && (
          <Button size="sm" variant="ghost" onClick={onResume} disabled={!!composerAction || effortUpdating}>
            {t('queue.resume')}
          </Button>
        )}
      </div>
      {queuePaused && <p className="composer-queue-hint">{t('queue.pausedHint')}</p>}
      {queued.length > 0 && (
        <ol className="composer-queue-list">
          {queued.map(({ id, text, attachmentCount }, index) => (
            <li className="composer-queue-row" key={id}>
              <span className="composer-queue-position" aria-hidden="true">{index + 1}.</span>
              <span className="composer-queue-text" title={text}>{text.trim() || t('queue.attachmentsOnly')}</span>
              {attachmentCount > 0 && (
                <span className="composer-queue-attachments">
                  <Paperclip size={12} aria-hidden="true" />
                  <span aria-label={t('queue.attachments', { count: attachmentCount })}>{attachmentCount}</span>
                </span>
              )}
              <Button size="sm" variant="ghost" onClick={() => onRecall(id)} disabled={!!composerAction}>
                {t('queue.withdraw')}
              </Button>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

const MAX_IMAGE_EDGE = 1568

/** Downscale and re-encode so base64 payloads stay small enough to send. */
async function fileToImage(file: File): Promise<ImageAttachment | null> {
  let bitmap: ImageBitmap | undefined
  try {
    bitmap = await createImageBitmap(file)
    const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height))
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(bitmap, 0, 0, width, height)

    const data = canvas.toDataURL('image/jpeg', 0.85).split(',')[1]
    return data ? { mediaType: 'image/jpeg', data, name: file.name || 'pasted-image.jpg' } : null
  } catch {
    return null
  } finally {
    bitmap?.close()
  }
}
