import type { ComposerAttachment, ImageAttachment } from '@shared/types'

export function isFileDrag(transfer: Pick<DataTransfer, 'types'> | null): boolean {
  // Chromium only exposes the file list during the drop itself.
  return transfer?.types.includes('Files') ?? false
}

export async function collectFileAttachments(
  files: readonly File[],
  readImage: (file: File) => Promise<ImageAttachment | null>,
  pathForFile: (file: File) => string
): Promise<{ added: ComposerAttachment[]; failed: number }> {
  const added: ComposerAttachment[] = []
  let failed = 0
  for (const file of files) {
    if (file.type.startsWith('image/')) {
      const image = await readImage(file)
      if (image) {
        added.push({ kind: 'image', image })
        continue
      }
    }
    // Keep other files (including images Chromium can't decode) as paths.
    try {
      const path = pathForFile(file)
      if (path) {
        added.push({ kind: 'file', path, name: file.name })
        continue
      }
    } catch {
      // A single inaccessible item must not drop the rest of the batch.
    }
    failed++
  }
  return { added, failed }
}
