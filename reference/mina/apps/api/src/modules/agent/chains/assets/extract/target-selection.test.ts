import { describe, expect, test } from 'bun:test'
import { planItemIdentityKey } from '@mina/contracts/modules/agent/plan-graph'
import type { StoryAsset } from '@mina/contracts/modules/story-assets'
import { assetReferenceRevision } from '@mina/contracts/modules/story-assets'

import { selectAssetImageTargets } from './target-selection'

const timestamp = '2026-09-01T00:00:00.000Z'

const asset = (): StoryAsset => ({
  accountId: 'account_1',
  aliases: [],
  assetType: 'character',
  attributes: {},
  createdAt: timestamp,
  description: 'Hero',
  id: 'asset_hero',
  images: [],
  name: 'Hero',
  refKey: 'char_hero',
  scope: { id: 'project_1', type: 'project' },
  updatedAt: timestamp,
  variants: [
    {
      accountId: 'account_1',
      createdAt: timestamp,
      id: 'variant_base',
      isDefault: true,
      refKey: 'var_hero-base',
      sortOrder: 0,
      stateKey: 'base',
      storyAssetId: 'asset_hero',
      title: 'Base',
      updatedAt: timestamp,
    },
    {
      accountId: 'account_1',
      createdAt: timestamp,
      id: 'variant_injured',
      isDefault: false,
      refKey: 'var_hero-injured',
      sortOrder: 1,
      stateKey: 'injured',
      storyAssetId: 'asset_hero',
      title: 'Injured',
      updatedAt: timestamp,
    },
  ],
  voices: [],
})

const select = (overrides: Partial<Parameters<typeof selectAssetImageTargets>[0]> = {}) =>
  selectAssetImageTargets({
    assets: [asset()],
    canvasIdentityKeys: new Set(),
    touchedAssetRefs: new Set(),
    touchedVariantRefs: new Set(),
    usedAssetRefs: new Set(['char_hero']),
    ...overrides,
  })

describe('asset image target selection', () => {
  test('fills the state the episode uses plus its missing base dependency', () => {
    expect(select({
      episodeUsagesByAssetId: new Map([['asset_hero', [{ variantId: 'variant_injured' }]]]),
    }).map((target) => target.variant.id)).toEqual(['variant_base', 'variant_injured'])
  })

  test('does not infer a gap when the live canvas is unknown or already has the identity', () => {
    expect(select({ canvasIdentityKeys: undefined })).toEqual([])
    expect(select({
      canvasIdentityKeys: new Set([planItemIdentityKey({
        kind: 'asset_variant',
        variantId: 'variant_base',
      })]),
    })).toEqual([])
  })

  test('does not plan a mentioned state that already has an image', () => {
    const withImage = asset()
    withImage.images.push({
      createdAt: timestamp,
      id: 'image_base',
      isPrimary: true,
      mediaObjectId: 'media_base',
      refKey: 'img_hero-base',
      sortOrder: 0,
      storyAssetId: withImage.id,
      updatedAt: timestamp,
      variantId: 'variant_base',
    })
    expect(select({ assets: [withImage] })).toEqual([])
  })

  test('keeps new assets and exact requested variants plannable without a canvas snapshot', () => {
    expect(select({
      canvasIdentityKeys: undefined,
      touchedAssetRefs: new Set(['char_hero']),
    }).map((target) => target.variant.id)).toEqual(['variant_base'])
    expect(select({
      canvasIdentityKeys: undefined,
      touchedVariantRefs: new Set(['var_hero-injured']),
    }).map((target) => target.variant.id)).toEqual(['variant_base', 'variant_injured'])
  })
})

test('each used state and requested view is covered independently; a missing blackboard view reuses its live anchor', () => {
  const school = asset()
  school.assetType = 'scene'; school.refKey = 'scene_class'; school.name = '教室'
  const base = school.variants[0]!
  base.productionContext = { population: { mode: 'extras', description: '学生按座位就坐' }, references: [
    { renderKey: 'blackboard', title: '黑板正面', description: '讲台与黑板' },
  ] }
  const targets = select({ assets: [school], usedAssetRefs: new Set([school.refKey]),
    canvasIdentityKeys: new Set([planItemIdentityKey({ kind: 'asset_variant', variantId: base.id })]),
    episodeUsagesByAssetId: new Map([[school.id, [{ variantId: base.id, renderKeys: ['blackboard'] }]]]),
  })
  expect(targets.map(target => [target.variant.id, target.reference.renderKey])).toEqual([[base.id, 'blackboard']])
})

