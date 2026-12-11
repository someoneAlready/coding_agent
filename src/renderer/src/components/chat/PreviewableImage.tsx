import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { useT } from '../../i18n'
import { IconButton } from '../common/Button'

export function PreviewableImage({ src, alt, className, title, width, height }: {
  src: string
  alt?: string
  className?: string
  title?: string
  width?: React.ImgHTMLAttributes<HTMLImageElement>['width']
  height?: React.ImgHTMLAttributes<HTMLImageElement>['height']
}): React.JSX.Element {
  const t = useT()
  const [open, setOpen] = useState(false)
  const description = alt || t('chat.image')

  return (
    <>
      <img
        src={src}
        alt={description}
        title={title ? `${title} · ${t('chat.previewImageHint')}` : t('chat.previewImageHint')}
        width={width}
        height={height}
        className={`chat-previewable-image${className ? ` ${className}` : ''}`}
        role="button"
        tabIndex={0}
        aria-label={t('chat.previewImageAction', { name: description })}
        aria-haspopup="dialog"
        // In Markdown a thumbnail can itself be the contents of a link.
        onClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
        }}
        onDoubleClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
          event.currentTarget.focus({ preventScroll: true })
          setOpen(true)
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          event.stopPropagation()
          setOpen(true)
        }}
      />
      {open && createPortal(
        <ImagePreview src={src} alt={description} onClose={() => setOpen(false)} />,
        document.body
      )}
    </>
  )
}

function ImagePreview({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }): React.JSX.Element {
  const t = useT()
  const dialog = useRef<HTMLDialogElement>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    dialog.current?.showModal()
  }, [])

  return (
    <dialog
      ref={dialog}
      className="image-preview"
      aria-label={t('chat.imagePreview')}
      onClose={onClose}
      onClick={(event) => {
        // React events from the portal still bubble to the originating message.
        event.stopPropagation()
        if (event.target === event.currentTarget) dialog.current?.close()
      }}
    >
      <div className="image-preview-bar" onClick={(event) => {
        if (event.target === event.currentTarget) dialog.current?.close()
      }}>
        <IconButton label={t('common.close')} onClick={() => dialog.current?.close()}>
          <X size={20} />
        </IconButton>
      </div>
      <div className="image-preview-stage" onClick={(event) => {
        if (event.target === event.currentTarget) dialog.current?.close()
      }}>
        {failed
          ? <p role="status">{t('chat.imagePreviewFailed')}</p>
          : <img src={src} alt={alt} draggable={false} onError={() => setFailed(true)} />}
      </div>
    </dialog>
  )
}
