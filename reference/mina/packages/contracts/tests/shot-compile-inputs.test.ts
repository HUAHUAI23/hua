import { describe, expect, test } from 'bun:test'

import { NO_IMAGE_MEDIA, promptDigest, shotCompileStaleness, shotPromptEdited, shotTextDigest, styleDigest, type ShotCompileInputs } from '../src/modules/series/shot-compile-inputs'

const asset = {
  refKey: 'char_lin',
  variants: [{ id: 'v1', refKey: 'var_lin-base' }, { id: 'v2', refKey: 'var_lin-rain' }],
  images: [
    { refKey: 'img_front', mediaObjectId: 'media_front', variantId: 'v1', isPrimary: true },
    { refKey: 'img_side', mediaObjectId: 'media_side', variantId: 'v1', isPrimary: false },
    { refKey: 'img_rain', mediaObjectId: 'media_rain', variantId: 'v2', isPrimary: true },
  ],
}
const shot = { body: '林岚@char_lin 走进站台。', duration: { kind: 'seconds', seconds: 6 }, title: '进站' }
const recorded = (overrides: Partial<ShotCompileInputs> = {}): ShotCompileInputs => ({
  shot: shotTextDigest(shot), refs: [{ ref: 'char_lin', media: 'media_front' }, { ref: 'img_side', media: 'media_side' }], ...overrides,
})

describe('shot compile staleness', () => {
  test('nothing changed reads as current, and whitespace is not a change', () => {
    expect(shotCompileStaleness(recorded(), { shot: { ...shot, body: '林岚@char_lin   走进站台。\n' }, assets: [asset] })).toEqual([])
  })

  test('only this shot\'s own text, duration or title makes it out of date', () => {
    expect(shotCompileStaleness(recorded(), { shot: { ...shot, body: '林岚@char_lin 跑进站台。' } })).toEqual(['shot_changed'])
    expect(shotCompileStaleness(recorded(), { shot: { ...shot, duration: { kind: 'seconds', seconds: 8 } } })).toEqual(['shot_changed'])
  })

  test('a reference whose image was replaced, removed or re-pointed is out of date', () => {
    const replacedPrimary = { ...asset, images: asset.images.map(image => image.refKey === 'img_front' ? { ...image, mediaObjectId: 'media_front_v2' } : image) }
    expect(shotCompileStaleness(recorded(), { shot, assets: [replacedPrimary] })).toEqual(['reference_changed'])
    const sideRepointed = { ...asset, images: asset.images.map(image => image.refKey === 'img_side' ? { ...image, mediaObjectId: 'media_side_v2' } : image) }
    expect(shotCompileStaleness(recorded(), { shot, assets: [sideRepointed] })).toEqual(['reference_changed'])
    // An image added to another state changes nothing for this shot.
    const extra = { ...asset, images: [...asset.images, { refKey: 'img_rain2', mediaObjectId: 'media_rain2', variantId: 'v2', isPrimary: false }] }
    expect(shotCompileStaleness(recorded(), { shot, assets: [extra] })).toEqual([])
    // An asset this scope cannot see is not evidence of change.
    expect(shotCompileStaleness(recorded(), { shot, assets: [] })).toEqual([])
  })

  test('a ref compiled while its asset had no image reads as changed once an image exists', () => {
    const bare = { ...asset, images: [] as typeof asset.images }
    const words = recorded({ refs: [{ ref: 'char_lin', media: NO_IMAGE_MEDIA }, { ref: 'var_lin-rain', media: NO_IMAGE_MEDIA }] })
    expect(shotCompileStaleness(words, { shot, assets: [bare] })).toEqual([])
    const rainOnly = { ...asset, images: asset.images.filter(image => image.variantId === 'v2') }
    expect(shotCompileStaleness(recorded({ refs: [{ ref: 'var_lin-base', media: NO_IMAGE_MEDIA }] }), { shot, assets: [rainOnly] })).toEqual([])
    expect(shotCompileStaleness(words, { shot, assets: [rainOnly] })).toEqual(['reference_changed'])
  })

  test('style is judged only when the caller states it', () => {
    const style = styleDigest({ image: { prompt: 'a' }, video: { prompt: 'b' } })
    expect(shotCompileStaleness(recorded({ ...(style ? { style } : {}) }), { shot })).toEqual([])
    expect(shotCompileStaleness(recorded({ ...(style ? { style } : {}) }), { shot, style: styleDigest({ image: { prompt: 'a' }, video: { prompt: 'c' } }) })).toEqual(['style_changed'])
    expect(shotCompileStaleness(recorded({ ...(style ? { style } : {}) }), { shot, style: undefined })).toEqual(['style_changed'])
  })

  test('a node without recorded inputs is never reported', () => {
    expect(shotCompileStaleness(undefined, { shot: { body: 'anything' } })).toEqual([])
  })
})

describe('a prompt edited by hand', () => {
  test('differs from what the compiler wrote; re-wrapping is not an edit; nothing recorded is not an edit', () => {
    const recorded = { shot: 'x', refs: [], prompt: promptDigest('镜头缓慢推近，\n她抬头。') }
    expect(shotPromptEdited(recorded, '镜头缓慢推近， 她抬头。')).toBe(false)
    expect(shotPromptEdited(recorded, '镜头快速拉远，她抬头。')).toBe(true)
    expect(shotPromptEdited({ shot: 'x', refs: [] }, 'anything')).toBe(false)
    expect(shotPromptEdited(recorded, undefined)).toBe(false)
  })
})

test('fixed picture removal or movement is stale only with the original owner loaded', () => {
  const owner = { ...asset, id: 'hero' }
  const inputs = recorded({ refs: [{ ref: 'img_side', media: 'media_side', assetId: 'hero', variantId: 'v1' }] })
  expect(shotCompileStaleness(inputs, { assets: [] })).toEqual([])
  expect(shotCompileStaleness(inputs, { assets: [owner] })).toEqual([])
  expect(shotCompileStaleness(inputs, { assets: [{ ...owner, images: owner.images.filter(i => i.refKey !== 'img_side') }] })).toEqual(['reference_changed'])
  expect(shotCompileStaleness(inputs, { assets: [{ ...owner, images: owner.images.map(i => ({ ...i, variantId: 'v2' })) }] })).toEqual(['reference_changed'])
})
