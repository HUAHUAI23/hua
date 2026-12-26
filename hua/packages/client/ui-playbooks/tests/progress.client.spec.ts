import { brandString } from '@deepseek-ai/dsh-brand'
import { newCanvasId, uuidv7 } from '@hua/ids'
import type { DocumentId } from '@hua/documents/types'
import type { RunView, ScriptView } from '@hua/playbooks/types'
import { expect, it, vi } from 'vitest'
import { episodeLabel, zh } from '../src/client/locales.ts'
import { clampPanelWidth, createPlaceStore, PANEL_WIDTH } from '../src/client/place.ts'
import { nextPosition, primaryAction, stepItems } from '../src/client/progress.ts'
import { at, STAGED_METHOD } from './workbench.client.ts'

function view(change: Partial<ScriptView>): ScriptView {
  const [planning, drafting] = STAGED_METHOD.stages
  const stage = { completed: 0, total: 1, redo: false, locked: false }
  return {
    focus: at.outline, method: STAGED_METHOD, episodes: [{ episode: 1, title: '一' }, { episode: 2, title: '二' }],
    checkpoints: [], changes: [], waiting: [], actions: ['estimate'], activeRun: null,
    stages: [
      { ...stage, stageId: planning!.id, resume: at.outline, steps: [{ position: at.outline, state: 'ready' }, { position: at.cast, state: 'waiting' }] },
      { ...stage, stageId: drafting!.id, resume: at.episode(1), steps: [{ position: at.episode(1), state: 'waiting' }] },
    ],
    ...change,
  } as Partial<ScriptView> as ScriptView
}
const running = (state: RunView['state'], position = at.outline) => ({ id: uuidv7(), position, state }) as Partial<RunView> as RunView
const done = (focus: ScriptView['focus'], actions: ScriptView['actions'] = ['estimate']) => {
  const base = view({ focus, actions })
  return { ...base, stages: base.stages.map(stage => ({
    ...stage, steps: stage.steps.map(step => ({ position: step.position.episode === null ? step.position : focus, state: 'done' as const })),
  })) }
}
const ready = { candidate: true, draftStale: false }

it('同一阶段内先写完全篇步骤，再逐集推进，最后进入下一阶段', () => {
  expect(nextPosition(view({}))).toEqual({ position: at.cast, sameStage: true })
  expect(nextPosition(view({ focus: at.cast }))).toEqual({ position: at.episode(1), sameStage: false })
  expect(nextPosition(view({ focus: at.episode(1) }))).toEqual({ position: at.episode(2), sameStage: true })
  expect(nextPosition(view({ focus: at.episode(2) }))).toBeUndefined()
})

it('步骤条把正在进行的写作叠加在已有进度上', () => {
  expect(stepItems(view({ activeRun: running('running') })).map(step => [step.no, step.title, step.status, step.current]))
    .toEqual([[1, '故事梗概', 'writing', true], [2, '人物设定', 'waiting', false]])
  expect(stepItems(view({ activeRun: running('awaiting_checkpoint') }), at.cast).map(step => [step.status, step.current]))
    .toEqual([['review', false], ['waiting', true]])
  expect(stepItems(view({ activeRun: running('unknown') }))[0]!.status).toBe('unknown')
})

it.each([
  ['可以开始', view({}), { kind: 'write', again: false }],
  ['另一步正在写', view({ activeRun: running('running', at.cast) }), { kind: 'locate', position: at.cast }],
  ['正在写', view({ activeRun: running('running') }), { kind: 'writing' }],
  ['结果不明', view({ activeRun: running('unknown') }), { kind: 'check' }],
  ['待确认', view({ activeRun: running('awaiting_checkpoint'), actions: ['adopt', 'reject'] }), { kind: 'confirm', next: at.cast }],
  ['阶段末步待确认', view({ focus: at.cast, activeRun: running('awaiting_checkpoint', at.cast), actions: ['adopt'] }), { kind: 'confirm', next: undefined }],
  ['候选稿依据已变化', view({ activeRun: running('awaiting_checkpoint'), actions: ['reject'] }), { kind: 'write', again: true }],
  ['手改未采用', view({ actions: ['estimate', 'amend'] }), { kind: 'amend' }],
  ['本步已完成', done(at.outline), { kind: 'next-step', position: at.cast }],
  ['阶段已完成', done(at.cast), { kind: 'next-stage', position: at.episode(1) }],
  ['全部完成', done(at.episode(2), ['handoff']), { kind: 'handoff' }],
  ['前面的步骤未完成', view({ focus: at.cast, actions: [], waiting: [at.outline] }), { kind: 'prerequisite', position: at.outline }],
  ['无事可做', view({ actions: [] }), { kind: 'none' }],
])('主操作只有一个：%s', (_, input, expected) => {
  expect(primaryAction(input, ready)).toEqual(expected)
})

it('候选稿未读到或手改稿依据过期时不能直接确认', () => {
  expect(primaryAction(view({ activeRun: running('awaiting_checkpoint'), actions: ['adopt'] }), { candidate: false, draftStale: false })).toEqual({ kind: 'candidate' })
  expect(primaryAction(view({ actions: ['amend'] }), { candidate: false, draftStale: true })).toEqual({ kind: 'sync' })
})

it('未命名的分集只显示集号', () => {
  const t = (key: keyof typeof zh) => zh[key]
  expect([{ episode: 1, title: '渡口' }, { episode: 2, title: '第 2 集' }, { episode: 3, title: '' }].map(item => episodeLabel(t, item)))
    .toEqual(['第 1 集 · 渡口', '第 2 集', '第 3 集'])
})

it('本机记录可往返，损坏或不可用时从空记录开始', () => {
  const values = new Map<string, string>()
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value) } }
  const change = {
    open: { canvasId: newCanvasId(), scriptId: brandString<ScriptView['id']>(uuidv7()), title: '雾港', position: at.episode(2) },
    panel: { width: 60, closed: true },
    drafts: { [brandString<DocumentId>(uuidv7())]: { base: 3, content: '未保存' } },
  }
  createPlaceStore(storage).write(change)
  expect(createPlaceStore(storage).read()).toEqual(change)

  const [key] = values.keys()
  values.set(key!, JSON.stringify({ open: { title: 1 }, panel: { width: 999, closed: false }, drafts: { a: 1 } }))
  expect(createPlaceStore(storage).read()).toEqual({ open: undefined, panel: { width: PANEL_WIDTH.max, closed: false }, drafts: {} })

  const report = vi.spyOn(console, 'error').mockImplementation(() => {})
  values.set(key!, '{')
  const broken = createPlaceStore({ getItem: storage.getItem, setItem: () => { throw new Error('quota') } })
  expect(broken.read()).toEqual({ panel: { width: PANEL_WIDTH.initial, closed: false }, drafts: {} })
  broken.write({ panel: change.panel })
  expect(broken.read().panel).toEqual(change.panel)
  expect(report).toHaveBeenCalledTimes(2)
  report.mockRestore()
  expect([10, 45.4, 90].map(clampPanelWidth)).toEqual([30, 45, 70])
})
