import { describe, expect, test } from 'bun:test'
import type { StoryAsset } from '@mina/contracts/modules/story-assets'
import { attachedMediaIds, canAttachAssetChoices, searchStoryAssetChoices, storyAssetChoices, type CanvasAssetChoice } from './asset-picker-model'
import { mediaSlotsForNodeType } from '../domain/media-slot-policy'

const now = '2026-09-16T00:00:00.000Z'
const story: StoryAsset = {
  id: 'character', accountId: 'account', scope: { type: 'project', id: 'project' }, assetType: 'character',
  name: '林枫', aliases: ['小林', 'LIN'], refKey: 'char_lin', attributes: {}, createdAt: now, updatedAt: now,
  variants: [{ id: 'variant', accountId: 'account', storyAssetId: 'character', refKey: 'var_red', stateKey: 'red', title: '红衣', isDefault: true, sortOrder: 0, createdAt: now, updatedAt: now }],
  images: [{ id: 'image', storyAssetId: 'character', variantId: 'variant', mediaObjectId: 'image-media', refKey: 'img_red', isPrimary: true, sortOrder: 0, profile: { tags: ['夜景'], description: '侧面' }, createdAt: now, updatedAt: now }],
  voices: [{ id: 'voice', storyAssetId: 'character', mediaObjectId: 'voice-media', refKey: 'voice_lin', isPrimary: true, note: '温柔', createdAt: now, updatedAt: now }],
}
describe('canvas asset choices', () => {
  test('finds story images across identity aliases, state and image profile, including full-width input', () => {
    const choices = storyAssetChoices([story], 'image')
    expect(searchStoryAssetChoices(choices, '小林 红衣 侧面', '')).toHaveLength(1)
    expect(searchStoryAssetChoices(choices, 'ＬＩＮ 夜景', 'character')).toHaveLength(1)
    expect(searchStoryAssetChoices(choices, '小林 白衣', '')).toHaveLength(0)
    expect(searchStoryAssetChoices(choices, '林枫', 'scene')).toHaveLength(0)
    expect(choices[0]?.detail).toBe('红衣 · 侧面')
  })
  test('only offers voices to audio slots, and never story images to video slots', () => {
    expect(storyAssetChoices([story], 'video')).toEqual([])
    const voices = storyAssetChoices([story], 'audio')
    expect(voices.map((choice) => choice.mediaObjectId)).toEqual(['voice-media'])
    expect(searchStoryAssetChoices(voices, '小林 温柔', '')).toHaveLength(1)
  })
  test('rejects duplicates across library/story sources, incompatible kinds and capacity changes', () => {
    const choice = storyAssetChoices([story], 'image')[0]!
    const other: CanvasAssetChoice = { ...choice, id: 'library:copy', libraryAssetId: 'copy' }
    const attached = [{ id: 'slot-item', slot: 'inputImages' as const, required: true, order: 0, source: { type: 'media_object' as const, mediaObjectId: choice.mediaObjectId } }]
    expect(canAttachAssetChoices([choice], [], 'image', 1)).toBe(true)
    expect(canAttachAssetChoices([choice, other], [], 'image', 5)).toBe(false)
    expect(canAttachAssetChoices([choice], attached, 'image', 5)).toBe(false)
    expect(canAttachAssetChoices([choice], [], 'video', 1)).toBe(false)
    expect(canAttachAssetChoices([choice], [], 'image', 0)).toBe(false)
    expect(attachedMediaIds(attached).has(choice.mediaObjectId)).toBe(true)
  })
  test('first and last frame remain single-image inputs even when a model enables them with a boolean', () => {
    const slots = mediaSlotsForNodeType('video_generation', { firstFrame: true, lastFrame: true, referenceImages: { max: 3 } })
    expect(slots.map(({ slot, maxItems }) => [slot, maxItems])).toEqual([
      ['firstFrame', 1], ['lastFrame', 1], ['referenceImages', 3],
    ])
  })
})
