import type { ComposerAttachment } from '@shared/types'

/** Keep images inline; reference other files for the session's normal file tools. */
export function buildUserContent(text: string, attachments: ComposerAttachment[]): unknown[] {
  const content: unknown[] = []
  const paths: string[] = []
  for (const attachment of attachments) {
    if (attachment.kind === 'image') {
      content.push({
        type: 'image',
        source: { type: 'base64', media_type: attachment.image.mediaType, data: attachment.image.data }
      })
    } else {
      paths.push(attachment.path)
    }
  }
  const references = paths.length > 0
    ? `Attached local files (absolute paths; use the file tools to read them):\n${JSON.stringify(paths, null, 2)}`
    : ''
  const message = [text, references].filter(Boolean).join('\n\n')
  if (message) content.push({ type: 'text', text: message })
  return content
}
