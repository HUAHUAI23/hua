import { expect, test } from 'bun:test'

import { activateVideoPosterPlayback, videoPosterPreviewClassNames } from './VideoPosterPreview'

test('video poster preview isolates playback interaction to the play button', () => {
  expect(videoPosterPreviewClassNames.poster).toContain('mina-wc-video-poster')
  expect(videoPosterPreviewClassNames.poster).not.toContain('nodrag')
  expect(videoPosterPreviewClassNames.poster).not.toContain('nopan')
  expect(videoPosterPreviewClassNames.poster).not.toContain('nowheel')

  expect(videoPosterPreviewClassNames.playButton).toContain('mina-wc-video-play-button')
  expect(videoPosterPreviewClassNames.playButton).toContain('nodrag')
  expect(videoPosterPreviewClassNames.playButton).toContain('nopan')
  expect(videoPosterPreviewClassNames.playButton).toContain('nowheel')
  expect(videoPosterPreviewClassNames.playButton).toContain('pointer-events-auto')
})

test('video poster playback action stops canvas propagation before playing', () => {
  let propagationStopped = false
  const playedNodeIds: string[] = []

  activateVideoPosterPlayback(
    { stopPropagation: () => { propagationStopped = true } },
    'node_video',
    (nodeId) => playedNodeIds.push(nodeId),
  )

  expect(propagationStopped).toBe(true)
  expect(playedNodeIds).toEqual(['node_video'])
})

test('video poster playback action does not play without a node id', () => {
  const playedNodeIds: string[] = []
  let stopPropagationCount = 0

  activateVideoPosterPlayback(
    { stopPropagation: () => { stopPropagationCount += 1 } },
    undefined,
    (nodeId) => playedNodeIds.push(nodeId),
  )

  expect(stopPropagationCount).toBe(1)
  expect(playedNodeIds).toEqual([])

  activateVideoPosterPlayback(
    { stopPropagation: () => { stopPropagationCount += 1 } },
    null,
    (nodeId) => playedNodeIds.push(nodeId),
  )

  expect(stopPropagationCount).toBe(2)
  expect(playedNodeIds).toEqual([])
})
