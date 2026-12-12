import { describe, expect, test } from 'bun:test'
import type { StoryAsset } from '@mina/contracts/modules/story-assets'

import { extractionCurationOperations } from './chain'
import { normalizeExtraction } from './delta'
import { imagePromptFanOutLimit } from './image-prompt-concurrency'
import { mergeNegativeTerms, normalizeImagePlan } from './image-prompt-rules'
import { parseEntityExtraction, MAX_EXTRACTION_DELTA_ITEMS } from './schema'
import { storyboardFanOutLimit } from '../../production/storyboard-to-video/storyboard-concurrency'

const asset = (refKey: string, name: string): StoryAsset => ({
  accountId: 'account_1',
  aliases: [],
  assetType: 'character',
  attributes: {},
  createdAt: '2026-01-01T00:00:00.000Z',
  id: `asset_${refKey}`,
  images: [],
  name,
  refKey,
  scope: { id: 'project_1', type: 'project' },
  updatedAt: '2026-01-01T00:00:00.000Z',
  variants: [{
    accountId: 'account_1',
    createdAt: '2026-01-01T00:00:00.000Z',
    id: `variant_${refKey}`,
    isDefault: true,
    refKey: `var_${refKey.slice(refKey.indexOf('_') + 1)}-base`,
    sortOrder: 0,
    stateKey: 'base',
    storyAssetId: `asset_${refKey}`,
    title: '默认造型',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }],
  voices: [],
})

describe('extraction delta', () => {
  test('drops duplicates, name collisions, and updates to unknown refs', () => {
    const existing = [asset('char_lihua', '李华')]
    const delta = normalizeExtraction({
      identityLinks: [],
      mentions: ['char_lihua', 'char_lihua', 'char_unknown'],
      newEntities: [
        { aliases: [], assetType: 'character', description: 'new hero', name: '阿强' },
        { aliases: [], assetType: 'character', description: 'dup', name: '阿强' },
        { aliases: [], assetType: 'character', description: 'collides with existing name', name: '李华' },
      ],
      stateChanges: [
        { description: 'blood on jacket', refKey: 'char_lihua', stateKey: 'bloodied', title: '染血' },
        { description: 'duplicate', refKey: 'char_lihua', stateKey: 'bloodied', title: '重复' },
        { description: 'unknown', refKey: 'char_missing', stateKey: 'night', title: '未知' },
        { description: 'already exists', refKey: 'char_lihua', stateKey: 'base', title: '默认' },
      ],
      unresolved: [' the stranger ', 'the stranger'],
      updates: [
        { description: 'updated', refKey: 'char_lihua' },
        { description: 'unknown target', refKey: 'char_missing' },
        { description: 'dup update', refKey: 'CHAR_LIHUA' },
      ],
    }, existing)

    expect(delta.newEntities.map((entity) => entity.name)).toEqual(['阿强'])
    expect(delta.updates.map((update) => update.refKey)).toEqual(['char_lihua'])
    expect(delta.newStateChanges.map((change) => change.stateKey)).toEqual(['bloodied'])
    expect(delta.existingStateBindings.map((change) => change.stateKey)).toEqual(['base'])
    expect(delta.mentions).toEqual(['char_lihua'])
    expect(delta.unresolved).toEqual(['the stranger'])
  })

  test('extraction parser tolerates a fenced JSON payload', () => {
    const parsed = parseEntityExtraction('```json\n{ "newEntities": [], "updates": [], "mentions": [], "unresolved": [] }\n```')
    expect(parsed.ok).toBe(true)
  })

  test('extraction parser accepts up to 80 new entities and updates', () => {
    const newEntities = Array.from({ length: MAX_EXTRACTION_DELTA_ITEMS }, (_, index) => ({
      assetType: 'character' as const,
      aliases: [],
      description: `character ${index}`,
      name: `角色${index}`,
    }))
    const updates = Array.from({ length: MAX_EXTRACTION_DELTA_ITEMS }, (_, index) => ({
      description: `updated character ${index}`,
      refKey: `char_${index}`,
    }))

    const parsed = parseEntityExtraction(JSON.stringify({ mentions: [], newEntities, unresolved: [], updates }))

    expect(parsed.ok).toBe(true)
  })

  test('reconciles aliases and turns a previously split identity into a merge', () => {
    const queen = { ...asset('char_1', '容黛'), aliases: ['皇后', '娘娘'] }
    const split = asset('char_2', '温清澜')
    const delta = normalizeExtraction({
      identityLinks: [
        { alias: '温清澜', existingRefKey: 'char_1', reason: '改名叙事中的同一人' },
        { alias: '路人甲', existingRefKey: 'char_missing', reason: '无效目标不能吞掉新实体' },
      ],
      mentions: [],
      newEntities: [
        { aliases: [], assetType: 'character', description: 'duplicate alias', name: '娘娘' },
        { aliases: ['新帝'], assetType: 'character', description: 'new identity', name: '萧彻' },
        { aliases: [], assetType: 'character', description: 'new extra', name: '路人甲' },
      ],
      stateChanges: [],
      unresolved: [],
      updates: [],
    }, [queen, split])

    expect(delta.newEntities.map((entity) => entity.name)).toEqual(['萧彻', '路人甲'])
    expect(delta.identityLinks).toHaveLength(1)
    expect(extractionCurationOperations(delta, [queen, split])).toContainEqual({
      op: 'merge_asset',
      reason: '改名叙事中的同一人',
      sourceRefKey: 'char_2',
      targetRefKey: 'char_1',
    })
  })
})

