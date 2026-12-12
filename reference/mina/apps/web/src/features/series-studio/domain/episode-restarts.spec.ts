import { expect, test } from 'bun:test'

import { describeScriptSource, dropRestart, replaceWithRestart } from './episode-restarts'

const episodes = (numbers: number[]): string => numbers.map((number) =>
  `第${number}集\n${number}-1 日/外 山门\n△门开了。\n甲：原话。\n`).join('\n')

/** 1-10 稻谷: episodes 5 and 6 rewritten in place, the script then carrying on at 7. */
const rewrittenPair = episodes([1, 2, 3, 4, 5, 6, 5, 6, 7, 8, 9, 10])
/** 家父镇北王: a second version of the last episodes, under the label the author wrote. */
const alternateEnding = `${episodes([1, 2, 3, 4])}\n【结局第二版本（不上船）】\n\n${episodes([3, 4])}`

test('a rewritten pair is described by its episodes, lines and size', () => {
  const notice = describeScriptSource(rewrittenPair)
  expect(notice.blocked).toBeUndefined()
  expect(notice.episodes).toBe(12)
  expect(notice.restarts).toHaveLength(1)
  const [restart] = notice.restarts
  expect([restart!.from, restart!.to]).toEqual([5, 6])
  const lines = rewrittenPair.split('\n')
  // The line reported is the second 第5集, the one the author has to look at.
  expect(lines[restart!.startLine - 1]).toBe('第5集')
  expect(lines.indexOf('第5集') + 1).toBeLessThan(restart!.startLine)
  expect(restart!.chars).toBe(episodes([5, 6]).length + 1)
  expect(restart!.replaceable).toBe(true)
  expect(restart!.label).toBeUndefined()
})

test('an alternate ending is reported with the label the author wrote above it', () => {
  const [restart] = describeScriptSource(alternateEnding).restarts
  expect(restart!.label).toBe('【结局第二版本（不上船）】')
  expect([restart!.from, restart!.to]).toEqual([3, 4])
})

test('dropping a run takes its label with it and leaves the numbering clean', () => {
  const resolved = dropRestart(alternateEnding, 0)
  expect(resolved).toBe(`${episodes([1, 2, 3, 4])}\n`)
  expect(describeScriptSource(resolved).restarts).toHaveLength(0)
  expect(describeScriptSource(resolved).episodes).toBe(4)
})

test('replacing keeps the rewritten run and drops the take it replaces', () => {
  const resolved = replaceWithRestart(rewrittenPair, 0)
  const notice = describeScriptSource(resolved)
  expect(notice.restarts).toHaveLength(0)
  expect(notice.episodes).toBe(10)
  // The surviving run is the second one: it sits where the first take used to.
  expect(resolved).toBe(episodes([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]))
})

test('replacing an alternate ending also removes the label that introduced it', () => {
  expect(replaceWithRestart(alternateEnding, 0)).toBe(`${episodes([1, 2])}\n${episodes([3, 4])}`)
})

test('a run with no matching earlier take can only be dropped', () => {
  const [restart] = describeScriptSource(episodes([1, 2, 3, 2])).restarts
  expect(restart!.replaceable).toBe(false)
  expect(replaceWithRestart(episodes([1, 2, 3, 2]), 0)).toBe(episodes([1, 2, 3, 2]))
})

test('reference material kept out of the import is counted, not silently dropped', () => {
  const notice = describeScriptSource(`分集梗概\n第1集：参考。\n剧本正文\n${episodes([1, 2])}`)
  expect(notice.episodes).toBe(2)
  expect(notice.skippedLines).toBe(3)
})

test('a source with no screenplay body reports why it cannot be imported', () => {
  expect(describeScriptSource('分集梗概\n第1集：主角出门。\n第2集：主角回家。').blocked).toBe('reference_only')
})
