import { describe, expect, test } from 'bun:test'

import { findEpisodeMarkers, splitByEpisodeMarkers } from './episode-markers'

describe('findEpisodeMarkers', () => {
  test('reads the common Chinese and English forms', () => {
    const source = [
      '第1集 开端',
      'a',
      '第02集：反转',
      'b',
      '第三集',
      'c',
      '## 第四集 收束',
      'd',
      'EP5 Finale',
      'e',
    ].join('\n')
    expect(findEpisodeMarkers(source).map((marker) => [marker.episodeNumber, marker.title])).toEqual([
      [1, '开端'],
      [2, '反转'],
      [3, ''],
      [4, '收束'],
      [5, 'Finale'],
    ])
  })

  test('ignores episode-looking text that is not a heading line', () => {
    expect(findEpisodeMarkers('他说这是第3集的内容。')).toHaveLength(0)
  })
})

describe('splitByEpisodeMarkers', () => {
  const source = '总标题\n\n第1集\n场景一。\n\n第2集\n场景二。\n\n第3集\n场景三。'

  test('splits on markers and preserves their source numbers', () => {
    const segments = splitByEpisodeMarkers(source)
    expect(segments.map((segment) => segment.episodeNumber)).toEqual([1, 2, 3])
    expect(segments[1]?.scriptText).toBe('第2集\n场景二。\n\n')
  })

  test('keeps text before the first marker with the first episode', () => {
    expect(splitByEpisodeMarkers(source)[0]?.scriptText).toBe('总标题\n\n第1集\n场景一。\n\n')
  })

  test('loses nothing: the segments cover the whole source', () => {
    const joined = splitByEpisodeMarkers(source).map((segment) => segment.scriptText).join('')
    expect(joined).toBe(source)
  })

  test('a single marked episode keeps its boundary without asking AI to split it again', () => {
    expect(splitByEpisodeMarkers('第1集\n只有一集。')).toEqual([{ episodeNumber: 1, title: '第1集', scriptText: '第1集\n只有一集。' }])
  })
})
