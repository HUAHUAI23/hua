import { expect, test } from 'bun:test'
import type { ScriptCurrentSectionContext, ScriptStepContextPacket } from '../capability/context-assembler'
import { assertSingleEpisodeOutput, episodeDeliveryContext, episodeReferences } from './episode-delivery'
import { normalizeStepMethodReference } from '../method-pack/adapt-reference'

const reference = (episode: number, step: number, docType = 'step_result', stage = 4): ScriptCurrentSectionContext => ({
  documentId: `${docType}-${episode}-${step}`, episodeNumber: episode, docType, sectionId: 'sec_body', content: '完整文本',
  source: { stage, step, checkpointId: 'checkpoint', documentId: `${docType}-${episode}-${step}`, version: 2, title: 'Reference', purpose: 'reference' },
})

test('each episode reads the references its batch chose for it, without the routing tag', () => {
  const tagged = (ref: ScriptCurrentSectionContext, forEpisodes?: number[]) => ({ ...ref, ...(forEpisodes ? { forEpisodes } : {}) })
  const refs = [tagged(reference(1, 1, 'synopsis_package', 1)), tagged(reference(3, 6, 'episode_screenplay'), [4, 5]),
    tagged(reference(4, 6, 'episode_beatsheet', 3), [4]), tagged(reference(5, 6, 'episode_beatsheet', 3), [4, 5]), tagged(reference(5, 2), [5])]
  const four = episodeReferences(refs, 4)!
  expect(four.map(ref => ref.documentId)).toEqual(['synopsis_package-1-1', 'episode_screenplay-3-6', 'episode_beatsheet-4-6', 'episode_beatsheet-5-6'])
  expect(four.some(ref => 'forEpisodes' in ref)).toBe(false)
  expect(episodeReferences(refs, 5)!.map(ref => ref.documentId)).toEqual(['synopsis_package-1-1', 'episode_screenplay-3-6', 'episode_beatsheet-5-6', 'step_result-5-2'])
  // A whole-work call reads everything the step selected.
  expect(episodeReferences(refs, undefined)).toHaveLength(refs.length)
  expect(episodeReferences(undefined, 4)).toBeUndefined()
})

test('later-episode material is framed as setup, never as this episode', () => {
  const packet = { volatile: { execution: { stage: 4 }, cursor: { from: 4, to: 4 } } } as ScriptStepContextPacket
  expect(episodeDeliveryContext(packet, 4, [reference(5, 6, 'episode_beatsheet', 3)], false).delivery?.instruction).toContain('不提前写出后续集的事件')
  expect(episodeDeliveryContext(packet, 4, [reference(3, 6, 'episode_screenplay')], false).delivery?.instruction).not.toContain('不提前写出')
})

test('a single target overrides the batch cursor and identifies the latest adopted draft for final delivery', () => {
  const packet = { volatile: { execution: { stage: 4 }, cursor: { from: 1, to: 5, totalEpisodes: 10 } } } as ScriptStepContextPacket
  const context = episodeDeliveryContext(packet, 3, [reference(3, 2), reference(2, 5), reference(3, 5)], true)
  expect(context.cursor).toEqual({ from: 3, to: 3, totalEpisodes: 10 })
  expect(context.delivery?.baseDocumentId).toBe('step_result-3-5')
  expect(context.delivery?.instruction).toContain('只交付第 3 集')
  expect(packet.volatile.cursor).toEqual({ from: 1, to: 5, totalEpisodes: 10 })
  const revised = episodeDeliveryContext({ ...packet, volatile: { ...packet.volatile,
    currentSections: [{ ...reference(3, 6, 'episode_screenplay'), content: 'Final manuscript with later author edits.' }] } }, 3, [reference(3, 5)], true)
  expect(revised.delivery?.baseDocumentId).toBe('episode_screenplay-3-6')
  expect(revised.delivery?.refinement).toContain('优先保留已做出的修改')
})

test('an intermediate step with text revises it in place; an empty one is written fresh', () => {
  const packet = { volatile: { execution: { stage: 3 }, cursor: { from: 6, to: 6 },
    currentSections: [{ ...reference(6, 2), content: '作者改过的第六集分析' }] } } as ScriptStepContextPacket
  const revised = episodeDeliveryContext(packet, 6, [], false)
  expect(revised.delivery?.baseDocumentId).toBe('step_result-6-2')
  expect(revised.delivery?.refinement).toContain('authorEdits')
  const fresh = episodeDeliveryContext({ ...packet, volatile: { ...packet.volatile, currentSections: [{ ...reference(6, 2), content: '' }] } }, 6, [], false)
  expect(fresh.delivery?.refinement).toBeUndefined()
  expect(episodeDeliveryContext(packet, 7, [], false, [{ episodeNumber: 6, content: '第六集草稿' }]).delivery?.instruction).toContain('siblingDrafts')
})

test('multi-episode manuscript headings are rejected without policing mentions or creative format', () => {
  for (const content of ['### 第1集细纲设计\n故事\n### 第2集细纲设计\n故事', '第一集\n正文\n第二集\n正文', '# Episode 2: Second']) {
    expect(() => assertSingleEpisodeOutput(content, 1)).toThrow('SCRIPT_EPISODE_OUTPUT_MISMATCH')
  }
  for (const content of ['第1集细纲设计\n承接第2集的伏笔。', '# 第 1 集：【开场】\n下一集设计说明：第2集揭晓。',
    '自由散文，无强制标题。', '> 第2集\n引用，不是交付第二集正文。', '```\n第二集\n```']) {
    expect(() => assertSingleEpisodeOutput(content, 1)).not.toThrow()
  }
  expect(() => assertSingleEpisodeOutput('第十二集\n正文', 12)).not.toThrow()
  expect(() => assertSingleEpisodeOutput('第1集\n第2集', undefined)).not.toThrow()
})

test('old app-wrapped M29 and M41 execution templates are adapted without editing custom methods', () => {
  const body = '当前步骤执行约定\n<original_method_reference>\nM29_标准分集细纲模板封装器\n1.模块定义与边界\n保留人物因果。\n红线约束:\n每次输出5集\n2.输入协议\n旧字段\n3.封装质检\n核对因果\n4.输出协议\n后续集数按上述完整结构重复输出\n</original_method_reference>'
  const adapted = normalizeStepMethodReference('M29', body)
  expect(adapted).toContain('保留人物因果')
  expect(adapted).toContain('核对因果')
  expect(adapted).not.toContain('输出5集')
  expect(adapted).not.toContain('旧字段')
  expect(adapted).not.toContain('后续集数')
  const legacy = '当前步骤执行约定\n<original_method_reference>M41 定稿剧本格式化输出器\n代词零残留清洗\n第二集\n2-1</original_method_reference>'
  expect(normalizeStepMethodReference('M41', legacy)).toContain('保留')
  expect(normalizeStepMethodReference('M41', legacy)).not.toContain('代词零残留清洗')
  expect(normalizeStepMethodReference('custom', body)).toBe(body)
  expect(normalizeStepMethodReference('M29', '作者自定义的方法，保留完整原文。')).toBe('作者自定义的方法，保留完整原文。')
})
