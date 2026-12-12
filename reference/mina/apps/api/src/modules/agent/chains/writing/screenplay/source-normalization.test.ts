import { describe, expect, test } from 'bun:test'
import { EpisodeBreakdownEpisodeSchema } from '@mina/contracts/modules/series/episode'
import { ChatDocumentPartSchema } from '@mina/contracts/modules/chat'
import { sourceNormalization } from './source-normalization'
import { splitByEpisodeMarkers } from '../episode-breakdown/episode-markers'
import { normalizeBreakdown } from '../episode-breakdown/breakdown-rules'

const plan = (starts: number[]) => ({ storySummary: '二人交锋。', continuityNotes: ['雨尚未停'],
  episodes: starts.map(startLine => ({ startLine, title: '交锋', synopsis: '阿岚询问，对方沉默。' })),
})

describe('lossless screenplay normalization', () => {
  test('reference sections are retained by source version and excluded from the delivered episodes', () => {
    const reference = '分集梗概\r\n第1集：梗概。\r\n剧本正文\r\n'
    const body = '第1集\r\n甲：原话。\r\n'
    const source = reference + body + '附录\r\n参考资料。'
    const normalization = sourceNormalization(source, 1, { sourceVersion: 3 })
    const result = normalization.parse('```json\n' + JSON.stringify(plan([4])) + '\n```')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.script).toBe(body)
    expect(result.value.summary.sourceLayout).toEqual({ sourceVersion: 3, bodyStart: reference.length,
      bodyEnd: reference.length + body.length, sourceLength: source.length })
    const modelInput = JSON.parse(normalization.sourceMessage)
    expect(modelInput.sourceLines[0].line).toBe(4)
    expect(modelInput.sourceLines.map((line: { text: string }) => line.text).join('\n')).not.toContain('梗概。')
  })

  test('impossible sources fail before requesting a model', () => {
    expect(() => sourceNormalization('分集梗概\n第1集：没有正文。', 1)).toThrow()
    expect(() => sourceNormalization('剧本正文\n第1集\n△原文。\n附录\n参考。\n剧本正文\n第1集\n△又一份。', 1)).toThrow()
    expect(() => sourceNormalization('第1集\n甲：原话。\n第2集\n乙：原话。', 10_000)).toThrow()
  })

  test('a second take of an episode imports as the episode that follows it', () => {
    // The author wrote 第1集 twice. Numbering is positional, so the repeat is
    // carried rather than refused, and only its heading line is realigned.
    const source = '第1集\n△原文。\n第1集\n△另一份原文。'
    const result = sourceNormalization(source, 1).parse(JSON.stringify(plan([1, 3])))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.script).toBe('第1集\n△原文。\n第2集\n△另一份原文。')
    expect(result.value.script.split('\n').filter(line => !/^第\d+集$/.test(line)))
      .toEqual(source.split('\n').filter(line => !/^第\d+集$/.test(line)))
    expect(result.value.summary.episodes.map(episode => episode.episodeNumber)).toEqual([1, 2])
  })

  test('preserves a marked source byte-for-byte through normalization and episode schema parsing', () => {
    const source = '\r\n《雨》\r\n第6集 原标题\r\n△阿岚走到门边。\r\n阿岚（压低声音）：别走……等我！\r\n\r\n第7集\r\n阿岚（OS，内心）：他没听见。\r\n▲昨夜的门口。\r\n  '
    const result = sourceNormalization(source, 6).parse(JSON.stringify(plan([3, 7])))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.script).toBe(source)
    const document = ChatDocumentPartSchema.parse({ type: 'document', protocol: 'markdown', text: result.value.script })
    expect(document.text).toBe(source)
    const episodes = normalizeBreakdown(splitByEpisodeMarkers(document.text), { startingEpisodeNumber: 6 })
      .map(episode => EpisodeBreakdownEpisodeSchema.parse(episode))
    expect(episodes.map(episode => episode.scriptText).join('')).toBe(source)
    expect(episodes.map(episode => episode.episodeNumber)).toEqual([6, 7])
  })

  test('only inserts headings for an unmarked source, including repeated action lines and punctuation', () => {
    const source = '△门开了。\n甲：不是，不是我。\n△门开了。\n乙（VO）：我记得。\n'
    const result = sourceNormalization(source, 11).parse(JSON.stringify(plan([1, 3])))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.script).toBe('第11集\n△门开了。\n甲：不是，不是我。\n第12集\n△门开了。\n乙（VO）：我记得。\n')
    expect(result.value.script.replace(/^第\d+集\n/gm, '')).toBe(source)
  })

  test('numbering alignment changes only episode headings in appended batches', () => {
    const source = '序言\n## 第一集：出门\n△门开了。\n甲：走。\nEP2 Return\n甲：回来了。'
    const result = sourceNormalization(source, 11).parse(JSON.stringify(plan([2, 5])))
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.value.script).toBe('序言\n第11集 出门\n△门开了。\n甲：走。\n第12集 Return\n甲：回来了。')
  })

  test('rejects attempted model rewrites, missing preambles, invalid cuts and reordered cuts', () => {
    const parse = sourceNormalization('剧名\n甲：去。\n\n乙：不。', 1).parse
    for (const starts of [[2], [1, 1], [1, 9], [1, 3], [4, 2]]) {
      expect(parse(JSON.stringify(plan(starts))).ok).toBe(false)
    }
    expect(parse(JSON.stringify({ ...plan([1]), script: '甲：留下。' })).ok).toBe(false)
  })

  test('never merges or re-splits existing boundaries, including a single marked episode', () => {
    const single = sourceNormalization('第1集\n甲：走。\n乙：不。', 1)
    expect(single.parse(JSON.stringify(plan([1, 3]))).ok).toBe(false)
    const multiple = sourceNormalization('第1集\n甲：走。\n第2集\n乙：不。', 1)
    expect(multiple.parse(JSON.stringify(plan([1]))).ok).toBe(false)
    expect(multiple.parse(JSON.stringify(plan([1, 4]))).ok).toBe(false)
  })
})

test('explicit scene-based rules may replace existing episode headings while keeping every narrative line', () => {
  const source = '第1集\n1-1 学校 日 外\n甲：原话。\n1-2 家中 夜 内\n△她拿起信。\n第2集\n2-1 门口 夜 外\n乙：别走。'
  const normalized = sourceNormalization(source, 4, { preserveEpisodeBoundaries: false })
  const parsed = normalized.parse(JSON.stringify({ storySummary: '三场戏', continuityNotes: [], episodes: [
    { startLine: 2, title: '校园', synopsis: '见面' }, { startLine: 4, title: '家中', synopsis: '读信' }, { startLine: 7, title: '门口', synopsis: '告别' },
  ] }))
  expect(parsed.ok).toBe(true)
  if (!parsed.ok) return
  expect(parsed.value.script).toBe('第4集\n1-1 学校 日 外\n甲：原话。\n第5集\n1-2 家中 夜 内\n△她拿起信。\n第6集\n2-1 门口 夜 外\n乙：别走。')
  expect(parsed.value.summary.episodes).toHaveLength(3)
})
