import { describe, expect, test } from 'bun:test'
import { assetReferencePopulation, assetReferenceRequirements, imageMatchesAssetReference } from '../src/modules/story-assets/asset-production'
import type { StoryAsset, StoryAssetVariant } from '../src/modules/story-assets'

const time = '2026-10-13T00:00:00.000Z'
const state = (productionContext: StoryAssetVariant['productionContext']): StoryAssetVariant => ({ id: 'class', accountId: 'account', storyAssetId: 'room',
  refKey: 'var_room-class', stateKey: 'class', title: '上课', isDefault: true, sortOrder: 0, createdAt: time, updatedAt: time, ...(productionContext ? { productionContext } : {}) })
const room = (variant: StoryAssetVariant): StoryAsset => ({ id: 'room', accountId: 'account', refKey: 'scene_room', name: '教室', assetType: 'scene',
  aliases: [], attributes: {}, images: [], voices: [], variants: [variant], scope: { type: 'project', id: 'project' }, createdAt: time, updatedAt: time })
const presence = { mode: 'subjects' as const, description: '学生在座，男主坐第三排', subjects: [{ assetRef: 'char_hero', stateKey: 'uniform' }] }

describe('asset images preserve population facts without requiring named characters', () => {
  test('story presence on a state without a stored reference keeps a spatial image valid', () => {
    const variant = state({ population: presence })
    const asset = room(variant)
    const [anchor] = assetReferenceRequirements(asset, variant)
    expect(assetReferencePopulation(asset, variant, anchor)).toEqual({ mode: 'unknown', description: presence.description })
    expect(imageMatchesAssetReference(asset, variant, anchor!, { variantId: 'class', profile: { renderKey: 'space_anchor', population: { mode: 'unknown' }, tags: [] } })).toBe(true)
    expect(variant.productionContext?.population).toEqual(presence)
  })

  test('a stored composition also keeps named characters out of the asset image requirements', () => {
    const composition = { renderKey: 'space_anchor', kind: 'composition' as const, title: '上课构图', description: '男主穿校服坐第三排', population: presence }
    const variant = state({ population: { mode: 'empty' }, references: [composition] })
    const asset = room(variant)
    const [anchor] = assetReferenceRequirements(asset, variant)
    expect(assetReferencePopulation(asset, variant, anchor)).toEqual({ mode: 'unknown', description: presence.description })
    expect(imageMatchesAssetReference(asset, variant, anchor!, { variantId: 'class', profile: { renderKey: 'space_anchor', population: { mode: 'unknown' }, tags: [] } })).toBe(true)
    expect(anchor?.population).toEqual(presence)
  })

  test.each(['empty', 'crowd'] as const)('%s population still constrains the asset image', (mode) => {
    const variant = state({ population: { mode } })
    const asset = room(variant)
    const [anchor] = assetReferenceRequirements(asset, variant)
    expect(assetReferencePopulation(asset, variant, anchor)).toEqual({ mode })
    expect(imageMatchesAssetReference(asset, variant, anchor!, { variantId: 'class', profile: { renderKey: 'space_anchor', population: { mode }, tags: [] } })).toBe(true)
    expect(imageMatchesAssetReference(asset, variant, anchor!, { variantId: 'class', profile: { renderKey: 'space_anchor', population: { mode: 'unknown' }, tags: [] } })).toBe(false)
  })
})
