import { describe, expect, test } from 'bun:test'

import {
  stableTaskCostEstimateSignature,
  taskCostEstimateInput,
  taskEstimateMediaCountsFromSlots,
} from './use-task-cost-estimate'

describe('task cost estimate helpers', () => {
  test('summarizes node media slots into estimate counts', () => {
    expect(taskEstimateMediaCountsFromSlots({
      firstFrame: [
        { id: 'first', order: 0, required: true, slot: 'firstFrame', source: { type: 'media_object', mediaObjectId: 'first_media' } },
        { id: 'extra_first', order: 1, required: true, slot: 'firstFrame', source: { type: 'media_object', mediaObjectId: 'extra_first_media' } },
      ],
      inputImages: [
        { id: 'input_1', order: 0, required: true, slot: 'inputImages', source: { type: 'media_object', mediaObjectId: 'input_media_1' } },
        { id: 'input_2', order: 1, required: true, slot: 'inputImages', source: { type: 'media_object', mediaObjectId: 'input_media_2' } },
      ],
      referenceAudios: [
        { id: 'audio', order: 0, required: true, slot: 'referenceAudios', source: { type: 'media_object', mediaObjectId: 'audio_media' } },
      ],
      referenceImages: [
        { id: 'reference', order: 0, required: true, slot: 'referenceImages', source: { type: 'media_object', mediaObjectId: 'reference_media' } },
      ],
    })).toEqual({
      inputImages: 2,
      firstFrame: 1,
      lastFrame: 0,
      referenceAudios: 1,
      referenceImages: 1,
      referenceVideos: 0,
    })
  })

  test('omits prompt text from the stable cost estimate signature', () => {
    const baseValue = {
      kind: 'video_generation' as const,
      model: 'dev-video',
      params: { durationSeconds: 5, outputLastFrame: false, resolution: '720p' },
      prompt: 'first prompt',
      provider: 'dev',
    }
    const first = taskCostEstimateInput(baseValue, {})
    const second = taskCostEstimateInput({ ...baseValue, prompt: 'second prompt' }, {})

    expect(stableTaskCostEstimateSignature(first)).toBe(stableTaskCostEstimateSignature(second))
  })

  test('uses a placeholder prompt so empty prompts can still show model cost', () => {
    expect(taskCostEstimateInput({
      kind: 'image_generation',
      model: 'dev-image',
      params: { count: 1, size: '1024x1024' },
      prompt: ' ',
      provider: 'dev',
    }, {})?.draft.prompt).toBe('estimate')
  })
})
