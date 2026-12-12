import { expect, test } from 'bun:test'
import { analyzeScriptSource, findEpisodeMarkers, splitByEpisodeMarkers, splitMarkedScriptForBatches } from '../src/modules/series/script-source'

const body = (count: number) => episodes(Array.from({ length: count }, (_, index) => index + 1))
/** The shape a writer actually hands over: numbered episodes, scene slug, action, dialogue. */
const episodes = (numbers: number[]) => numbers.map(number =>
  `第${number}集\r\n${number}-1 日/外 山门\r\n△门开了。\r\n甲：原话。\r\n`).join('\r\n')

test('103 synopsis headings and 104 screenplay headings represent 104 episodes', () => {
  const reference = '剧名\r\n四．分集梗概\r\n' + Array.from({ length: 103 }, (_, index) =>
    `第${index + 1}集：这一集发生的剧情与人物变化的详细梗概。\r\n`).join('') + '五．剧本正文\r\n'
  const screenplay = body(104), appendix = '\r\n附录\r\n原始参考资料。\r\n'
  const source = reference + screenplay + appendix
  const result = analyzeScriptSource(source)
  expect(result.issue).toBeUndefined()
  expect(result.markers).toHaveLength(104)
  expect(result.markers[0]!.start).toBe(reference.length)
  expect(splitByEpisodeMarkers(source).map(episode => episode.scriptText).join('')).toBe(screenplay + '\r\n')
  expect(source.slice(0, result.bodyStart) + source.slice(result.bodyStart, result.bodyEnd) + source.slice(result.bodyEnd)).toBe(source)
  expect(result.bodyEnd).toBe(source.indexOf('附录'))
})

test('an omitted body section title can be disambiguated using a numbering restart and scene/action evidence', () => {
  const synopsis = '目录\n第1集：这是第一集非常详细的人物剧情梗概。\n第2集：这是第二集非常详细的人物剧情梗概。\n'
  expect(findEpisodeMarkers(synopsis + body(2)).map(marker => marker.episodeNumber)).toEqual([1, 2])
  expect(splitByEpisodeMarkers(synopsis + body(2)).map(item => item.scriptText).join('')).toBe(body(2))
})

test('a contents list followed by dialogue-only episodes is not counted twice', () => {
  const source = '目录\n第1集 相遇\n第2集 重逢\n\n第1集\n甲：你好。\n第2集\n乙：好久不见。'
  const result = analyzeScriptSource(source)
  expect(result.issue).toBeUndefined()
  expect(result.markers.map(marker => marker.episodeNumber)).toEqual([1, 2])
  expect(source.slice(result.bodyStart)).toBe('第1集\n甲：你好。\n第2集\n乙：好久不见。')
})

test('a source carrying no screenplay body cannot be imported', () => {
  expect(analyzeScriptSource('分集梗概\n第1集：主角出门。\n第2集：主角回家。').issue).toBe('reference_only')
})

test('a rewritten run of episodes is reported as a restart rather than rejected', () => {
  // 1-10 稻谷: episodes 5 and 6 are written twice, and the script then carries on at 7.
  const source = episodes([1, 2, 3, 4, 5, 6, 5, 6, 7, 8, 9, 10])
  const result = analyzeScriptSource(source)
  expect(result.issue).toBeUndefined()
  expect(result.markers).toHaveLength(12)
  expect(result.restarts).toHaveLength(1)
  const [restart] = result.restarts
  expect([restart!.from, restart!.to]).toEqual([5, 6])
  expect(source.slice(restart!.start, restart!.end)).toBe(episodes([5, 6]) + '\r\n')
  // The earlier take covers exactly the same episodes, so it can be replaced whole.
  expect(source.slice(restart!.previous!.start, restart!.previous!.end)).toBe(episodes([5, 6]) + '\r\n')
})

test('an alternate ending under its own label is a restart that reaches the end of the body', () => {
  // 家父镇北王: a second version of the last five episodes, introduced by a bracketed label.
  const source = episodes([1, 2, 3, 4]) + '\r\n【结局第二版本（不上船）】\r\n' + episodes([3, 4])
  const result = analyzeScriptSource(source)
  expect(result.issue).toBeUndefined()
  expect(result.markers.map(marker => marker.episodeNumber)).toEqual([1, 2, 3, 4, 3, 4])
  expect(result.restarts).toHaveLength(1)
  expect(source.slice(result.restarts[0]!.start)).toBe(episodes([3, 4]))
})

test('a restart whose earlier take covers other episodes offers nothing to replace', () => {
  const [restart] = analyzeScriptSource(episodes([1, 2, 3, 2])).restarts
  expect([restart!.from, restart!.to]).toEqual([2, 2])
  expect(restart!.previous).toBeUndefined()
})

test('a length-driven cut steps over a repeated run instead of splitting it in half', () => {
  const source = episodes([1, 2, 3, 2, 3])
  const batches = splitMarkedScriptForBatches(source, 10)
  expect(batches.join('')).toBe(source)
  expect(batches.map(batch => findEpisodeMarkers(batch).map(marker => marker.episodeNumber)))
    .toEqual([[1], [2], [3], [2, 3]])
})

test('normal screenplay preambles and fullwidth or large Chinese episode numbers remain exact', () => {
  const source = '剧名\r\n序言\r\n第９９集\r\n甲：原话。\r\n第一百集\r\n乙：原话。\r\n第一百零四集\r\n△原文。'
  expect(findEpisodeMarkers(source).map(marker => marker.episodeNumber)).toEqual([99, 100, 104])
  expect(splitByEpisodeMarkers(source).map(item => item.scriptText).join('')).toBe(source)
  expect(findEpisodeMarkers('第1集的内容正在讨论。\n他说这是第2集。')).toHaveLength(0)
})

test('batches cap episode counts even for very short episodes and preserve every source byte', () => {
  const source = '分集梗概\n第1集：参考。\n剧本正文\n' + body(405)
  const batches = splitMarkedScriptForBatches(source, 500_000)
  expect(batches.map(batch => findEpisodeMarkers(batch).length)).toEqual([200, 200, 5])
  expect(batches.join('')).toBe(source)
})

test('a long marked episode is kept whole and reference material is not made into a separate batch', () => {
  const source = '分集梗概\n第1集：参考。\n剧本正文\n第1集\n' + '△原文。\n'.repeat(10_000) + '\n第2集\n甲：保留。'
  const batches = splitMarkedScriptForBatches(source)
  expect(batches).toHaveLength(2)
  expect(findEpisodeMarkers(batches[0]!)).toHaveLength(1)
  expect(batches.join('')).toBe(source)
})
