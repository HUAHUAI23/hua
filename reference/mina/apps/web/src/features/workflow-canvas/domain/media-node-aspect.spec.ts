import { describe, expect, test } from 'bun:test'
import type { TaskDraftConfig } from '@mina/contracts/modules/tasks'

import { mediaNodeAspectFromDimensions, mediaNodeAspectFromTask } from './media-node-aspect'

const imageTask = (params: TaskDraftConfig['params']): TaskDraftConfig => ({
  kind: 'image_generation',
  model: 'model',
  params,
  prompt: 'prompt',
  provider: 'provider',
})

describe('mediaNodeAspectFromDimensions', () => {
  test('uses uploaded media dimensions with the standard media-node width', () => {
    expect(mediaNodeAspectFromDimensions(900, 1600)).toEqual({
      cssRatio: String(900 / 1600),
      height: 693,
      numericRatio: 900 / 1600,
      width: 390,
    })
  })

  test('falls back to the default image-node frame for missing dimensions', () => {
    expect(mediaNodeAspectFromDimensions(undefined, undefined).height).toBe(292)
  })

  test('bounds extreme media while keeping ordinary portrait and landscape proportions', () => {
    expect(mediaNodeAspectFromDimensions(100, 10000).height).toBe(780)
    expect(mediaNodeAspectFromDimensions(10000, 100).height).toBe(120)
    expect(mediaNodeAspectFromDimensions(1920, 1080).numericRatio).toBe(1920 / 1080)
    expect(mediaNodeAspectFromDimensions(0, 100).height).toBe(292)
  })
})

describe('mediaNodeAspectFromTask', () => {
  test('uses aspectRatio before size-like params', () => {
    const aspect = mediaNodeAspectFromTask(imageTask({ aspectRatio: '16:9', size: '1024x1024' }))
    expect(aspect.width).toBe(390)
    expect(aspect.height).toBe(219)
  })

  test('uses provider ratio aliases and concrete size values', () => {
    expect(mediaNodeAspectFromTask(imageTask({ ratio: '9:16' })).height).toBe(693)
    expect(mediaNodeAspectFromTask(imageTask({ size: '2048x1536' })).height).toBe(293)
  })

  test('falls back to the legacy media frame ratio for invalid params', () => {
    const aspect = mediaNodeAspectFromTask(imageTask({ aspectRatio: 'wide' }))
    expect(aspect.height).toBe(292)
    expect(aspect.width).toBe(390)
  })
})
