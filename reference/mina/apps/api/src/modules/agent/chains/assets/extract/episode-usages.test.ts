import { describe, expect, test } from 'bun:test'

import { episodeUsagesFromExtraction, type EpisodeUsageAsset } from './episode-usages'

const rongDai: EpisodeUsageAsset = {
  id: 'asset_rong-dai',
  variants: [
    { id: 'var_base', isDefault: true, stateKey: 'base' },
    { id: 'var_hospital', isDefault: false, stateKey: 'hospital-gown' },
  ],
}

describe('episodeUsagesFromExtraction', () => {
  test('records the specific state a run names rather than a default listed alongside it', () => {
    expect(episodeUsagesFromExtraction({ asset: rongDai, existing: [], usages: [], stateKeys: ['hospital-gown', 'base'] }))
      .toEqual([{ variantId: 'var_hospital' }])
  })

  test('a default reuse never joins an episode that already uses a specific state', () => {
    expect(episodeUsagesFromExtraction({ asset: rongDai, existing: [{ variantId: 'var_hospital' }], usages: [], stateKeys: ['base'] }))
      .toEqual([])
  })

  test('a default reuse is recorded for an episode with no usage yet', () => {
    expect(episodeUsagesFromExtraction({ asset: rongDai, existing: [], usages: [], stateKeys: ['base'] }))
      .toEqual([{ variantId: 'var_base' }])
  })

  test('declared usages keep their scenes, and both states of a two-period episode are recorded', () => {
    expect(episodeUsagesFromExtraction({ asset: rongDai, existing: [], stateKeys: ['base', 'hospital-gown'], usages: [
      { stateKey: 'base', segmentKey: '1-1', evidence: { excerpt: '宫中' } },
      { stateKey: 'hospital-gown', segmentKey: '1-2' },
    ] })).toEqual([
      { variantId: 'var_base', segmentKey: '1-1', evidence: { excerpt: '宫中' } },
      { variantId: 'var_hospital', segmentKey: '1-2' },
    ])
  })

  test('unknown state keys are ignored', () => {
    expect(episodeUsagesFromExtraction({ asset: rongDai, existing: [], usages: [{ stateKey: 'missing' }], stateKeys: ['missing'] })).toEqual([])
  })
})
