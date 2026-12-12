import { describe, expect, test } from 'bun:test'
import { ReferenceBreakdownSchema } from '@mina/contracts/modules/reference-video'

import type { ReferenceRecord } from '../../../reference-video/reference.repository'
import { MAX_REFERENCE_FRAMES, referenceAppearanceFor, referenceFramesWanted, referenceShotText, referenceStepLayersText } from './reference-brief'

const shot = (index: number, setup?: string, layer?: 'graphic') => ({ index, start: index - 1, end: index, method: 'video' as const, ...(setup ? { setup } : {}), ...(layer ? { layer } : {}) })

const breakdown = ReferenceBreakdownSchema.parse({
  overview: { durationSeconds: 10, shotCount: 8, averageShotSeconds: 1 },
  style: {},
  narrative: {},
  shots: [shot(1, 'P1A'), shot(2, 'P1B'), shot(3, 'P1A'), shot(4, 'P1B'), shot(5, undefined, 'graphic'), shot(6, 'P1A'), shot(7, 'P1A'), shot(8, 'P1A')],
  cast: [
    { id: 'c1', type: 'character', name: '母亲', description: '五十多岁，短发', shots: [1, 3, 5, 6, 7, 8], states: [{ id: 'S1', label: '围裙', description: '系着围裙', shots: [3] }] },
    { id: 'c2', type: 'character', name: '儿子', description: '二十岁，寸头', shots: [2, 4] },
    { id: 'c3', type: 'scene', name: '厨房', description: '狭窄的老式厨房', shots: [1, 2, 3, 4] },
  ],
  staging: [{ id: 'P1', label: '厨房', shots: [1, 2, 3, 4], layout: '母亲在灶台前，儿子在门口', axis: '灶台与门口之间', setups: [
    { id: 'P1A', label: '门口看向灶台', shots: [1, 3], sees: '灶台与窗' },
    { id: 'P1B', label: '灶台看向门口', shots: [2, 4], sees: '门与走廊' },
  ] }],
  world: { people: '东亚面孔', era: '1990 年代', region: '中国北方' },
})

const record = (castMapping: ReferenceRecord['castMapping'] = []): ReferenceRecord => ({ breakdown, castMapping, focus: ['camera'] } as unknown as ReferenceRecord)
const asset = (name: string, assetType: string, refKey = 'char_1') => ({ refKey, name, assetType, variants: [{ refKey: `${refKey}-base` }] })

describe('reference stills offered to an asset image', () => {
  test('a person gets the shots of the cast entry it stands for, filmed ones only, at most four', () => {
    const frames = referenceFramesWanted(record(), asset('母亲', 'character'), { title: '日常' }, 'zh-Hans')
    expect(frames.length).toBe(MAX_REFERENCE_FRAMES)
    expect(frames.map(frame => frame.shot)).not.toContain(5)
    expect(frames[0]).toEqual({ shot: 1, label: 'R1 · 机位 P1A 门口看向灶台（看到的一面：灶台与窗）' })
  })

  test('a state named like one of the entry\'s looks takes that look\'s shots', () => {
    expect(referenceFramesWanted(record(), asset('母亲', 'character'), { title: '围裙' }, 'zh-Hans').map(frame => frame.shot)).toEqual([3])
  })

  test('a place gets one shot per camera setup, so each face of the space is on offer', () => {
    expect(referenceFramesWanted(record(), asset('厨房', 'scene', 'scene_1'), { title: '默认' }, 'zh-Hans').map(frame => frame.shot)).toEqual([1, 2])
  })

  test('a subject the person replaced or dropped offers no still: its picture shows someone else', () => {
    expect(referenceFramesWanted(record([{ castId: 'c1', use: 'replace', asset: '@char_9' }]), asset('母亲', 'character'), { title: '' }, 'zh-Hans')).toEqual([])
    expect(referenceFramesWanted(record([{ castId: 'c3', use: 'drop' }]), asset('厨房', 'scene', 'scene_1'), { title: '' }, 'zh-Hans')).toEqual([])
  })

  test('an asset tied to no entry gets nothing while its kind has several entries', () => {
    expect(referenceFramesWanted(record(), asset('邻居', 'character', 'char_5'), { title: '' }, 'zh-Hans')).toEqual([])
  })

  test('the person\'s cast decision ties an entry to the asset whatever it is called', () => {
    expect(referenceFramesWanted(record([{ castId: 'c2', use: 'keep', asset: '@char_7' }]), asset('阿强', 'character', 'char_7'), { title: '' }, 'zh-Hans').map(frame => frame.shot)).toEqual([2, 4])
  })
})