describe('image prompt fan-out', () => {
  test('scales dynamically between 8 and 16 workers', () => {
    expect(imagePromptFanOutLimit(0)).toBe(0)
    expect(imagePromptFanOutLimit(1)).toBe(8)
    // A short video's items all run in one round.
    expect(imagePromptFanOutLimit(5)).toBe(8)
    expect(imagePromptFanOutLimit(20)).toBe(8)
    expect(imagePromptFanOutLimit(55)).toBe(11)
    expect(imagePromptFanOutLimit(100)).toBe(16)
  })
})

describe('storyboard prompt fan-out', () => {
  test('uses the same dynamic 8 to 16 worker envelope', () => {
    expect(storyboardFanOutLimit(0)).toBe(0)
    expect(storyboardFanOutLimit(1)).toBe(8)
    // A short video's items all run in one round.
    expect(storyboardFanOutLimit(5)).toBe(8)
    expect(storyboardFanOutLimit(20)).toBe(8)
    expect(storyboardFanOutLimit(55)).toBe(11)
    expect(storyboardFanOutLimit(100)).toBe(16)
  })
})

describe('image prompt rules', () => {
  test('merges required negative terms without duplicating user terms', () => {
    const merged = mergeNegativeTerms('Crowd, blurry', ['crowd', 'text'])
    expect(merged).toBe('Crowd, blurry, text')
  })

  test.each(['character', 'scene', 'prop'] as const)('preserves %s prompt wording without mandatory views or bans', assetType => {
    const prompt = '半身侧面构图，人物穿着染血礼服，场景内学生在座；窗外空无一人。道具由双手托起。'
    const result = normalizeImagePlan(assetType, { prompt, negativePrompt: 'blurry', variants: [] })
    expect(result[0]?.prompt).toBe(prompt)
    expect(result[0]?.negativePrompt).toBe('blurry')
    expect(normalizeImagePlan(assetType, { prompt, variants: [] })[0]?.negativePrompt).toBeUndefined()
  })

  test('a call without a named reference defaults to one canonical anchor', () => {
    const variants = normalizeImagePlan('scene', {
      negativePrompt: 'people',
      prompt: 'a dim living room at night',
      variants: [
        { prompt: 'living room, night', tags: [] },
        { key: 'Day Time!', prompt: 'living room, day', tags: [] },
        { prompt: 'living room, ruined', tags: [] },
        { prompt: 'living room, extra beyond cap', tags: [] },
      ],
    })
    expect(variants).toHaveLength(1)
    expect(variants[0]?.key).toBe('space_anchor')
    expect(variants[0]?.prompt).toBe('living room, night')
    expect(variants.every((variant) => !variant.negativePrompt?.includes('person'))).toBe(true)
  })

  test('falls back to the base prompt when no variants are given', () => {
    const variants = normalizeImagePlan('character', { prompt: 'a courier', variants: [] })
    expect(variants).toHaveLength(1)
    expect(variants[0]?.key).toBe('identity_anchor')
    expect(variants[0]?.prompt).toBe('a courier')
  })

  test('an explicit reference emits only its matching render even if the model adds an anchor and other views', () => {
    const variants = normalizeImagePlan('scene', {
      prompt: 'fallback for the requested rear view',
      variants: [
        { key: 'space_anchor', prompt: '正门全景', tags: [] },
        { key: 'rear_exit', prompt: '后门通向窄巷，保留原有砖墙与排水管布局', title: '逃离路线', tags: ['后门'], viewAngle: '后侧' },
        { key: 'front_duplicate', prompt: '正门全景', tags: [] },
      ],
    }, { renderKey: 'rear_exit' })
    expect(variants).toEqual([{
      key: 'rear_exit', prompt: '后门通向窄巷，保留原有砖墙与排水管布局', title: '逃离路线', tags: ['后门'], viewAngle: '后侧',
    }])
  })

  test('a missing render key or variants list still produces one bound image without rewriting creative content', () => {
    for (const variants of [[], [{ key: 'hero', prompt: '侧面半身，湿透的外套', tags: [] }, { key: 'copy', prompt: '重复图', tags: [] }]]) {
      expect(normalizeImagePlan('character', { prompt: '侧面半身，湿透的外套', variants }, { renderKey: 'identity_anchor' }))
        .toEqual([{ key: 'identity_anchor', prompt: '侧面半身，湿透的外套', tags: [] }])
    }
  })
})

