import { describe, expect, test } from 'bun:test'

import { sliceEpisodesAtAnchors } from './anchor-split'

const source = '片头\n\n林玄走进道场。\n他坐下。\n\n金灵推门而入。\n她开口。\n\n多宝翻开账本。\n他合上。'

const episode = (title: string, startsWith: string) => ({
  episodeNumber: 1,
  startsWith,
  title,
})

describe('sliceEpisodesAtAnchors', () => {
  test('slices the source at the anchors instead of trusting model text', () => {
    const result = sliceEpisodesAtAnchors(source, [
      episode('A', '林玄走进道场。'),
      episode('B', '金灵推门而入。'),
      episode('C', '多宝翻开账本。'),
    ])
    expect(result.map((item) => item.episodeNumber)).toEqual([1, 2, 3])
    expect(result[1]?.scriptText).toBe('金灵推门而入。\n她开口。\n\n')
    expect(result[0]?.scriptText).toBe('片头\n\n林玄走进道场。\n他坐下。\n\n')
  })

  test('missing and backward cut points fail without silently losing episodes', () => {
    expect(() => sliceEpisodesAtAnchors(source, [episode('A', '林玄走进道场。'), episode('ghost', '不存在')])).toThrow('EPISODE_BOUNDARY_NOT_FOUND')
    expect(() => sliceEpisodesAtAnchors(source, [episode('B', '金灵推门而入。'), episode('A', '林玄走进道场。')])).toThrow('EPISODE_BOUNDARY_NOT_FOUND')
  })

  test('whitespace variations keep the source byte for byte and repeated cut points require review', () => {
    const slices = sliceEpisodesAtAnchors(source, [episode('A', '林玄 走进道场。'), episode('B', '金灵推门而入。')])
    expect(slices.map(item => item.scriptText).join('')).toBe(source)
    expect(() => sliceEpisodesAtAnchors('重复。重复。', [episode('A', '重复。')])).toThrow('EPISODE_BOUNDARY_AMBIGUOUS')
  })

  test('covers the whole source across the slices', () => {
    const result = sliceEpisodesAtAnchors(source, [
      episode('A', '林玄走进道场。'),
      episode('B', '金灵推门而入。'),
    ])
    const strip = (value: string) => value.replace(/\s+/g, '')
    expect(strip(result.map((item) => item.scriptText ?? '').join(''))).toBe(strip(source))
  })

  test('rejects an unlocatable split and preserves the original text', () => {
    expect(() => sliceEpisodesAtAnchors(source, [episode('A', '不存在')])).toThrow('EPISODE_BOUNDARY_NOT_FOUND')
  })
})
