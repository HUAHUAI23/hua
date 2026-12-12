import { describe, expect, test } from 'bun:test'

import type { StoryAsset } from '@mina/contracts/modules/story-assets'

import { buildAssetCatalog, buildAssetManifest } from './asset-manifest'

const now = '2026-01-01T00:00:00.000Z'
const identity = '天剑道宗二长老，在收徒仪式上宣布登天梯。原文未明确性别、年龄与具体面容。'
const state = '年长男性外貌，自然肤色，中等体型，黑灰色长发束髻。穿低饱和灰蓝色交领长袍。'

const elder = (caption: string, stateDescription = state): StoryAsset => ({
  accountId: 'account_1', aliases: [], assetType: 'character', attributes: {}, createdAt: now,
  description: identity, id: 'asset_elder', name: '二长老', refKey: 'char_3',
  scope: { id: 'project_1', type: 'project' }, updatedAt: now, voices: [],
  images: [{ createdAt: now, id: 'image_1', isPrimary: true, mediaObjectId: 'media_1', refKey: 'img_1', sortOrder: 0,
    storyAssetId: 'asset_elder', updatedAt: now, variantId: 'variant_1', profile: { description: caption } }],
  variants: [{ accountId: 'account_1', createdAt: now, description: stateDescription, id: 'variant_1', isDefault: true,
    refKey: 'var_char-3-base', sortOrder: 0, stateKey: 'base', storyAssetId: 'asset_elder', title: '长老袍服', updatedAt: now }],
} as unknown as StoryAsset)

describe('image captions in the asset manifest', () => {
  test('words the asset and state lines already carry are not repeated under the image', () => {
    const text = buildAssetManifest([elder(`${identity} ${state} 三视图与脸部特写`)], 'zh-Hans').text
    expect(text.split(identity).length - 1).toBe(1)
    expect(text.split(state).length - 1).toBe(1)
    expect(text).toContain('img_1 (状态主图): 三视图与脸部特写')
  })

  test('a caption that only restates them leaves the image line without one', () => {
    const text = buildAssetManifest([elder(`${identity} ${state}`)], 'zh-Hans').text
    expect(text).toMatch(/- img_1 \(状态主图\)\n|- img_1 \(状态主图\)$/)
  })

  test('a description the catalog shortens stays whole in the caption that holds it', () => {
    const long = `${state}${'衣料有自然褶皱与真实织物纹理，'.repeat(12)}`
    const text = buildAssetCatalog([elder(`${long} 背面`, long)], 'zh-Hans')
    expect(text).toContain(`img_1 (状态主图): ${long.slice(0, 20)}`)
  })
})
