import { describe, expect, test } from 'bun:test'
import { assetReferenceRequirements, type StoryAsset, type StoryAssetVariant } from '@mina/contracts/modules/story-assets'
import { assetReferenceDependencies } from './asset-dependencies'

const time = '2026-10-13T00:00:00.000Z'
const state = (id: string, stateKey: string, title: string, extra: Partial<StoryAssetVariant> = {}): StoryAssetVariant => ({ id, accountId: 'a',
  storyAssetId: id.split('-')[0]!, refKey: `var_${id}`, stateKey, title, isDefault: stateKey === 'base', sortOrder: 0, createdAt: time, updatedAt: time, ...extra })
const asset = (id: string, assetType: StoryAsset['assetType'], name: string, variants: StoryAssetVariant[], images: StoryAsset['images'] = []): StoryAsset => ({
  id, accountId: 'a', refKey: `${assetType === 'scene' ? 'scene' : 'char'}_${id}`, name, assetType, aliases: [], attributes: {}, images, voices: [],
  variants, scope: { type: 'project', id: 'p' }, createdAt: time, updatedAt: time })
const image = (variantId: string) => ({ id: `img-${variantId}`, storyAssetId: variantId.split('-')[0]!, variantId, refKey: `img_${variantId}`,
  mediaObjectId: `media-${variantId}`, isPrimary: true, sortOrder: 0, createdAt: time, updatedAt: time })

describe('what generating a reference uses', () => {
  const hero = asset('hero', 'character', '林枫', [state('hero-base', 'base', '默认'), state('hero-casual', 'casual', '现代装')])

  test('a default spatial main image uses nothing, so nothing is shown', () => {
    const base = state('room-base', 'base', '上课时', { productionContext: { references: [{ kind: 'spatial', renderKey: 'space_anchor', title: '教室', description: '' }] } })
    const room = asset('room', 'scene', '教室', [base])
    expect(assetReferenceDependencies(room, base, assetReferenceRequirements(room, base)[0])).toEqual([])
  })

  test('a derived state is based on its parent, and a missing parent image is prepared first', () => {
    const base = state('hero-base', 'base', '默认')
    const injured = state('hero-injured', 'injured', '受伤', { inheritsFromVariantId: 'hero-base' })
    const character = asset('hero', 'character', '林枫', [base, injured])
    expect(assetReferenceDependencies(character, injured, assetReferenceRequirements(character, injured)[0])).toEqual([{ label: '默认', ready: false }])
    character.images.push(image('hero-base'))
    expect(assetReferenceDependencies(character, injured, assetReferenceRequirements(character, injured)[0])).toEqual([{ label: '默认', ready: true }])
  })

  test('a view is based on its own state and never draws in a named character', () => {
    const view = { renderKey: 'seated', kind: 'composition' as const, title: '窗边视角', description: '靠窗一侧的课桌',
      population: { mode: 'subjects' as const, subjects: [{ assetRef: hero.refKey, stateKey: 'casual' }] } }
    const base = state('room-base', 'base', '上课时', { productionContext: { references: [view] } })
    const room = asset('room', 'scene', '教室', [base], [image('room-base')])
    expect(assetReferenceDependencies(room, base, view)).toEqual([{ label: '上课时', ready: true }])
  })
})
