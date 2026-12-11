import { Undo2 } from 'lucide-react'
import type { ChatItem } from '@shared/types'
import { useT } from '../../i18n'
import { IconButton } from '../common/Button'
import { PreviewableImage } from './PreviewableImage'

export function UserMessage({ item, onRecall, recallDisabled }: {
  item: Extract<ChatItem, { kind: 'user' }>
  onRecall?: () => void
  recallDisabled: boolean
}): React.JSX.Element {
  const t = useT()
  return (
    <div className="message message--user">
      {onRecall && (
        <IconButton
          className="user-recall"
          label={t('recall.confirm')}
          onClick={onRecall}
          disabled={recallDisabled}
        >
          <Undo2 size={14} />
        </IconButton>
      )}
      <div className="user-bubble">
        {item.images.length > 0 && (
          <div className="user-images">
            {item.images.map((image, i) => (
              <PreviewableImage
                key={i}
                src={`data:${image.mediaType};base64,${image.data}`}
                alt={image.name ?? t('composer.attachImage')}
                className="user-image"
              />
            ))}
          </div>
        )}
        {item.text && <div className="user-text">{item.text}</div>}
      </div>
    </div>
  )
}

export function NoticeMessage({
  item
}: {
  item: Extract<ChatItem, { kind: 'notice' }>
}): React.JSX.Element {
  return <div className={`notice notice--${item.level}`}>{item.text}</div>
}