describe('what the reference shows of an asset', () => {
  test('the tied entry with the person\'s decision and the world, each with its source', () => {
    const text = referenceAppearanceFor(record([{ castId: 'c1', use: 'keep', note: '照原片' }]), asset('母亲', 'character'), 'zh-Hans')
    expect(text).toContain('出处：参考片')
    expect(text).toContain('母亲 (character) — 人决定沿用：照原片: 五十多岁，短发')
    expect(text).toContain('状态 围裙: 系着围裙')
    expect(text).toContain('东亚面孔')
    expect(text).toContain('1990 年代')
    expect(text).not.toContain('儿子')
  })

  test('with no tied entry every entry of its kind is shown, the relation left to the writer', () => {
    const text = referenceAppearanceFor(record(), asset('邻居', 'character', 'char_5'), 'zh-Hans')
    expect(text).toContain('哪一个与这个资产有关由你判断')
    expect(text).toContain('母亲')
    expect(text).toContain('儿子')
    expect(text).not.toContain('厨房 (scene)')
  })

  test('a replaced subject says so, so the original look is not read as this asset\'s', () => {
    expect(referenceAppearanceFor(record([{ castId: 'c1', use: 'replace', asset: '@char_9', note: '换成美国女人' }]), asset('母亲', 'character'), 'zh-Hans'))
      .toContain('人决定替换为 @char_9：换成美国女人')
  })
})

describe('reference text a compiled shot reads', () => {
  test('carries the setup of each shot, the whole space the shots are slices of, and the world', () => {
    const text = referenceShotText(record(), [1, 2], 'zh-Hans')
    expect(text).toContain('P1A')
    expect(text).toContain('这些参考镜头所在的空间与调度')
    expect(text).toContain('母亲在灶台前，儿子在门口')
    expect(text).toContain('门与走廊')
    expect(text).toContain('中国北方')
  })
})

describe('design 34 scenarios: the person\'s words over the reference', () => {
  test('"场景可以自己造，只要求风格": no picture of the original place is offered, its space still reaches the shots', () => {
    const reference = { ...record([{ castId: 'c3', use: 'replace', asset: '@scene_9', note: '场景可以自己造，只要求风格' }]), focus: ['style'] } as ReferenceRecord
    const madeAnew = asset('新厨房', 'scene', 'scene_9')
    expect(referenceFramesWanted(reference, madeAnew, { title: '默认' }, 'zh-Hans')).toEqual([])
    expect(referenceAppearanceFor(reference, madeAnew, 'zh-Hans')).toContain('人决定替换为 @scene_9：场景可以自己造，只要求风格')
    const shotText = referenceShotText(reference, [1, 2], 'zh-Hans')
    expect(shotText).toContain('人选择让新片跟随参考片的：风格')
    // Who stands where and which face each setup sees are still in front of the model; following them is its call.
    expect(shotText).toContain('母亲在灶台前，儿子在门口')
    expect(shotText).toContain('灶台与窗')
  })

  test('"女主是美国人": the original\'s look arrives marked as the reference\'s, the person\'s decision beside it, no still of the original face', () => {
    const reference = record([{ castId: 'c1', use: 'replace', asset: '@char_us', note: '女主是美国人' }])
    const heroine = asset('女主', 'character', 'char_us')
    expect(referenceFramesWanted(reference, heroine, { title: '' }, 'zh-Hans')).toEqual([])
    const text = referenceAppearanceFor(reference, heroine, 'zh-Hans')
    expect(text).toContain('出处：参考片')
    expect(text).toContain('人决定替换为 @char_us：女主是美国人')
    expect(text).toContain('原片的世界（出处：参考片所见；标明推断的是从画面推断）: 人物外观: 东亚面孔')
  })
})

describe('which step follows which layer (design 34 §5.2)', () => {
  test('the script step says the camera and the style are followed by the storyboard and the style, the brief stays whole', () => {
    const reference = { ...record(), focus: ['camera', 'structure', 'narrative', 'cast', 'style'] } as ReferenceRecord
    const text = referenceStepLayersText(reference, ['narrative', 'structure', 'cast'], 'zh-Hans')
    expect(text.startsWith('这一步写的是文案，承接参考片的结构与节奏、叙事、出场。人选择跟随的其余层由读同一份拆解的步骤跟随：运镜由分镜，风格由画面风格设定。写进文案的机位、景别与时间点，会被分镜当作已经定好的构图。')).toBe(true)
    expect(referenceStepLayersText(reference, ['narrative', 'structure', 'cast'], 'en')).toContain('camera by the storyboard')
  })

  test('with staging, the setups are the storyboard\'s and where people are is shared', () => {
    const reference = { ...record(), focus: ['narrative', 'camera'] } as ReferenceRecord
    const text = referenceStepLayersText(reference, ['narrative', 'structure', 'cast'], 'zh-Hans')
    expect(text).toContain('空间与调度里的机位（P1A 这类）和每个机位看到的画面归分镜；每个空间里谁在哪、彼此多远、面对谁、看向谁，文案与分镜共用。')
    expect(referenceStepLayersText({ ...record(), focus: ['narrative'] } as ReferenceRecord, ['narrative', 'structure', 'cast'], 'zh-Hans')).toContain('机位（P1A 这类）')
    expect(referenceStepLayersText(reference, ['camera'], 'zh-Hans')).not.toContain('P1A')
  })

  test('nothing when the step carries every chosen layer, or none was chosen', () => {
    const unstaged = { ...breakdown, staging: [] }
    expect(referenceStepLayersText({ ...record(), breakdown: unstaged, focus: ['narrative'] } as ReferenceRecord, ['narrative', 'structure', 'cast'], 'zh-Hans')).toBe('')
    expect(referenceStepLayersText({ ...record(), breakdown: unstaged, focus: [] } as unknown as ReferenceRecord, ['narrative'], 'zh-Hans')).toBe('')
  })
})