test('two actual usages are selected even when the episode default points to only one', () => {
  expect(select({ episodeUsagesByAssetId: new Map([['asset_hero', [{ variantId: 'variant_base' }, { variantId: 'variant_injured' }]]]) })
    .map(target => target.variant.id)).toEqual(['variant_base', 'variant_injured'])
})

test('an explicit populated primary view replaces the implicit anchor instead of creating a second image', () => {
  const school = asset()
  school.assetType = 'scene'
  school.refKey = 'scene_class'
  const base = school.variants[0]!
  base.productionContext = { population: { mode: 'extras', description: '同学们保持在座' }, references: [
    { renderKey: 'space_anchor', title: '上课教室全景', description: '后排朝向黑板的空间参考，学生在座', purpose: '上课场景的空间连续性' },
  ] }
  const targets = select({ assets: [school], usedAssetRefs: new Set([school.refKey]) })
  expect(targets).toHaveLength(1)
  expect(targets[0]?.reference.renderKey).toBe('space_anchor')
  expect(targets[0]?.variant.productionContext?.population?.mode).toBe('extras')
})

test('distinct spatial views remain separate, and clarifying purpose does not invalidate a reusable image', () => {
  const building = asset()
  building.assetType = 'scene'
  building.refKey = 'scene_building'
  const base = building.variants[0]!
  base.productionContext = { references: [
    { renderKey: 'space_anchor', title: '正门', description: '大楼正门与进入路线', purpose: '角色从正门进入' },
    { renderKey: 'rear_exit', title: '后巷', description: '后门连接狭窄小巷', purpose: '追逐中从后门逃离，主图不可见的出口和路径' },
  ] }
  expect(select({ assets: [building], usedAssetRefs: new Set([building.refKey]) }).map(target => target.reference.renderKey))
    .toEqual(['space_anchor', 'rear_exit'])
  const revision = assetReferenceRevision(building, base, 'space_anchor')
  building.images.push({ id: 'building_front', storyAssetId: building.id, variantId: base.id, refKey: 'img_front', mediaObjectId: 'front_media',
    isPrimary: true, sortOrder: 0, createdAt: timestamp, updatedAt: timestamp,
    profile: { renderKey: 'space_anchor', sourceRevision: revision, tags: [] } })
  base.productionContext.references![0]!.purpose = '第 1 镜角色从正门进入；第 4 镜再次经过门口'
  expect(assetReferenceRevision(building, base, 'space_anchor')).toBe(revision)
  expect(select({ assets: [building], usedAssetRefs: new Set([building.refKey]) }).map(target => target.reference.renderKey))
    .toEqual(['rear_exit'])
})

test('an explicit remake receives a distinct revision while ordinary fills reuse images', () => {
  const hero = asset()
  hero.images.push({ id: 'image', storyAssetId: hero.id, variantId: 'variant_base', refKey: 'img_base', mediaObjectId: 'media',
    isPrimary: true, sortOrder: 0, createdAt: timestamp, updatedAt: timestamp })
  expect(select({ assets: [hero] })).toHaveLength(0)
  expect(select({ assets: [hero], remakeRevision: 'run_remake' })[0]?.revision).toBe('run_remake')
})

test('story presence alone plans only the scene: the hero is in the story, not a required image input', () => {
  const hero = asset()
  const school = { ...asset(), id: 'school', refKey: 'scene_school', assetType: 'scene' as const, variants: [
    { ...asset().variants[0]!, id: 'school_base', refKey: 'var_school-base', storyAssetId: 'school', productionContext: {
      population: { mode: 'subjects' as const, subjects: [{ assetRef: hero.refKey, stateKey: 'injured' }] },
    } },
  ] }
  expect(select({ assets: [school, hero], usedAssetRefs: new Set([school.refKey]) }).map(target => target.variant.id)).toEqual(['school_base'])
})

