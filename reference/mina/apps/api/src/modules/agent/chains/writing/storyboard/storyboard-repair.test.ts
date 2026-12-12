import { describe, expect, test } from 'bun:test'
import { parseStoryboardProtocol } from '../../../compiler/envelope-parser'
import { createStoryboardRepair } from './storyboard-repair'

const block = (id: string, body: string, seconds = 14, index = 1) => `#shot ${index} [${id}]\nduration: ${seconds}s\n---\n${body}`
const first = '改命？专科、专升本、省农大、国家农大硕士、三千比一的口岸编制……'
const second = '我拿整整十年的命换来的所谓改命，原来只是老天爷为了在二十四岁那年，准时把我活埋进万吨黄泥里！'
const longLine = `陈尘（OS）：“${first}${second}”`
const repairFor = (raw: string, model = 'doubao-seedance-2-0-260128') => createStoryboardRepair({
  raw, model, locale: 'zh-Hans', requiredIds: [], validateDraft: () => [],
})

describe('targeted storyboard repair', () => {
  test('accepts the incident monologue without a fixed speech-rate gate', () => {
    const raw = block('sh_long', longLine)
    const repair = repairFor(raw)
    expect(repair.parse(raw)).toEqual({ ok: true, value: raw })
    expect(repair.attempts).toBe(0)
  })

  test('locks successful repairs and ignores returned changes to protected shots', () => {
    const a = block('sh_aaaa', '甲：“请检查原稿。”', 20)
    const b = block('sh_bbbb', longLine, 20, 2)
    const keep = block('sh_keep', 'Neighbor stays.', 5, 3)
    const original = [a, b, keep].join('\n\n')
    const repair = repairFor(original)
    repair.parse(original)
    const firstRound = repair.parse([a.replace('20s', '5s'), b, keep.replace('Neighbor stays.', 'Unrequested change.')].join('\n\n'))
    expect(firstRound.ok).toBe(false)
    if (firstRound.ok) throw new Error('Expected remaining overload')
    const prompt = repair.buildRepairPrompt(b, firstRound.errors)
    expect(prompt).not.toContain('请检查原稿')
    const split = [block('sh_bbbb', `陈尘（OS）：“${first}”`, 10, 2), block('sh_more', `陈尘（OS）：“${second}”`, 12, 3)].join('\n\n')
    const result = repair.parse([a.replace('请检查原稿', '恶意改动已通过镜头'), split].join('\n\n'))
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(result.errors.join('; '))
    expect(parseStoryboardProtocol(result.value).value?.map(shot => shot.body)).toEqual([
      '甲：“请检查原稿。”', `陈尘（OS）：“${first}”`, `陈尘（OS）：“${second}”`, 'Neighbor stays.',
    ])
    expect(result.value).toContain('duration: 5s')
  })

  test('preserves identities and continuation placement during model-limit repair', () => {
    const original = block('sh_long', longLine, 20)
    const repair = repairFor(original)
    repair.parse(original)
    expect(repair.parse(block('sh_fake', longLine))).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.stringContaining('shot.identity:')]) })
    const split = [block('sh_more', `陈尘（OS）：“${first}”`, 10), block('sh_long', `陈尘（OS）：“${second}”`, 12)].join('\n\n')
    expect(repair.parse(split)).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.stringContaining('shot.merge:')]) })
    expect(repair.parse([block('sh_long', `陈尘（OS）：“${first}”`, 10), block('sh_more', `陈尘（OS）：“${second}”`, 12, 2)].join('\n\n')).ok).toBe(true)
  })

  test('allows a within-limit extension and switches malformed output to scoped repair once readable', () => {
    // A duplicated identity is still a format problem; an unreadable duration no longer is.
    const raw = `${block('sh_long', longLine)}\n\n${block('sh_long', 'copy', 5, 2)}`
    const repair = repairFor(raw, 'doubao-seedance-2-5')
    const invalid = repair.parse(raw)
    if (invalid.ok) throw new Error('Expected invalid format')
    expect(repair.buildRepairPrompt(raw, invalid.errors)).toContain('Original storyboard:')
    const timed = repair.parse(block('sh_long', longLine, 40))
    if (timed.ok) throw new Error('Expected overload')
    const prompt = repair.buildRepairPrompt(block('sh_long', longLine), timed.errors)
    expect(prompt).toContain('Repair targets:')
    expect(prompt).toContain('每镜最多 30 秒')
    expect(prompt).not.toContain('必须拆分这句台词本身：')
    expect(repair.parse(block('sh_long', longLine, 16)).ok).toBe(true)
  })

  test('keeps the last sound draft when shots remain over the model limit', () => {
    const raw = [block('sh_ok01', '甲：“好。”', 5), block('sh_long', longLine, 20, 2)].join('\n\n')
    const repair = repairFor(raw)
    expect(repair.bestDraft).toBeUndefined()
    expect(repair.parse(raw).ok).toBe(false)
    expect(repair.bestDraft?.content).toContain('sh_ok01')
    expect(repair.bestDraft?.overlong).toEqual([expect.objectContaining({ shotId: 'sh_long', index: 2 })])
  })

  test('reads dressed-up headers and loose durations without a repair round', () => {
    const raw = '**#shot 1 [sh_ab12]**\n时长：6秒\n---\n甲：“好。”'
    const checked = repairFor(raw).parse(raw)
    expect(checked.ok).toBe(true)
  })

  test('an unselected saved shot cannot be modified through a repair differential', () => {
    const raw = block('sh_long', longLine, 20)
    const repair = createStoryboardRepair({ raw, model: 'doubao-seedance-2-0', locale: 'zh-Hans',
      requiredIds: ['sh_long'], reservedIds: ['sh_long', 'sh_keep'], validateDraft: () => [] })
    repair.parse(raw)
    const stolen = [block('sh_long', `陈尘（OS）：“${first}”`, 10), block('sh_keep', `陈尘（OS）：“${second}”`, 12, 2)].join('\n\n')
    const checked = repair.parse(stolen)
    expect(checked.ok).toBe(true)
    if (!checked.ok) throw new Error(checked.errors.join('; '))
    expect(checked.value).not.toContain('sh_keep')
  })
})
