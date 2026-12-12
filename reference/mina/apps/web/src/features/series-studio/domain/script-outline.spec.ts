import { describe, expect, test } from 'bun:test'

import { outlineEpisodeCount, resolveScriptOutline } from './script-outline'

const script = [
  '总标题',
  '',
  '第1集',
  '1-1、道场 日 外',
  '△他推门入内。',
  '',
  '第2集 反转',
  '2-1 广场 夜 外',
  '多宝：账本在我这里。',
].join('\n')

const aiOutline = [
  { anchor: '第1集', level: 'episode' as const, title: '开端' },
  { anchor: '1-1、道场 日 外', level: 'scene' as const, title: '道场来客' },
  { anchor: '第2集 反转', level: 'episode' as const, title: '反转' },
  { anchor: '2-1 广场 夜 外', level: 'scene' as const, title: '广场对峙' },
]

describe('resolveScriptOutline', () => {
  test('locates AI-authored episode and scene anchors', () => {
    const outline = resolveScriptOutline(script, aiOutline)
    expect(outline.map((entry) => [entry.level, entry.title])).toEqual([
      ['episode', '开端'],
      ['scene', '道场来客'],
      ['episode', '反转'],
      ['scene', '广场对峙'],
    ])
  })

  test('offsets point at the heading line in the source', () => {
    const outline = resolveScriptOutline(script, aiOutline)
    const second = outline[2]
    expect(script.slice(second?.offset ?? 0, (second?.offset ?? 0) + 3)).toBe('第2集')
  })

  test('does not infer entries when AI metadata is absent', () => {
    expect(resolveScriptOutline('第3集\n3-1 场景', [])).toHaveLength(0)
  })

  test('drops stale anchors instead of guessing a replacement', () => {
    expect(resolveScriptOutline('第4集 收束', [{ anchor: '第四集', level: 'episode', title: '收束' }])).toEqual([])
  })
})

describe('outlineEpisodeCount', () => {
  test('counts only episode-level entries', () => {
    expect(outlineEpisodeCount(aiOutline)).toBe(2)
  })
})
