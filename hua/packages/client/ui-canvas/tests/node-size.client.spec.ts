import { expect, it } from 'vitest'
import { newMediaObjectId } from '@hua/ids'
import { nodeSize } from '../src/client/node-size.ts'

it('uses aspect, ratio and pixel dimensions in order for generated media', () => {
  const size = (params: Record<string, string>) => nodeSize({
    nodeType: 'image_generation', title: 'image', prompt: '', params, mediaSlots: {}, mediaView: { versions: [] },
  })
  expect(size({ aspectRatio: '16:9', size: '1024x1024' })).toEqual({ w: 390, h: 219 })
  expect(size({ ratio: '9:16' }).h).toBe(693)
  expect(size({ size: '2048x1536' }).h).toBe(293)
  expect(size({ aspectRatio: 'wide', ratio: '1:0' }).h).toBe(292)
})

it('limits extreme upload dimensions and falls back when dimensions are absent', () => {
  const size = (width: number, height: number) => nodeSize({
    nodeType: 'local_upload',
    media: { kind: 'image', mimeType: 'image/png', mediaObjectId: newMediaObjectId(), width, height },
  })
  expect(nodeSize({ nodeType: 'local_upload' })).toEqual({ w: 390, h: 292 })
  expect(size(900, 1600).h).toBe(693)
  expect(size(100, 10000).h).toBe(780)
  expect(size(10000, 100).h).toBe(120)
})
