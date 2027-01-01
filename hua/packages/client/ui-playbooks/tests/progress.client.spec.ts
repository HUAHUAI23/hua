import { brandString } from '@deepseek-ai/dsh-brand'
import { uuidv7 } from '@hua/ids'
import type { DocumentId } from '@hua/documents/types'
import type { FollowingStep, RunView, ScriptView } from '@hua/playbooks/types'
import { expect, it, vi } from 'vitest'
import { en, episodeLabel, zh } from '../src/client/locales.ts'
import { clampPanelWidth, createPlaceStore, PANEL_WIDTH } from '../src/client/place.ts'
import { recoverWriting, rememberWriting } from '../src/client/WritingPresentation.tsx'
import { primaryAction, stepItems } from '../src/client/progress.ts'
import { at, STAGED_METHOD } from './workbench.client.ts'

const next = (position: FollowingStep['position'], missing: FollowingStep['missing'] = null): FollowingStep => ({ position, missing, writable: !missing })

function view(change: Partial<ScriptView>): ScriptView {
  const [planning, drafting] = STAGED_METHOD.stages
  const stage = { completed: 0, total: 1, redo: false, locked: false }
  return {
    focus: at.outline, following: next(at.cast), method: STAGED_METHOD, episodes: [{ episode: 1, title: '一' }, { episode: 2, title: '二' }],
    checkpoints: [], changes: [], waiting: [], actions: ['estimate'], activeRun: null,
    stages: [
      { ...stage, stageId: planning!.id, resume: at.outline, steps: [{ position: at.outline, state: 'ready' }, { position: at.cast, state: 'waiting' }] },
      { ...stage, stageId: drafting!.id, resume: at.episode(1), steps: [{ position: at.episode(1), state: 'waiting' }] },
    ],
    ...change,
  } as Partial<ScriptView> as ScriptView
}
const running = (state: RunView['state'], position: RunView['position'] = at.outline) => ({ id: uuidv7(), position, state }) as Partial<RunView> as RunView
const done = (focus: ScriptView['focus'], following: ScriptView['following'], actions: ScriptView['actions'] = ['estimate']) => {
  const base = view({ focus, following, actions })
  return { ...base, stages: base.stages.map(stage => ({
    ...stage, steps: stage.steps.map(step => ({ position: step.position.episode === null ? step.position : focus, state: 'done' as const })),
  })) }
}
const ready = { candidate: true, draftStale: false }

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
  ['待确认', view({ activeRun: running('awaiting_checkpoint'), actions: ['adopt', 'reject'] }), { kind: 'confirm', following: next(at.cast) }],
  ['阶段末步待确认', view({ focus: at.cast, following: null, activeRun: running('awaiting_checkpoint', at.cast), actions: ['adopt'] }), { kind: 'confirm', following: null }],
  ['候选稿依据已变化', view({ activeRun: running('awaiting_checkpoint'), actions: ['reject'] }), { kind: 'write', again: true }],
  ['手改未采用', view({ actions: ['estimate', 'amend'] }), { kind: 'amend' }],
  ['本步已完成', done(at.outline, next(at.cast)), { kind: 'next-step', position: at.cast }],
  ['下一集缺前置稿', done(at.episode(1), next(at.episode(2), at.cast)), { kind: 'prerequisite', position: at.cast }],
  ['阶段已完成', done(at.cast, null), { kind: 'next-stage', position: at.episode(1) }],
  ['全部完成', done(at.episode(2), null, ['handoff']), { kind: 'handoff' }],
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
  expect(episodeLabel(t, { episode: 1, title: 'Episode 1' })).toBe('第 1 集')
  expect(episodeLabel(key => en[key], { episode: 1, title: '第 1 集' })).toBe('Ep 1')
})

it('本机记录可往返，损坏或不可用时从空记录开始', () => {
  const values = new Map<string, string>()
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value) } }
  const change = {
    open: { scriptId: brandString<ScriptView['id']>(uuidv7()), title: '雾港', position: at.episode(2) },
    panel: { width: 60, closed: { first: 'run', second: '' } },
    drafts: { [brandString<DocumentId>(uuidv7())]: { base: 3, content: '未保存' } },
  }
  createPlaceStore(storage).write(change)
  expect(createPlaceStore(storage).read()).toEqual(change)

  for (const selectionHintSeen of [true, false]) {
    createPlaceStore(storage).write({ selectionHintSeen })
    expect(createPlaceStore(storage).read()).toEqual({ ...change, selectionHintSeen })
  }

  const [key] = values.keys()
  values.set(key!, JSON.stringify({ open: { title: 1 }, selectionHintSeen: 'true', panel: { width: 999, closed: { bad: false } }, drafts: { a: 1 } }))
  expect(createPlaceStore(storage).read()).toEqual({ open: undefined, panel: { width: PANEL_WIDTH.max, closed: {} }, drafts: {} })

  const report = vi.spyOn(console, 'error').mockImplementation(() => {})
  values.set(key!, '{')
  const broken = createPlaceStore({ getItem: storage.getItem, setItem: () => { throw new Error('quota') } })
  expect(broken.read()).toEqual({ panel: { width: PANEL_WIDTH.initial, closed: {} }, drafts: {} })
  broken.write({ panel: change.panel })
  expect(broken.read().panel).toEqual(change.panel)
  expect(report).toHaveBeenCalledTimes(2)
  report.mockRestore()
  expect([10, 45.4, 90].map(clampPanelWidth)).toEqual([30, 45, 70])
})

it('写完后按原轮次和永久集键恢复变更，重连补齐离开时写好的稿件且不覆盖原轮次', () => {
  let raw: string | null = null
  const storage = { getItem: () => raw, setItem: (_key: string, value: string) => { raw = value } }
  const place = createPlaceStore(storage)
  const scriptId = brandString<ScriptView['id']>(uuidv7())
  const position = at.episode(2)
  const chainRunId = brandString<NonNullable<RunView['chainRunId']>>(uuidv7())
  const prior = brandString<NonNullable<RunView['chainRunId']>>(uuidv7())
  const priorView = view({ id: scriptId, focus: position, episodeKeys: [4, 7], activeRun: {
    ...running('awaiting_checkpoint', position), scriptId, chainRunId: prior,
  } })
  const run = { scriptId, position, chainRunId }
  rememberWriting(place, { ...run, state: 'running' }, priorView, 1)
  expect(place.read().writingSteps?.[chainRunId]?.turn).toBeUndefined()
  rememberWriting(place, { ...run, state: 'awaiting_checkpoint' }, priorView, 3)
  rememberWriting(place, { ...run, state: 'adopted' }, { ...priorView, episodeKeys: [7, 8] }, 4)
  const history = { ...priorView, writingHistory: [
    { ...position, chainRunId: prior, episodeKey: 4 }, { ...position, chainRunId, episodeKey: 7 },
  ] }
  rememberWriting(place, { ...run, chainRunId: prior, state: 'running' }, priorView, 3)
  recoverWriting(place, history, 5)
  recoverWriting(place, history, 6)
  const selectionResults = { 'a:3': { version: 2, status: 'applied' }, 'b:3': { version: 3, status: 'discarded' } } as const
  place.write({ selectionResults })
  const restored = createPlaceStore(storage).read()
  expect(restored.writingSteps?.[chainRunId]).toEqual({ ...run.position, scriptId, episode: 7, turn: 3 })
  expect(restored.writingSteps?.[prior]).toEqual({ ...position, scriptId, episode: 4, turn: 5 })
  expect(restored.selectionResults).toEqual(selectionResults)
})
