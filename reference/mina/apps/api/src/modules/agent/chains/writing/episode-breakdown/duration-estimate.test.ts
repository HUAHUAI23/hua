import { describe, expect, test } from 'bun:test'

import { episodeDurationTarget, estimateEpisodeSeconds } from './duration-estimate'

describe('estimateEpisodeSeconds', () => {
  test('counts spoken text at the speaking rate', () => {
    const dialogue = `多宝：${'一'.repeat(45)}`
    // One line is floored by the minimum; ten lines is about 100s.
    expect(estimateEpisodeSeconds(dialogue)).toBe(15)
    expect(estimateEpisodeSeconds(Array.from({ length: 10 }, () => dialogue).join('\n'))).toBe(100)
  })

  test('action beats add screen time without being spoken', () => {
    expect(estimateEpisodeSeconds(Array.from({ length: 10 }, () => '△他推门入内。').join('\n'))).toBe(20)
  })

  test('scene headings count as staging, not dialogue', () => {
    expect(estimateEpisodeSeconds('1-1、道场 日 外')).toBe(15)
  })

  test('stays inside a sane band', () => {
    expect(estimateEpisodeSeconds('')).toBe(15)
    const huge = Array.from({ length: 4_000 }, () => '多宝：这是一句很长的台词，用来测试上限。').join('\n')
    expect(estimateEpisodeSeconds(huge)).toBe(3_600)
  })
})

describe('episodeDurationTarget', () => {
  test('a stated duration wins over the estimate', () => {
    expect(episodeDurationTarget({ requestedSeconds: 180, scriptText: 'anything' })).toBe(180)
  })

  test('falls back to the estimate when nothing was stated', () => {
    const script = Array.from({ length: 10 }, () => `多宝：${'一'.repeat(45)}`).join('\n')
    expect(episodeDurationTarget({ scriptText: script })).toBe(100)
  })

  test('clamps a stated duration too', () => {
    expect(episodeDurationTarget({ requestedSeconds: 99_999, scriptText: '' })).toBe(3_600)
  })
})
