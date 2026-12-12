import { describe, expect, test } from 'bun:test'
import type { StoryAssetSummary } from '@mina/contracts/modules/story-assets'

import { episodeScopedAssets, type ChainContext } from './chain-context'

const assets: StoryAssetSummary[] = [
  {
    aliases: [],
    assetType: 'character',
    id: 'asset_hero',
    imageRefKeys: [],
    name: 'Hero',
    refKey: 'char_hero',
    variantRefKeys: ['var_hero-base'],
    variantStateKeys: ['base'],
    variantSummaries: [{ hasImage: false, id: 'variant_hero-base', isDefault: true, refKey: 'var_hero-base', stateKey: 'base', title: 'Base' }],
    voiceRefKeys: [],
  },
  {
    aliases: [],
    assetType: 'scene',
    id: 'asset_street',
    imageRefKeys: [],
    name: 'Street',
    refKey: 'scene_street',
    variantRefKeys: ['var_street-base'],
    variantStateKeys: ['base'],
    variantSummaries: [{ hasImage: false, id: 'variant_street-base', isDefault: true, refKey: 'var_street-base', stateKey: 'base', title: 'Base' }],
    voiceRefKeys: [],
  },
]

const context = (episodeAssetIds: string[]): ChainContext => ({
  documents: {},
  episodeAssetIds,
  episodeUsagesByAssetId: new Map(),
  hydrateAssets: async () => [],
  storyAssets: assets,
  uploads: [],
})

describe('episodeScopedAssets', () => {
  test('falls back to the full scope outside an episode host', () => {
    expect(episodeScopedAssets(context([]))).toEqual(assets)
  })

  test('narrows an episode host to its recorded cast', () => {
    expect(episodeScopedAssets(context(['asset_hero']))).toEqual([assets[0]!])
  })

  test('falls back safely when stale membership ids match no scoped asset', () => {
    expect(episodeScopedAssets(context(['asset_missing']))).toEqual(assets)
  })
})