describe('extraction reference integrity', () => {
  test('normalizes declared opaque IDs and every nested state and population reference together', () => {
    const population = { mode: 'subjects', subjects: [{ assetRef: 'new_char_hero', stateKey: 'border_monitor' }] }
    const parsed = parseEntityExtraction(JSON.stringify({ newEntities: [{ tempRef: 'new_char_hero', assetType: 'character', name: '陈尘', description: '同一人物',
      baseProductionContext: { population, references: [{ renderKey: 'front', title: '正面', description: '正面图', population }] } }],
      stateChanges: [{ refKey: 'new_char_hero', stateKey: 'border_monitor', title: '监控员', description: '工作服', productionContext: { population } }],
      referenceRequests: [{ refKey: 'new_char_hero', stateKey: 'border_monitor', renderKey: 'front', title: '正面', description: '正面图', population }],
    }))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const entity = parsed.value.newEntities[0]!
    const change = parsed.value.stateChanges[0]!
    expect(entity.tempRef).toMatch(/^char_pending-/)
    expect(change.stateKey).toMatch(/^state-/)
    expect(change.refKey).toBe(entity.tempRef!)
    for (const value of [entity.baseProductionContext?.population, entity.baseProductionContext?.references?.[0]?.population,
      change.productionContext?.population, parsed.value.referenceRequests?.[0]?.population]) {
      expect(value?.subjects?.[0]).toEqual({ assetRef: entity.tempRef!, stateKey: change.stateKey })
    }
  })

  test('undeclared aliases trigger protocol repair before extraction can write assets', async () => {
    const { extractionParserForAssets } = await import('./schema')
    const parse = extractionParserForAssets([])
    const raw = { newEntities: [{ tempRef: 'new_char_hero', assetType: 'character', name: '陈尘', description: '同一人物',
      baseProductionContext: { population: { mode: 'subjects', subjects: [{ assetRef: 'char_pending-hero' }] } } }] }
    const bad = parse(JSON.stringify(raw))
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.errors.join(' ')).toContain('EXACT newEntities.tempRef')
    raw.newEntities[0]!.baseProductionContext.population.subjects[0]!.assetRef = 'new_char_hero'
    expect(parse(JSON.stringify(raw)).ok).toBe(true)
  })

  test('deduplicating an existing identity remaps nested references to its persisted ref', () => {
    const parsed = parseEntityExtraction(JSON.stringify({ newEntities: [{ tempRef: 'new_char_hero', assetType: 'character', name: '陈尘', description: '陈尘' }],
      stateChanges: [{ refKey: 'new_char_hero', stateKey: 'officer', title: '监控员', description: '工作服',
        productionContext: { population: { mode: 'subjects', subjects: [{ assetRef: 'new_char_hero' }] } } }] }))
    if (!parsed.ok) throw new Error(parsed.errors.join(';'))
    const delta = normalizeExtraction(parsed.value, [asset('char_1', '陈尘')])
    expect(delta.newEntities).toHaveLength(0)
    expect(delta.newStateChanges[0]?.productionContext?.population?.subjects?.[0]?.assetRef).toBe('char_1')
  })
})
