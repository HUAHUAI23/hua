import { expect, test } from 'bun:test'

import { useFullscreenMediaViewerStore } from './fullscreen-media-viewer-store'

const imageResource = {
  id: 'task:image:0',
  index: 0,
  kind: 'image' as const,
  mediaObjectId: 'media_image',
  role: 'generated_image' as const,
  url: 'mina://media/media_image',
}

test('fullscreen media viewer store opens and closes one active item', () => {
  const store = useFullscreenMediaViewerStore.getState()
  store.close()

  store.open({
    nodeId: 'node_image',
    resource: imageResource,
    title: 'Image node',
  })

  expect(useFullscreenMediaViewerStore.getState().item).toEqual({
    nodeId: 'node_image',
    resource: imageResource,
    title: 'Image node',
  })

  useFullscreenMediaViewerStore.getState().close()

  expect(useFullscreenMediaViewerStore.getState().item).toBeUndefined()
})
