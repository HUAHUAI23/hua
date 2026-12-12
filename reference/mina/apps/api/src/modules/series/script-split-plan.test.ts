import { expect, test } from 'bun:test'
import { ScriptSplitPlanSchema } from '@mina/contracts/modules/series/script-batch'
import { hasScriptBody } from '@mina/contracts/modules/series/script-source'
import { assertSplitPlanContent, createSplitPlan, renumberSplitPlan, splitBatchEpisodes } from './script-split-plan'

const parts = ['# 第9集\r\n《夏末长信》\r\n第一集\r\n林岚：走。\r\n', '# 第10集\r\n第二集\r\n周见青：等。\r\n']
const content = parts.join('')
const plan = createSplitPlan({ source: content, content, sourceVersion: 1, bodyStart: 0, bodyEnd: content.length,
  segments: [{ sourceStart: 0, sourceEnd: parts[0]!.length, start: 0, end: parts[0]!.length, headingStart: 0 },
    { sourceStart: parts[0]!.length, sourceEnd: content.length, start: parts[0]!.length, end: content.length, headingStart: parts[0]!.length }] })

test('renumbering carries exact ranges across numeral width changes and preserves internal headings', () => {
  const renamed = renumberSplitPlan(content, plan, 10)
  expect(renamed.content).toBe(parts[0]!.replace('# 第9集', '# 第10集') + parts[1]!.replace('# 第10集', '# 第11集'))
  expect(renamed.plan.sourceHash).toBe(plan.sourceHash)
  expect(renamed.plan.segments[1]!.start).toBe(parts[0]!.length + 1)
  const batch = { document: { content: renamed.content, title: '夏末长信', version: 2 }, outline: [],
    summary: { splitPlan: renamed.plan, episodes: [{ episodeNumber: 10, title: '相遇', synopsis: '走。' }, { episodeNumber: 11, title: '等候', synopsis: '等。' }] } }
  const episodes = splitBatchEpisodes(batch as unknown as Parameters<typeof splitBatchEpisodes>[0])
  expect(episodes).toHaveLength(2)
  expect(episodes.map(episode => episode.scriptText).join('')).toBe(renamed.content)
  expect(episodes[0]!.scriptText).toContain('第一集')
})

test('edited content, gaps, overlaps, and title-only pseudoepisodes cannot be materialized', () => {
  expect(() => assertSplitPlanContent(content + '新增正文', plan)).toThrow()
  for (const start of [plan.segments[1]!.start - 1, plan.segments[1]!.start + 1]) {
    expect(ScriptSplitPlanSchema.safeParse({ ...plan, segments: [plan.segments[0], { ...plan.segments[1], start }] }).success).toBe(false)
  }
  expect(hasScriptBody('# 第1集 · 第 1 集\n\n《夏末长信》\n\n')).toBe(false)
  expect(hasScriptBody('第1集\n甲：走。')).toBe(true)
  expect(hasScriptBody('第1集\n门开了。')).toBe(true)
  const empty = '# 第1集\n《夏末长信》\n'
  const emptyPlan = createSplitPlan({ source: empty, content: empty, sourceVersion: 1, bodyStart: 0, bodyEnd: empty.length,
    segments: [{ sourceStart: 0, sourceEnd: empty.length, start: 0, end: empty.length, headingStart: 0 }] })
  expect(() => splitBatchEpisodes({ document: { content: empty, title: '夏末长信' }, summary: { episodes: [{ episodeNumber: 1, title: '标题' }], splitPlan: emptyPlan }, outline: [] } as unknown as Parameters<typeof splitBatchEpisodes>[0])).toThrow('only titles')
})
