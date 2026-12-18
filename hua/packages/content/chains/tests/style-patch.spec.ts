/** style 链字段级补丁合并与严格输出解析单元测试，移植并扩展自 mina 的 patch.test.ts。 */
import {
  applyStyleBindPatch, parseStyleBindPatch, parseStyleBindResult, StyleBindPatchSchema,
  type StyleProfileFields,
} from '@hua/chains'
import { describe, expect, it } from 'vitest'

function bound(): StyleProfileFields {
  return {
    summary: '手绘水粉，低饱和怀旧色调。',
    image: { prompt: 'hand-painted gouache, muted palette', negativePrompt: 'photorealism' },
    video: { prompt: 'gouache texture, soft film grain' },
    referenceNotes: ['matches the moodboard'],
  }
}

describe('applyStyleBindPatch', () => {
  it('只覆盖补丁声明的字段，其余字段原样保留', () => {
    const current = bound()
    const applied = applyStyleBindPatch(current, { image: { negativePrompt: 'harsh flash' } })

    expect(applied?.changed).toEqual(['image.negativePrompt'])
    expect(applied?.profile).toEqual({
      summary: '手绘水粉，低饱和怀旧色调。',
      image: { prompt: 'hand-painted gouache, muted palette', negativePrompt: 'harsh flash' },
      video: { prompt: 'gouache texture, soft film grain' },
      referenceNotes: ['matches the moodboard'],
    })
  })

  it('negativePrompt 传 null 清空原值，省略时保持不变', () => {
    expect(applyStyleBindPatch(bound(), { image: { negativePrompt: null } })?.profile.image)
      .toEqual({ prompt: 'hand-painted gouache, muted palette' })
    expect(applyStyleBindPatch(bound(), { image: { prompt: 'ink wash, wet edges' } })?.profile.image)
      .toEqual({ prompt: 'ink wash, wet edges', negativePrompt: 'photorealism' })
  })

  it('重复输出当前值时不计入变更字段', () => {
    const current = bound()
    const applied = applyStyleBindPatch(current, {
      summary: current.summary,
      referenceNotes: ['matches the moodboard'],
      video: { prompt: '24fps hand-drawn cadence' },
    })

    expect(applied?.changed).toEqual(['video.prompt'])
  })

  it('空补丁不产生任何变更并保留完整档案', () => {
    const applied = applyStyleBindPatch(bound(), {})

    expect(applied?.changed).toEqual([])
    expect(applied?.profile).toEqual(bound())
  })

  it('referenceNotes 整列表替换，支持清空列表', () => {
    const replaced = applyStyleBindPatch(bound(), { referenceNotes: ['new board', 'second board'] })
    expect(replaced?.changed).toEqual(['referenceNotes'])
    expect(replaced?.profile.referenceNotes).toEqual(['new board', 'second board'])

    const cleared = applyStyleBindPatch(bound(), { referenceNotes: [] })
    expect(cleared?.changed).toEqual(['referenceNotes'])
    expect(cleared?.profile.referenceNotes).toEqual([])
  })

  it('空档案首次提炼要求完整必填字段，并按展示顺序报告写入字段', () => {
    expect(applyStyleBindPatch(undefined, { image: { prompt: 'ink wash' } })).toBeUndefined()

    const applied = applyStyleBindPatch(undefined, {
      summary: '水墨。',
      image: { prompt: 'ink wash' },
      video: { prompt: 'paper grain drift', negativePrompt: 'jitter' },
    })

    expect(applied?.changed).toEqual(['summary', 'image.prompt', 'video.prompt', 'video.negativePrompt'])
    expect(applied?.profile).toEqual({
      summary: '水墨。',
      image: { prompt: 'ink wash' },
      video: { prompt: 'paper grain drift', negativePrompt: 'jitter' },
      referenceNotes: [],
    })
  })

  it('接受未显式携带 referenceNotes 的 StyleProfileInput 并归一为空数组', () => {
    const applied = applyStyleBindPatch(
      { summary: '冷灰写实', image: { prompt: 'matte grey' }, video: { prompt: 'steady handheld' } },
      { summary: '冷蓝写实' },
    )
    expect(applied?.changed).toEqual(['summary'])
    expect(applied?.profile.referenceNotes).toEqual([])
  })
})

describe('style output schemas & parsers', () => {
  it('修订模式接受单字段补丁、null 清空避用元素和空补丁', () => {
    expect(StyleBindPatchSchema.safeParse({ summary: '改成冷调。' }).success).toBe(true)
    expect(StyleBindPatchSchema.safeParse({ image: { negativePrompt: null } }).success).toBe(true)
    expect(StyleBindPatchSchema.safeParse({}).success).toBe(true)
  })

  it('修订模式拒绝空媒介对象与拼写错误键，确保触发修复', () => {
    expect(StyleBindPatchSchema.safeParse({ image: {} }).success).toBe(false)
    expect(StyleBindPatchSchema.safeParse({ image: { prmopt: 'typo' } }).success).toBe(false)
    expect(StyleBindPatchSchema.safeParse({ summry: 'typo' }).success).toBe(false)
  })

  it('首次提炼解析器支持剥离 JSON 代码块并还原可选 null 字段，拒绝缺项', () => {
    const ok = parseStyleBindResult('```json\n{"summary":"冷调水墨","image":{"prompt":"水墨留白","negativePrompt":null},"video":{"prompt":"慢推微粒"},"referenceNotes":null}\n```')
    expect(ok).toEqual({
      ok: true,
      value: {
        summary: '冷调水墨',
        image: { prompt: '水墨留白' },
        video: { prompt: '慢推微粒' },
        referenceNotes: [],
      },
    })

    const missingVideo = parseStyleBindResult('{"summary":"冷调水墨","image":{"prompt":"水墨留白"}}')
    expect(missingVideo).toMatchObject({ ok: false, kind: 'format', issues: [{ code: 'SCHEMA_INVALID', path: 'video' }] })
  })

  it('修订解析器保留显式 negativePrompt: null，同时可还原其他可选 null 字段', () => {
    const parsed = parseStyleBindPatch('{"summary":null,"image":{"negativePrompt":null}}')
    expect(parsed).toEqual({ ok: true, value: { image: { negativePrompt: null } } })
  })
})
