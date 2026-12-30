import { expect, test } from 'bun:test'
import { assetStateDefaultImage, assetStateSuggestedReferences } from '@mina/contracts/modules/story-assets'
import { asset } from '../../../test-harnesses/episode-production/fixtures'
import { episodeAssetReadiness, episodeAssetReferenceGaps } from './episode-asset-readiness'

test('only images of the states the episode records count as ready; no records means the default state', () => {
  expect(episodeAssetReadiness([asset]).withImageCount).toBe(1)
  const missingState = { ...asset, usages: [{ variantId: 'missing-state' }] }
  expect(episodeAssetReadiness([missingState]).withImageCount).toBe(0)
  const otherState = { ...asset, usages: [{ variantId: 'other' }], asset: {
    ...asset.asset, variants: [...asset.asset.variants, { ...asset.asset.variants[0]!, id: 'other', isDefault: false }],
  } }
  expect(episodeAssetReadiness([otherState]).withImageCount).toBe(0)
})

test('empty assets cannot become ready from an old reference', () => {
  expect(episodeAssetReadiness([]).issues).toEqual([])
  expect(episodeAssetReadiness([]).assetCount).toBe(0)
  expect(episodeAssetReadiness([{ ...asset, asset: { ...asset.asset, images: [] } }]).withImageCount).toBe(0)
})

test('review revisions survive list reordering and change when references or selected states change', () => {
  const second = { ...asset, asset: { ...asset.asset, id: 'second' } }
  expect(episodeAssetReadiness([asset, second]).revision).toBe(episodeAssetReadiness([second, asset]).revision)
  const before = episodeAssetReadiness([asset]).revision
  const edited = structuredClone(asset)
  edited.asset.images[0]!.mediaObjectId = 'replacement'
  expect(episodeAssetReadiness([edited]).revision).not.toBe(before)
  expect(episodeAssetReadiness([{ ...asset, usages: [{ variantId: 'different' }] }]).revision).not.toBe(before)
  expect(episodeAssetReadiness([asset, second]).revision).not.toBe(before)
})

test('one state image cannot satisfy another used costume, and planned extra views never block readiness', () => {
  const item = structuredClone(asset)
  const base = item.asset.variants[0]!
  item.usages = [{ variantId: base.id }, { variantId: 'school' }]
  item.asset.variants.push({ ...base, id: 'school', isDefault: false, stateKey: 'school-uniform', refKey: 'var_school' })
  expect(episodeAssetReadiness([item]).withImageCount).toBe(0)
  item.usages = [{ variantId: base.id }]
  base.productionContext = { references: [{ renderKey: 'blackboard', title: '黑板正面', description: '黑板' }] }
  expect(episodeAssetReadiness([item]).withImageCount).toBe(1)
  expect(assetStateSuggestedReferences(item.asset, base).map(ref => ref.renderKey)).toEqual(['blackboard'])
})

test('the state primary is the image a state stands for, and an outdated primary stays selected until explicitly replaced', () => {
  const item = structuredClone(asset)
  const base = item.asset.variants[0]!
  const source = item.asset.images[0]!
  item.asset.images.push({ ...source, id: 'side', refKey: 'img_side', mediaObjectId: 'side_media', isPrimary: false, profile: { tags: [] } })
  expect(assetStateDefaultImage(item.asset, base)?.id).toBe(source.id)
  source.profile = { sourceRevision: 'old-state', tags: [] }
  expect(assetStateDefaultImage(item.asset, base)?.id).toBe(source.id)
  expect(episodeAssetReadiness([item]).withImageCount).toBe(1)
})

test('deleted usages are actionable and are never presented as images to regenerate', () => {
  const item = { ...structuredClone(asset), usages: [{ variantId: 'deleted', segmentKey: '1-1' }] }
  const status = episodeAssetReadiness([item])
  expect(status.withImageCount).toBe(0)
  expect(status.issues).toEqual([{ kind: 'missing_state', variantId: 'deleted', assetId: item.asset.id, title: item.asset.name }])
  expect(episodeAssetReferenceGaps([item])).toEqual([])
  item.usages[0]!.variantId = item.asset.variants[0]!.id
  expect(episodeAssetReadiness([item]).withImageCount).toBe(1)
})

test('existing but outdated images need review rather than another paid generation', () => {
  const item = structuredClone(asset)
  item.asset.images[0]!.profile = { sourceRevision: 'old-state', tags: [] }
  expect(episodeAssetReadiness([item]).issues.map(issue => issue.kind)).toEqual(['review_image'])
  expect(episodeAssetReferenceGaps([item])).toEqual([])
  item.asset.images = []
  expect(episodeAssetReferenceGaps([item])).toHaveLength(1)
})
