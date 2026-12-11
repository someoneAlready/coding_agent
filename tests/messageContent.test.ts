import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ComposerAttachment } from '../src/shared/types'
import { buildUserContent } from '../src/renderer/src/lib/messageContent'
import { newSessionState, useStore } from '../src/renderer/src/store'

const image: ComposerAttachment = {
  kind: 'image',
  image: { mediaType: 'image/jpeg', data: 'ZmFrZQ==', name: 'photo.jpg' }
}
const file: ComposerAttachment = { kind: 'file', path: '/fixtures/文件 "A".pdf', name: '文件 "A".pdf' }
const imageBlock = { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'ZmFrZQ==' } }

test('a mixed turn sends inline images and lossless local file references', () => {
  assert.deepEqual(buildUserContent('Compare these.', [file, image]), [
    imageBlock,
    {
      type: 'text',
      text: `Compare these.\n\nAttached local files (absolute paths; use the file tools to read them):\n${JSON.stringify([file.path], null, 2)}`
    }
  ])
})

test('attachments can be sent without a text prompt', () => {
  assert.deepEqual(buildUserContent('', [image]), [imageBlock])
  assert.equal(buildUserContent('', [file]).length, 1)
  assert.deepEqual(buildUserContent('', []), [])
})

test('draft text and attachments stay in their original session and are cleaned up on close', () => {
  const store = useStore.getState()
  store.addSession(newSessionState('first', '/fixtures', 'default'))
  store.addSession(newSessionState('second', '/fixtures', 'default'))
  store.updateComposerDraft('first', () => ({ text: 'first draft', attachments: [file] }))
  store.updateComposerDraft('first', (draft) => ({ ...draft, attachments: [...draft.attachments, image] }))
  store.updateComposerDraft('second', () => ({ text: 'second draft', attachments: [image] }))
  assert.deepEqual(useStore.getState().composerDrafts, {
    first: { text: 'first draft', attachments: [file, image] },
    second: { text: 'second draft', attachments: [image] }
  })
  store.removeSession('first')
  store.updateComposerDraft('first', () => ({ text: 'stale', attachments: [file] }))
  assert.deepEqual(useStore.getState().composerDrafts, { second: { text: 'second draft', attachments: [image] } })
})
