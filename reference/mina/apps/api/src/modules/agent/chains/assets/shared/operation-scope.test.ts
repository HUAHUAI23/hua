import { describe, expect, test } from 'bun:test'
import type { StoryAssetSummary } from '@mina/contracts/modules/story-assets'

import type { AssetIntent } from '../../../core/context/asset-intent'
import { scopeAssetOperations } from './operation-scope'

const asset = (refKey: string, name: string, variantRefKeys: string[]) =>
  ({ refKey, name, aliases: [], variantRefKeys, imageRefKeys: [] }) as unknown as StoryAssetSummary
const assets = [asset('char_1', '女主', ['var_char-1-base', 'var_char-1-rain']), asset('char_2', '矿工群', ['var_char-2-base']), asset('char_4', '煤灰脸矿工', ['var_char-4-base'])]
test('an exact correction cannot alter a sibling, the shared description or the membership of the asset list', () => {
  const assets = [asset('char', '主角', ['var_left', 'var_right'])]
  const operations = [{ op: 'update_description' as const, assetRef: 'char', description: 'unexpected' },
    { op: 'update_variant' as const, variantRef: 'var_left', description: 'selected' },
    { op: 'update_variant' as const, variantRef: 'var_right', description: 'unexpected' },
    { op: 'delete_variant' as const, variantRef: 'var_left', reason: 'outside the change' }]
  const split = scopeAssetOperations(operations, intent('selected', ['var_left']), assets, ['var_left'])
  expect(split.allowed).toEqual([operations[1]!])
  expect(split.rejected).toHaveLength(3)
})

const intent = (scope: AssetIntent['scope'], targetRefs: string[]): AssetIntent => ({ operation: 'revise', scope, targetRefs, source: 'none', planImages: false,
  certainty: 'clear', question: '', requirements: [] })

describe('asset operation scope', () => {
  test('a deletion takes away only the assets and states the request named, in any scope', () => {
    const operations = [
      { op: 'delete_asset' as const, assetRef: 'char_2', reason: 'named' },
      { op: 'delete_asset' as const, assetRef: 'char_4', reason: 'not named' },
      { op: 'delete_variant' as const, variantRef: 'var_char-1-rain', reason: 'its asset is named' },
    ]
    for (const scope of ['selected', 'episode'] as const) {
      const scoped = scopeAssetOperations(operations, intent(scope, ['char_2', 'char_1']), assets)
      expect(scoped.allowed.map(op => op.op === 'delete_asset' ? op.assetRef : op.op === 'delete_variant' ? op.variantRef : '')).toEqual(['char_2', 'var_char-1-rain'])
      expect(scoped.rejected).toEqual([operations[1]!])
    }
    expect(scopeAssetOperations(operations, undefined, assets).allowed).toEqual([])
  })
})
