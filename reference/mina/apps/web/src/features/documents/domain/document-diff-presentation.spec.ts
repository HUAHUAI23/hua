/** Verifies source offsets become stable, readable diff rows. */
import { describe, expect, test } from 'bun:test'
import type { DocumentDiff } from '@mina/contracts/modules/diff/document'

import {
  alignDiffPresentationLines,
  buildDiffContextSegments,
  contextWindowItems,
  diffMinimapMarker,
  diffPresentationLines,
  inlineDiffRanges,
  sourceLineCount,
} from './document-diff-presentation'

const diff: DocumentDiff = {
  algorithmVersion: 1,
  fromVersion: 1,
  hunks: [{
    afterEnd: 17,
    afterStart: 9,
    afterStartLine: 3,
    afterText: '新对白\n第二句\n',
    beforeEnd: 13,
    beforeStart: 9,
    beforeStartLine: 3,
    beforeText: '旧对白\n',
    contextAfter: '尾声',
    contextBefore: '# 第一场\n人物',
    id: 'h_dialogue',
    kind: 'replace',
    tokens: [
      { type: 'delete', value: '旧对白' },
      { type: 'insert', value: '新对白\n第二句' },
      { type: 'equal', value: '\n' },
    ],
  }],
  limited: false,
  stats: { addedChars: 8, addedLines: 2, deletedChars: 4, deletedLines: 1, hunkCount: 1 },
  toVersion: 2,
}

describe('document diff presentation', () => {
  test('keeps blank Markdown lines and source line numbers', () => {
    expect(diffPresentationLines('# 标题\n\n正文\n', 4)).toEqual([
      { number: 4, text: '# 标题' },
      { number: 5, text: '' },
      { number: 6, text: '正文' },
    ])
    expect(sourceLineCount('# 标题\n\n正文\n')).toBe(4)
  })

  test('pads split replacements without inventing gutter line numbers', () => {
    expect(alignDiffPresentationLines('旧对白\n', 3, '新对白\n第二句\n', 3)).toEqual([
      { before: { number: 3, text: '旧对白' }, after: { number: 3, text: '新对白' } },
      { after: { number: 4, text: '第二句' } },
    ])
  })

  test('derives leading and trailing full context from immutable snapshots', () => {
    const before = '# 第一场\n人物\n旧对白\n尾声'
    const after = '# 第一场\n人物\n新对白\n第二句\n尾声'
    const segments = buildDiffContextSegments(diff, before, after)
    expect(segments).toHaveLength(2)
    expect(segments[0]?.beforeLines.map((line) => line.text)).toEqual(['# 第一场', '人物'])
    expect(segments[1]?.afterLines.map((line) => line.text)).toEqual(['尾声'])
  })

  test('collapses by edge and expands with a bounded middle gap', () => {
    expect(contextWindowItems({ position: 'leading', totalLines: 10 })).toEqual([
      { count: 7, end: 7, start: 0, type: 'gap' },
      { end: 10, start: 7, type: 'lines' },
    ])
    expect(contextWindowItems({ expandedLines: 8, position: 'between', totalLines: 20 })).toEqual([
      { end: 4, start: 0, type: 'lines' },
      { count: 12, end: 16, start: 4, type: 'gap' },
      { end: 20, start: 16, type: 'lines' },
    ])
  })

  test('maps inline insert/delete tokens to each source side', () => {
    expect(inlineDiffRanges(diff.hunks[0]?.tokens ?? [], 'before')).toEqual([{ start: 0, end: 3 }])
    expect(inlineDiffRanges(diff.hunks[0]?.tokens ?? [], 'after')).toEqual([{ start: 0, end: 7 }])
  })

  test('positions storyboard changes proportionally in the minimap', () => {
    expect(diffMinimapMarker({ ...diff.hunks[0]!, afterStartLine: 50 }, 100)).toEqual({
      heightPercent: 2,
      topPercent: 49,
    })
  })
})
