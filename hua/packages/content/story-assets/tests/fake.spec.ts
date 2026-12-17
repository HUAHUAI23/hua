import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { newCanvasId, newMediaObjectId, newProjectId, type ProjectId } from '@hua/ids'
import { createFakeStoryAssets } from '@hua/story-assets'
import { describe, expect, it, onTestFinished } from 'vitest'
import { storyAssetsContract } from './contract.ts'

describe('ctx.storyAssets with the in-memory provider', () => {
  storyAssetsContract(() => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    ctx.provide('storyAssets', createFakeStoryAssets())
    return {
      assets: ctx.storyAssets,
      canvas: { kind: 'canvas', id: newCanvasId() },
      project: { kind: 'project', id: newProjectId() },
      images: [newMediaObjectId(), newMediaObjectId(), newMediaObjectId()],
      voice: newMediaObjectId(),
    }
  })
})

it('isolates fake instances and different scope kinds sharing a UUID', () => {
  const assets = createFakeStoryAssets()
  const canvas = { kind: 'canvas', id: newCanvasId() } as const
  const project = { kind: 'project', id: brandString<ProjectId>(canvas.id) } as const
  const asset = assets.upsert(canvas, { type: 'scene', name: '河岸' }, { author: 'person' })
  expect(assets.resolveRef(project, asset.refKey)).toBeUndefined()
  expect(createFakeStoryAssets().list(canvas)).toEqual([])
})
