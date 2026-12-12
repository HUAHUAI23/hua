import { expect, test } from 'bun:test'

import { galleryExportItem, gallerySelectionKey } from './media-gallery-model'

test('gallery selections retain task resource identity across history pages', () => {
  const item = { nodeId: 'node-a', taskId: 'task-1', resourceId: 'output-1' }
  expect(gallerySelectionKey(item)).toBe('task:task-1:output-1')
})

test('gallery export items point to the original media object for local uploads', () => {
  expect(galleryExportItem('node-local', {
    resource: {
      id: 'local:media-1', kind: 'image', role: 'generated_image', index: 0,
      url: 'mina://media/media-1', mediaObjectId: 'media-1',
    },
    isCurrent: true,
  })).toEqual({ nodeId: 'node-local', mediaObjectId: 'media-1' })
})

test('gallery export skips previews without an original media object', () => {
  expect(galleryExportItem('node-a', {
    taskId: 'task-1',
    resource: { id: 'output-1', kind: 'video', role: 'generated_video', index: 0, url: 'https://example.test/video.mp4' },
    isCurrent: true,
  })).toBeUndefined()
})
