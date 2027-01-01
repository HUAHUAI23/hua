/** 将 PLY-0 的样本映射到已发布的方法类型。 */
import { readFileSync } from 'node:fs'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createFakeDocuments } from '@hua/documents'
import { newCanvasId, newProjectId } from '@hua/ids'
import type { MethodDefinition, MethodId, Position, QuoteId, RequestId, RunId, ScriptId, StageId, StepId } from '@hua/playbooks'
import { describe, expect, it } from 'vitest'
import { expand, locate, validateMethod } from '../src/positions.ts'
import { ScriptState } from '../src/script.ts'
import { definition } from './fixture-method.ts'
import type { FixturePosition, ProgressionFixtureSet } from './fixtures/schema.ts'

const fixtures = JSON.parse(readFileSync(new URL('./fixtures/progression.fixtures.json', import.meta.url), 'utf8')) as ProgressionFixtureSet
const stage = brandString<StageId>
const step = brandString<StepId>

describe('内存工作台的方法和位置', () => {
  it.each(fixtures.methodValidationCases)('$id', ({ method, expectedValid, expectedErrorCode }) => {
    const publish = () => { validateMethod(definition(method)) }
    if (expectedValid) expect(publish).not.toThrow()
    else expect(publish).toThrow(expect.objectContaining({ code: expectedErrorCode }))
  })

  it.each(fixtures.cases)('$id 展开全剧准备和连续分集，输入只能引用已有位置', ({ method, episodes }) => {
    const snapshot = definition(method)
    validateMethod(snapshot)
    const slots = expand(snapshot, episodes)
    const positions = method.stages.flatMap(s => s.steps.flatMap(item =>
      item.scope === 'series' ? [item.id] : episodes.map(() => item.id)))
    expect(slots.map(s => s.position.stepId).sort()).toEqual(positions.sort())
    for (const [index, slot] of slots.entries()) {
      for (const input of slot.inputs) expect(slots.slice(0, index)).toContain(input)
    }
  })

  for (const { id, method, episodes, expectedBatches } of fixtures.cases) {
    if (!expectedBatches) continue
    it(`${id} 首批含准备步骤，各集从 resumeStep 开始且末批不越界`, () => {
      const slots = expand(definition(method), episodes)
      const { steps, episodic } = method.stages[0]!
      const resume = steps.findIndex(item => item.id === episodic?.resumeStep)
      expect(slots.map(({ position, batch }) => [position.stepId, position.episode, batch])).toEqual([
        ...steps.slice(0, resume).map(item => [item.id, null, expectedBatches[0]]),
        ...episodes.flatMap(({ episode }) => steps.slice(resume).map(item =>
          [item.id, episode, expectedBatches.find(batch => episode >= batch.from && episode <= batch.to)])),
      ])
    })
  }

  const scenarios = fixtures.cases.flatMap(({ method, episodes, observations }) =>
    observations.map(observation => ({ method, episodes, ...observation })))

  it.each(scenarios)('$label 按有效采纳稿计算批次、焦点和实际输入', scenario => {
    const { method, episodes, adopted, focusPosition, expectedNextPosition, expectedBatch, expectedStageCompleted,
      expectedContinuityEpisodes, expectedWaiting, expectedPreservedAdoptedVersion } = scenario
    const scope = { kind: 'canvas', id: newCanvasId() } as const
    const id = brandString<MethodId>(method.id)
    const docs = createFakeDocuments()
    const base = { title: method.name, content: '', author: 'person' } as const
    const source = { documentId: docs.create(scope, { ...base, kind: 'text' }).id, version: 1 }
    const work = new ScriptState(
      { ...definition(method), id, scope, stageCount: method.stages.length, updatedAt: 0 },
      { methodId: id, title: method.name, source, episodes }, docs, brandString<ScriptId>('work'), 1, 0,
    )
    const slotAt = ({ stageId, stepId, episode }: FixturePosition) =>
      locate(work.slots, { stageId: stage(stageId), stepId: step(stepId), episode })
    for (const record of adopted) {
      const documentId = docs.create(scope, { ...base, kind: 'script' }).id
      for (let v = 1; v < record.version; v++) docs.save(documentId, '', { expectedVersion: v, author: 'person' })
      work.append(slotAt(record.position), { documentId, version: record.version }, [], brandString<RunId>(record.documentId))
    }

    for (const candidate of scenario.pending ?? []) {
      const slot = slotAt(candidate.position)
      const { materials, intent } = work.prepare(slot)
      if (candidate.decision === 'rejected') continue
      const quoteId = brandString<QuoteId>(candidate.runId)
      work.active = {
        view: {
          id: brandString<RunId>(candidate.runId), position: slot.position, state: 'awaiting_checkpoint',
          scriptId: work.id, requestId: brandString<RequestId>(candidate.runId), quoteId,
        },
        quote: {
          materials, target: intent.target,
        },
      }
    }

    const view = work.view()
    const complete = view.progress.completed === view.progress.total
    expect(complete ? null : view.focus).toEqual(expectedNextPosition)
    if (expectedBatch !== undefined) expect(view.stages[0]?.batch).toEqual(expectedBatch)
    if (expectedStageCompleted !== undefined) expect(complete).toBe(expectedStageCompleted)

    const target = focusPosition ? slotAt(focusPosition) : locate(work.slots, view.focus)
    const focused = work.view(target.position)
    if (expectedWaiting) {
      expect(focused.waiting).toEqual(expectedWaiting.map(item => item.requiredPosition))
      if (expectedWaiting.length) {
        expect(focused.actions).not.toContain('estimate')
        expect(() => work.prepare(target)).toThrow(expect.objectContaining({ code: 'HUA_PLY_MISSING_INPUT' }))
      }
    }
    if (!focused.waiting.length && target.definition.context.some(ref => ref.kind === 'follows_delivery')) {
      const follows = method.stages.find(item => item.id === target.position.stageId)?.episodic?.follows
      const delivery = method.stages.find(item => item.id === follows)?.steps.at(-1)
      const upstream = work.materials(target).filter(item => item.position?.stageId === follows)
      expect(upstream.map(item => item.position)).toEqual([
        { stageId: follows, stepId: delivery?.id, episode: target.position.episode },
      ])
    }
    if (expectedContinuityEpisodes) {
      const { materials } = work.prepare(target)
      expect(materials.flatMap(({ position }) =>
        position?.stageId === target.position.stageId && position.episode !== null ? [position.episode] : []))
        .toEqual(expectedContinuityEpisodes)
    }
    if (expectedPreservedAdoptedVersion !== undefined) {
      expect(work.handoff(target.position.episode).version).toBe(expectedPreservedAdoptedVersion)
      expect(work.prepare(target).intent.target).toMatchObject({
        kind: 'save', documentId: focused.checkpoints.at(-1)?.documentId, expectedVersion: expectedPreservedAdoptedVersion,
      })
    }
  })

  it('无 follows 时每集从前一阶段或本阶段的全剧准备开始，集内仍按步骤推进', () => {
    const episodes = [{ episode: 1, title: '上' }, { episode: 2, title: '下' }]
    const episodic = { batchSize: 2, continuity: 0 }
    const beat = { id: step('beat'), title: '大纲', scope: 'episode', instruction: '写大纲', context: [] } as const
    const prep = { ...beat, id: step('prep'), scope: 'series' } as const
    const draft = { ...beat, id: step('draft') }
    const polish = { ...beat, id: step('polish') }
    const stageId = stage('screenplay')
    for (const withPrep of [false, true]) {
      const method: MethodDefinition = {
        name: '分集', language: 'zh-Hans', formatVersion: 1, delivery: { stageId, stepId: polish.id },
        stages: [
          { id: stage('outline'), title: '大纲', episodic: { ...episodic, resumeStep: beat.id }, steps: [beat] },
          { id: stageId, title: '剧本', episodic: { ...episodic, resumeStep: draft.id },
            steps: withPrep ? [prep, draft, polish] : [draft, polish] },
        ],
      }
      const slots = expand(method, episodes)
      const previous = slots.slice(0, episodes.length)
      const prepared = withPrep ? locate(slots, { stageId, stepId: prep.id, episode: null }) : undefined
      if (prepared) expect(prepared.required).toEqual(previous)
      for (const { episode } of episodes) {
        const first = locate(slots, { stageId, stepId: draft.id, episode })
        const last = locate(slots, { stageId, stepId: polish.id, episode })
        expect(first.required).toEqual(prepared ? [prepared] : previous)
        expect(last.required).toEqual([first])
        expect(first.inputs).toEqual([])
      }
    }
  })

  it('阶段进度列出所选分集各步骤，并区分手改待确认、依据变化和前置未完成', () => {
    const docs = createFakeDocuments()
    const scope = { kind: 'project', id: newProjectId() } as const
    const [outline, drafts] = [stage('outline'), stage('drafts')]
    const [idea, plan, draft] = [step('idea'), step('plan'), step('draft')]
    const text = { instruction: '写', context: [] }
    const method: MethodDefinition = {
      name: '分集', language: 'zh-Hans', formatVersion: 1, delivery: { stageId: drafts, stepId: draft },
      stages: [
        { id: outline, title: '大纲', steps: [
          { ...text, id: idea, title: '构思', scope: 'series' },
          { ...text, id: plan, title: '提纲', scope: 'series', context: [{ kind: 'step', stageId: outline, stepId: idea }] },
        ] },
        { id: drafts, title: '正文', episodic: { batchSize: 2, continuity: 0, resumeStep: draft }, steps: [
          { ...text, id: draft, title: '初稿', scope: 'episode' },
        ] },
      ],
    }
    const id = brandString<MethodId>('method')
    const source = { documentId: docs.create(scope, { title: '原文', kind: 'text', content: '', author: 'person' }).id, version: 1 }
    const work = new ScriptState(
      { ...method, id, scope, stageCount: 2, updatedAt: 0 },
      { methodId: id, title: '雨夜', source, episodes: [{ episode: 1, title: '上' }, { episode: 2, title: '下' }] },
      docs, brandString<ScriptId>('work'), 1, 0,
    )
    const adopt = (position: Position, version = 1) => {
      const slot = locate(work.slots, position)
      const inputs = work.materials(slot)
      const refs = inputs.map(({ documentId, version }) => ({ documentId, version }))
      const saved = slot.history.at(-1)
      const documentId = saved?.documentId
        ?? docs.create(scope, { title: '稿件', kind: 'script', content: '', author: 'person', basisRefs: refs }).id
      if (saved) docs.save(documentId, '改', { expectedVersion: saved.version, author: 'person', basisRefs: refs })
      work.append(slot, { documentId, version }, inputs)
      return documentId
    }
    const states = (position?: Position) => work.view(position).stages.map(item => item.steps.map(({ state }) => state))
    const [first, second] = [{ stageId: outline, stepId: idea, episode: null }, { stageId: outline, stepId: plan, episode: null }]
    const episode = (n: number) => ({ stageId: drafts, stepId: draft, episode: n })

    expect(states()).toEqual([['ready', 'waiting'], ['waiting']])
    expect(work.view().stages.map(item => item.locked)).toEqual([false, true])
    const ideaDoc = adopt(first)
    adopt(second)
    adopt(episode(1))
    expect(work.view().stages.map(item => item.resume)).toEqual([second, episode(2)])
    expect(states(episode(1))).toEqual([['done', 'done'], ['done']])
    expect(states(episode(2))).toEqual([['done', 'done'], ['ready']])

    docs.save(ideaDoc, '手改', { expectedVersion: 1, author: 'person' })
    expect(states(episode(1))).toEqual([['edited', 'done'], ['done']])
    expect(work.view(second).references).toMatchObject([{ documentId: ideaDoc, version: 1, pendingVersion: 2 }])
    work.amend({ ...first, scriptId: work.id, expectedRevision: work.revision }, { documentId: ideaDoc, version: 2 })
    expect(states(episode(1))).toEqual([['done', 'redo'], ['done']])
    expect(work.view().stages.map(item => item.redo)).toEqual([true, false])
  })

  it('下一步缺前置稿时指出最早要补的位置，全部完成后焦点与步骤同集', () => {
    const docs = createFakeDocuments()
    const scope = { kind: 'project', id: newProjectId() } as const
    const [plans, drafts] = [stage('plans'), stage('drafts')]
    const [beat, polish, draft] = [step('beat'), step('polish'), step('draft')]
    const text = { instruction: '写', context: [], scope: 'episode' } as const
    const batch = { batchSize: 2, continuity: 0 }
    const method: MethodDefinition = {
      name: '分集', language: 'zh-Hans', formatVersion: 1, delivery: { stageId: drafts, stepId: draft },
      stages: [
        { id: plans, title: '细纲', episodic: { ...batch, resumeStep: beat }, steps: [
          { ...text, id: beat, title: '场次' }, { ...text, id: polish, title: '定稿' },
        ] },
        { id: drafts, title: '正文', episodic: { ...batch, resumeStep: draft, follows: plans }, steps: [
          { ...text, id: draft, title: '正文', context: [{ kind: 'follows_delivery', stageId: plans }] },
        ] },
      ],
    }
    const id = brandString<MethodId>('method')
    const source = { documentId: docs.create(scope, { title: '原文', kind: 'text', content: '', author: 'person' }).id, version: 1 }
    const work = new ScriptState(
      { ...method, id, scope, stageCount: 2, updatedAt: 0 },
      { methodId: id, title: '雨夜', source, episodes: [{ episode: 1, title: '上' }, { episode: 2, title: '下' }] },
      docs, brandString<ScriptId>('work'), 1, 0,
    )
    const adopt = (position: Position) => {
      const slot = locate(work.slots, position)
      const inputs = work.materials(slot)
      const basisRefs = inputs.map(({ documentId, version }) => ({ documentId, version }))
      const documentId = docs.create(scope, { title: '稿件', kind: 'script', content: '', author: 'person', basisRefs }).id
      work.append(slot, { documentId, version: 1 }, inputs)
      return documentId
    }
    const at = (stepId: StepId, episode: number): Position => ({ stageId: stepId === draft ? drafts : plans, stepId, episode })

    // 所选位置本身视为已采纳，写作前即可判断能否接着写。
    expect(work.view(at(beat, 1)).following).toEqual({ position: at(polish, 1), missing: null, writable: true })
    adopt(at(beat, 1))
    adopt(at(polish, 1))
    expect(work.view(at(draft, 1)).following).toEqual({ position: at(draft, 2), missing: at(beat, 2), writable: false })
    adopt(at(draft, 1))
    adopt(at(beat, 2))
    expect(work.view(at(draft, 1)).following).toEqual({ position: at(draft, 2), missing: at(polish, 2), writable: false })
    expect(() => work.prepare(locate(work.slots, at(draft, 2)))).toThrow(expect.objectContaining({ code: 'HUA_PLY_MISSING_INPUT' }))
    const plan = adopt(at(polish, 2))
    expect(work.view(at(draft, 1)).following).toEqual({ position: at(draft, 2), missing: null, writable: true })
    expect(work.view(at(draft, 2)).following).toBeNull()
    adopt(at(draft, 2))
    expect(work.view(at(draft, 1)).following).toMatchObject({ position: at(draft, 2), writable: false })

    const complete = work.view()
    expect(complete.progress).toEqual({ completed: 6, total: 6 })
    expect(complete.focus).toEqual(at(draft, 1))
    expect(complete.stages.map(item => item.steps.map(({ position }) => position)))
      .toEqual([[at(beat, 1), at(polish, 1)], [at(draft, 1)]])

    // 手改尚未采用的下一步由作者处理，不能直接重写。
    docs.save(plan, '手改', { expectedVersion: 1, author: 'person' })
    expect(work.view(at(beat, 2)).following).toEqual({ position: at(polish, 2), missing: null, writable: false })
  })
})