test('a scene never pulls a character state into its targets, even from a legacy composition reference', () => {
  const hero = asset()
  const composition = { mode: 'subjects' as const, subjects: [{ assetRef: hero.refKey, stateKey: 'injured' }] }
  const school = { ...asset(), id: 'school', refKey: 'scene_school', assetType: 'scene' as const, variants: [
    { ...asset().variants[0]!, id: 'school_base', refKey: 'var_school-base', storyAssetId: 'school', productionContext: {
      population: composition,
      references: [{ renderKey: 'space_anchor', kind: 'composition' as const, title: 'Infirmary scene', description: 'The infirmary', population: composition }],
    } },
  ] }
  expect(select({ assets: [school, hero], usedAssetRefs: new Set([school.refKey]) }).map(target => target.variant.id)).toEqual(['school_base'])
})

describe('design 34 scenario: "按我给的资产来" (the person\'s own pictures stand)', () => {
  const withOwnPicture = (supplied: boolean) => {
    const hero = asset()
    hero.description = 'Hero, rewritten after the picture was made'
    hero.images.push({ id: 'image_own', storyAssetId: hero.id, variantId: 'variant_base', refKey: 'img_own', mediaObjectId: 'media_own',
      isPrimary: true, sortOrder: 0, createdAt: timestamp, updatedAt: timestamp, ...(supplied ? { supplied: true } : {}),
      profile: { renderKey: 'identity_anchor', sourceRevision: 'written-before-the-rewrite', styleRevision: 'style_old' } } as never)
    return hero
  }
  const usingInjured = { episodeUsagesByAssetId: new Map([['asset_hero', [{ variantId: 'variant_injured' }]]]), styleRevision: 'style_new' }

  test('a rendered picture made before the description and style changed is planned again; the person\'s picture is not', () => {
    expect(select({ assets: [withOwnPicture(false)], ...usingInjured }).map(target => target.variant.id)).toEqual(['variant_base', 'variant_injured'])
    const decisions: string[] = []
    const targets = select({ assets: [withOwnPicture(true)], ...usingInjured, onDecision: decision => decisions.push(`${decision.variantRef}:${decision.reason}`) })
    // Only the derived state is drawn, and it starts from the person's picture: the base is not redrawn from text.
    expect(targets.map(target => target.variant.id)).toEqual(['variant_injured'])
    expect(decisions).toContain('var_hero-base:matching_image_exists')
  })

  test('only the person asking for a redo replaces it', () => {
    expect(select({ assets: [withOwnPicture(true)], touchedVariantRefs: new Set(['var_hero-base']), remakeRevision: 'run_redo' })
      .map(target => [target.variant.id, target.revision])).toEqual([['variant_base', 'run_redo']])
  })
})

describe('design 35 scenario: a style change alone does not redraw an image', () => {
  const madeUnderEarlierStyle = () => {
    const hero = asset()
    const base = hero.variants[0]!
    hero.images.push({ id: 'image_rendered', storyAssetId: hero.id, variantId: base.id, refKey: 'img_rendered', mediaObjectId: 'media_rendered',
      isPrimary: true, sortOrder: 0, createdAt: timestamp, updatedAt: timestamp,
      profile: { renderKey: 'identity_anchor', sourceRevision: assetReferenceRevision(hero, base, 'identity_anchor'), styleRevision: 'style_old', tags: [] } } as never)
    return hero
  }

  test('the image stays the state\'s image and the decision says why; a remake still redraws it', () => {
    const decisions: string[] = []
    const targets = select({ assets: [madeUnderEarlierStyle()], touchedVariantRefs: new Set(['var_hero-base']), styleRevision: 'style_new',
      onDecision: decision => decisions.push(`${decision.variantRef}:${decision.reason}`) })
    expect(targets).toEqual([])
    expect(decisions).toContain('var_hero-base:earlier_style_image_kept')
    expect(select({ assets: [madeUnderEarlierStyle()], touchedVariantRefs: new Set(['var_hero-base']), styleRevision: 'style_new', remakeRevision: 'run_redo' })
      .map(target => [target.variant.id, target.reason])).toEqual([['variant_base', 'explicit_remake']])
  })

  test('an image made before the description changed is planned again, and says so', () => {
    const hero = madeUnderEarlierStyle()
    hero.description = 'Hero, without the backpack'
    expect(select({ assets: [hero], touchedVariantRefs: new Set(['var_hero-base']), styleRevision: 'style_new' })
      .map(target => [target.variant.id, target.reason])).toEqual([['variant_base', 'existing_image_outdated']])
  })
})
