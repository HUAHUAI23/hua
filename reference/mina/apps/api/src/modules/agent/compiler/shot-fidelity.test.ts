import { describe, expect, test } from 'bun:test'
import type { StoryAssetSummary } from '@mina/contracts/modules/story-assets'
import type { ParsedStoryboardShot } from './compiler-types'
import { omittedVisualReferences, shotReferenceAdvisories, sourceShotText, stateSubstitutionWarnings, type ShotSource } from './shot-fidelity'
import { shotTimingErrors } from './shot-timing'
import { shotProductionParser } from '../chains/production/shared/shot-generation'

const asset = (name: string, refKey: string, assetType: StoryAssetSummary['assetType']): StoryAssetSummary => ({
  name, refKey, assetType, id: refKey, aliases: [], imageRefKeys: [`img_${refKey.replaceAll('_', '-')}`],
  variantRefKeys: [`var_${refKey.replaceAll('_', '-')}`], variantStateKeys: [], variantSummaries: [], voiceRefKeys: [],
})
const shot = (body: string, index = 1, seconds = 14): ParsedStoryboardShot => ({
  body, index, raw: body, duration: { kind: 'seconds', seconds }, shotId: `sh_test${index}`,
})
const office = '会议室@scene_1，赵崇明@char_3 将手绘原稿推回林岚@char_1。\n赵崇明：“尾款免谈。”\n赵崇明（OS）：“这就是你的最后一次机会。”\n林岚：“交付标准已经达成。”'
const hotel = '宴会包厢@scene_2，周振邦@char_4 将信函推向周见青@char_2。\n周振邦：“下周一交接完去伦敦。”\n周见青：“好的父亲。”'
const source: ShotSource = {
  shot: shot(office), neighbors: [shot(hotel, 2)], locale: 'zh-Hans',
  assets: [asset('赵崇明', 'char_3', 'character'), asset('林岚', 'char_1', 'character'), asset('会议室', 'scene_1', 'scene'),
    asset('周振邦', 'char_4', 'character'), asset('周见青', 'char_2', 'character'), asset('宴会包厢', 'scene_2', 'scene')],
}

describe('current-shot fidelity', () => {
  test.each([
    '手部特写，周围课桌散布着静坐的群演学生。',
    '同班学生在画外，镜头只展示笔尖。',
    '从一片漆黑切入教室，然后再次转为纯黑。',
    '【惊醒】\n教室。\n【惊醒】\n手部特写。',
    '镜头转到空无一人的操场。',
    'VO — 交付标准已经达成。随后传来画外音：下周一交接完去伦敦。',
    '林岚低声说，交付标准已经达成。',
    '林岚：“' + '原稿已经完成。'.repeat(40) + '”',
  ])('accepts creative prose without semantic rejection or automatic rewriting: %s', body => {
    const context = { ...source, neighbors: [shot('会议室@scene_1 坐满学生。', 2)], videoModel: 'doubao-seedance-2-0' }
    const raw = `duration: 14s\n---\n${body}`
    const parsed = shotProductionParser(false, context)(raw)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) throw new Error(parsed.errors.join('; '))
    expect(parsed.value.body).toBe(body)
    expect(sourceShotText(office, context)).not.toContain('continuityFacts')
  })

  test('a substituted state is a warning, never a rejection', () => {
    const hero = asset('陈尘', 'char_1', 'character')
    hero.variantSummaries = ['school', 'guard'].map(key => ({ id: key, refKey: `var_${key}`, stateKey: key, title: key, isDefault: false, hasImage: true }))
    hero.variantRefKeys = hero.variantSummaries.map(state => state.refKey)
    const current = '陈尘@char_1 在教室惊醒。'
    const context: ShotSource = { shot: shot(current), neighbors: [], assets: [hero], locale: 'zh-Hans',
      episodeUsagesByAssetId: new Map([[hero.id, [{ variantId: 'school', shotId: 'sh_test1' }]]]) }
    const wrong = 'duration: 14s\n---\n陈尘@var_guard 在教室惊醒。'
    const parsed = shotProductionParser(false, context)(wrong)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) throw new Error('should parse')
    expect(parsed.advisories ?? []).toEqual([])
    expect(stateSubstitutionWarnings(parsed.value, context)).toEqual([expect.objectContaining({ code: 'state_substituted', severity: 'warning' })])
    const right = '陈尘@var_school 在教室惊醒。'
    expect(stateSubstitutionWarnings({ body: right, raw: right }, context)).toEqual([])
    // A second state beside the expected one is an addition the storyboard may describe in words, not a substitution.
    const both = '陈尘@var_school 在教室惊醒。硬切，陈尘@var_guard 站在门口。'
    expect(stateSubstitutionWarnings({ body: both, raw: both }, context)).toEqual([])
    expect(sourceShotText(current, context)).toContain('var_school')
    expect(sourceShotText(current, context)).toContain('recordedStates')
  })

  test('a different model duration is overridden by the source, not rejected', () => {
    const parsed = shotProductionParser(false, { ...source, videoModel: 'doubao-seedance-2-0' })(`duration: 12s\n---\n${office}`)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) throw new Error('should parse')
    expect(parsed.value.duration).toEqual({ kind: 'seconds', seconds: 14 })
    const text = sourceShotText(office, source)
    expect(text).toContain('唯一生成目标')
    expect(text).toContain('"shotIndex":1')
    expect(text).toContain('sh_test1')
    expect(text).not.toContain(hotel)
  })

  test('unknown refs in the reply are advisories that keep the output usable', () => {
    const parsed = shotProductionParser(false, source)('duration: 14s\n---\n会议室@scene_9 里，林岚@char_1 站起。')
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) throw new Error('should parse')
    expect(parsed.advisories?.join('\n')).toContain('@scene_9')
    expect(shotReferenceAdvisories({ body: '林岚@char_1', raw: '' }, source)).toEqual([])
  })

  test('stale source refs are named to the model so it can choose by meaning', () => {
    const text = sourceShotText('候车区@scene_gone，林岚@char_1 走进来。', source)
    expect(text).toContain('@scene_gone')
    expect(text).not.toContain('@char_1 已不在')
  })

  test('reports omitted visual refs without treating creative prose as invalid', () => {
    const output = { body: '一名上班族走进候车区。', raw: '一名上班族走进候车区。' }
    expect(omittedVisualReferences(output, '候车区@scene_1，年轻上班族@char_1 走进画面。'))
      .toEqual(['scene_1', 'char_1'])
    expect(shotReferenceAdvisories(output, source)).toEqual([])
  })

})

describe('model duration limits', () => {
  test('speech length does not impose a fixed pace or reject a valid duration', () => {
    const body = `父亲：“${'一二三四五'.repeat(30)}”`
    expect(shotTimingErrors(shot(body), 'doubao-seedance-2-0-260128', 'zh-Hans')).toEqual([])
    expect(shotTimingErrors({ ...shot(body), duration: { kind: 'default' } }, 'doubao-seedance-2-0', 'en', 3)).toEqual([])
  })

  test('preserves the numeric model limit for explicit and default durations', () => {
    expect(shotTimingErrors(shot('走向窗边。', 1, 20), 'doubao-seedance-2-0-260128', 'en')).toHaveLength(1)
    expect(shotTimingErrors(shot('走向窗边。', 1, 20), 'doubao-seedance-2-5-260628', 'en')).toEqual([])
    expect(shotTimingErrors({ ...shot('走向窗边。'), duration: { kind: 'default' } }, 'doubao-seedance-2-0', 'en', 20)).toHaveLength(1)
  })
})
