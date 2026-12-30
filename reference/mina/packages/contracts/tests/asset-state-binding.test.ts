import { describe, expect, test } from 'bun:test'
import { assetReferenceRevision, assetStateBinding, assetStateBindingChanged } from '../src/modules/story-assets/asset-production'
import { NO_IMAGE_MEDIA, shotCompileStaleness, shotTextDigest } from '../src/modules/series/shot-compile-inputs'
import type { StoryAsset, StoryAssetImage, StoryAssetVariant } from '../src/modules/story-assets'

const time = '2026-12-05T00:00:00.000Z'
const night: StoryAssetVariant = { id: 'night', accountId: 'account', storyAssetId: 'heroine', refKey: 'var_char-2-night-walk', stateKey: 'night-walk',
  title: '夜间同行造型', description: '浅灰棕色风衣，右肩黑色肩包', isDefault: false, sortOrder: 1, createdAt: time, updatedAt: time }
const heroine = (images: StoryAssetImage[]): StoryAsset => ({ id: 'heroine', accountId: 'account', refKey: 'char_2', name: '女主', assetType: 'character',
  aliases: [], attributes: {}, images, voices: [], variants: [night], scope: { type: 'project', id: 'project' }, createdAt: time, updatedAt: time })
const picture = (id: string, media: string, profile: StoryAssetImage['profile'], isPrimary = true): StoryAssetImage => ({ id, refKey: `img_${id}`,
  storyAssetId: 'heroine', variantId: 'night', accountId: 'account', mediaObjectId: media, isPrimary, sortOrder: 0, createdAt: time, updatedAt: time,
  ...(profile ? { profile } : {}) } as StoryAssetImage)
const v1 = 'style-v1-1yayn3', v2 = 'style-v1-1n1jrsl'

describe('a state binds the image it has; what is older about it is a fact (design 35)', () => {
  test('an image made under an earlier style stays bound, with the style named as what changed', () => {
    const asset = heroine([])
    const made = picture('a', 'media_dc12', { renderKey: 'identity_anchor', styleRevision: v1, sourceRevision: assetReferenceRevision(asset, night, 'identity_anchor'), tags: [] })
    const bound = assetStateBinding(heroine([made]), night, { styleRevision: v2 })
    expect(bound?.image.mediaObjectId).toBe('media_dc12')
    expect(bound?.outdated).toEqual(['style'])
  })

  test('an outdated primary stays selected, and a state without images binds nothing', () => {
    const old = picture('old', 'media_old', { renderKey: 'identity_anchor', styleRevision: v1, tags: [] })
    const fresh = picture('fresh', 'media_fresh', { renderKey: 'identity_anchor', styleRevision: v2, tags: [] }, false)
    expect(assetStateBinding(heroine([old, fresh]), night, { styleRevision: v2 })).toEqual({ image: old, outdated: ['style'] })
    expect(assetStateBinding(heroine([]), night, { styleRevision: v2 })).toBeUndefined()
  })

  test('recompiling a shot whose state image predates the style no longer reads as out of date', () => {
    const asset = heroine([picture('a', 'media_dc12', { renderKey: 'identity_anchor', styleRevision: v1, tags: [] })])
    const shot = { body: '女主@var_char-2-night-walk 走在右侧。' }
    const judge = (ref: string, media: string) => assetStateBindingChanged([asset], ref, media, { styleRevision: v2, noImageMedia: NO_IMAGE_MEDIA })
    // What the compiler now records: the image itself.
    const compiled = { shot: shotTextDigest(shot), refs: [{ ref: 'var_char-2-night-walk', media: 'media_dc12' }] }
    expect(shotCompileStaleness(compiled, { shot, assets: [asset], bindingChanged: judge })).toEqual([])
    // A shot compiled when the state truly had no image is out of date once it has one.
    const wordsOnly = { shot: shotTextDigest(shot), refs: [{ ref: 'var_char-2-night-walk', media: NO_IMAGE_MEDIA }] }
    expect(shotCompileStaleness(wordsOnly, { shot, assets: [asset], bindingChanged: judge })).toEqual(['reference_changed'])
    // Switching the primary affects the state but never redirects a fixed image.
    const withFresh = heroine([{ ...asset.images[0]!, isPrimary: false }, picture('fresh', 'media_fresh', { renderKey: 'identity_anchor', styleRevision: v2, tags: [] })])
    const judgeFresh = (ref: string, media: string) => assetStateBindingChanged([withFresh], ref, media, { styleRevision: v2, noImageMedia: NO_IMAGE_MEDIA })
    expect(shotCompileStaleness({ ...compiled, refs: [{ ref: 'var_char-2-night-walk', media: 'media_fresh' }] }, { shot, assets: [withFresh], bindingChanged: judgeFresh })).toEqual([])
    expect(shotCompileStaleness(compiled, { shot, assets: [withFresh], bindingChanged: judgeFresh })).toEqual(['reference_changed'])
  })
})

test('switching a primary from a supplementary picture invalidates @var while @img stays fixed', () => {
  const old = picture('detail', 'media_detail', { renderKey: 'detail', tags: [] }, false)
  const asset = heroine([old, picture('front', 'media_front', { tags: [] })])
  asset.variants = [{ ...night, productionContext: { references: [{ renderKey: 'detail', title: 'Detail', description: '' }] } }]
  const judge = (ref: string, media: string) => assetStateBindingChanged([asset], ref, media, { noImageMedia: NO_IMAGE_MEDIA })
  expect(judge(night.refKey, old.mediaObjectId)).toBe('changed')
  const shot = { body: '@img_detail' }
  expect(shotCompileStaleness({ shot: shotTextDigest(shot), refs: [{ ref: old.refKey, media: old.mediaObjectId }] },
    { shot, assets: [asset], bindingChanged: judge })).toEqual([])
})
