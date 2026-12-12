import { describe, expect, test } from 'bun:test'
import type { StoryAssetSummary } from '@mina/contracts/modules/story-assets'

import { episodeScopedAssets, type ChainContext } from './chain-context'

const asset = (id: string, refKey: string, variants: string[]): StoryAssetSummary => ({
  id, refKey, name: refKey, aliases: [], assetType: refKey.startsWith('char') ? 'character' : 'scene', imageRefKeys: [],
  variantRefKeys: variants, variantStateKeys: variants.map(() => 'base'), variantSummaries: [], voiceRefKeys: [],
}) as StoryAssetSummary

describe('the assets an episode chain works with', () => {
  test('the episode\'s recorded assets, plus whatever the text names, recorded or not', () => {
    const context = {
      storyAssets: [asset('a_scene', 'scene_1', ['var_scene-1-base']), asset('a_host', 'char_voice-cursor', ['var_char-voice-cursor-base', 'var_char-voice-cursor-window-outfit']),
        asset('a_mate', 'char_1', ['var_char-1-base']), asset('a_other', 'char_2', ['var_char-2-base'])],
      episodeAssetIds: ['a_scene'],
    } as unknown as ChainContext
    expect(episodeScopedAssets(context).map(entry => entry.id)).toEqual(['a_scene'])
    const storyboard = '窗边室内 @var_scene-1-base，主讲人 @var_char-voice-cursor-window-outfit 坐在桌后；同事 @char_1 在旁。'
    expect(episodeScopedAssets(context, storyboard).map(entry => entry.id)).toEqual(['a_scene', 'a_host', 'a_mate'])
  })
})
