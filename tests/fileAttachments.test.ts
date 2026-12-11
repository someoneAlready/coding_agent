import assert from 'node:assert/strict'
import { test } from 'node:test'
import { collectFileAttachments, isFileDrag } from '../src/renderer/src/lib/fileAttachments'

const file = (name: string, type = ''): File => new File([], name, { type })

test('only file drags activate the conversation drop target', () => {
  assert.equal(isFileDrag({ types: ['text/uri-list', 'Files'] }), true)
  assert.equal(isFileDrag({ types: ['text/plain', 'text/html'] }), false)
  assert.equal(isFileDrag({ types: ['text/uri-list'] }), false)
  assert.equal(isFileDrag(null), false)
})

test('mixed attachments keep paths and encode images even without a disk path', async () => {
  const text = file('notes.txt', 'text/plain')
  const photo = file('photo.png', 'image/png')
  const heic = file('photo.heic', 'image/heic')
  const image = { mediaType: 'image/jpeg' as const, data: 'ZmFrZQ==', name: 'photo.png' }
  const seen: string[] = []
  const result = await collectFileAttachments([text, photo, heic], async (entry) => {
    seen.push(entry.name)
    return entry === photo ? image : null
  }, (entry) => {
    assert.notEqual(entry, photo)
    return `/fixtures/${entry.name}`
  })
  assert.deepEqual(seen, ['photo.png', 'photo.heic'])
  assert.deepEqual(result, {
    added: [
      { kind: 'file', path: '/fixtures/notes.txt', name: 'notes.txt' },
      { kind: 'image', image },
      { kind: 'file', path: '/fixtures/photo.heic', name: 'photo.heic' }
    ],
    failed: 0
  })
})

test('inaccessible attachments do not discard the rest of the batch', async () => {
  const files = [file('pathless.pdf'), file('unreadable.pdf'), file('valid.pdf')]
  const result = await collectFileAttachments(files, async () => null, (entry) => {
    if (entry === files[0]) return ''
    if (entry === files[1]) throw new Error('File unavailable')
    return '/fixtures/valid.pdf'
  })
  assert.deepEqual(result, {
    added: [{ kind: 'file', path: '/fixtures/valid.pdf', name: 'valid.pdf' }],
    failed: 2
  })
})
