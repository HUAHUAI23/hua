import { expect, test } from 'bun:test'

import {
  AUTO_SPLIT_MIN_CHARS,
  MAX_BATCH_CHARS,
  mergeBatchForward,
  sameSegments,
  splitScriptForBatches,
} from './script-split'

const episode = (number: number, chars: number): string =>
  `第${number}集\n${`${number}-1 场景 夜 内\n`}${'台词内容。'.repeat(Math.ceil(chars / 5))}`

test('a short paste stays one batch', () => {
  expect(splitScriptForBatches('第1集\n短剧本。')).toEqual(['第1集\n短剧本。'])
})

test('empty input produces no batches', () => {
  expect(splitScriptForBatches('   \n  ')).toEqual([])
})

test('a long script is cut on episode headings', () => {
  const source = Array.from({ length: 12 }, (_unused, index) => episode(index + 1, 9_000)).join('\n')
  const batches = splitScriptForBatches(source)
  expect(batches.length).toBeGreaterThan(1)
  for (const batch of batches) {
    // Every batch opens on an episode heading, so no episode is torn.
    expect(batch.startsWith('第')).toBe(true)
    expect(batch.length).toBeLessThanOrEqual(MAX_BATCH_CHARS)
  }
})

test('splitting keeps every character of the source', () => {
  const source = Array.from({ length: 10 }, (_unused, index) => episode(index + 1, 9_000)).join('\n')
  expect(splitScriptForBatches(source).join('')).toBe(source)
  const withWhitespace = `\r\n  ${source}\r\n\r\n`
  expect(splitScriptForBatches(withWhitespace).join('')).toBe(withWhitespace)
})

test('text with no headings still splits without tearing a line', () => {
  const line = '这是一行没有任何分集标记的连续正文内容。'
  const source = Array.from({ length: Math.ceil((AUTO_SPLIT_MIN_CHARS * 3) / line.length) }, () => line).join('\n')
  const batches = splitScriptForBatches(source)
  expect(batches.length).toBeGreaterThan(1)
  for (const batch of batches) {
    expect(batch.length).toBeLessThanOrEqual(MAX_BATCH_CHARS)
    for (const entry of batch.split('\n')) {
      expect(entry === '' || entry === line).toBe(true)
    }
  }
})

test('merging folds a batch into the one after it', () => {
  expect(mergeBatchForward(['a\n', 'b\n', 'c'], 0)).toEqual(['a\nb\n', 'c'])
  expect(mergeBatchForward(['a', 'b'], 1)).toEqual(['a', 'b'])
})

test('an unchanged plan compares equal so recomputing it cannot loop', () => {
  const source = '第1集\n一。\n第2集\n二。'
  expect(sameSegments(splitScriptForBatches(source), splitScriptForBatches(source))).toBe(true)
  expect(sameSegments([], [])).toBe(true)
  expect(sameSegments(['a'], ['a', 'b'])).toBe(false)
  expect(sameSegments(['a', 'b'], ['a', 'c'])).toBe(false)
})
