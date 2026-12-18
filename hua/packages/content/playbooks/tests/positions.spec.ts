/** 将 PLY-0 的样本映射到已发布的方法类型。 */
import { readFileSync } from 'node:fs'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { DocumentId, DocumentView } from '@hua/documents'
import { newCanvasId } from '@hua/ids'
import type { ContextRef, MethodDefinition, MethodId, QuoteId, RequestId, RunId, ScriptId, StageId, StepId } from '@hua/playbooks'
import { describe, expect, it } from 'vitest'
import { expand, locate, validateMethod } from '../src/positions.ts'
import { ScriptState } from '../src/script.ts'
import type { FixtureMethodDefinition, FixturePosition, ProgressionFixtureSet } from './fixtures/schema.ts'

const fixtures = JSON.parse(readFileSync(new URL('./fixtures/progression.fixtures.json', import.meta.url), 'utf8')) as ProgressionFixtureSet
const stage = brandString<StageId>
const step = brandString<StepId>

function definition(method: FixtureMethodDefinition): MethodDefinition {
  return {
    name: method.name, language: 'zh-Hans', formatVersion: method.formatVersion,
    delivery: { stageId: stage(method.delivery.stageId), stepId: step(method.delivery.stepId) },
    stages: method.stages.map(({ id, title, steps, episodic }) => ({
      id: stage(id), title,
      ...(episodic ? { episodic: {
        batchSize: episodic.batchSize, resumeStep: step(episodic.resumeStep), continuity: episodic.continuity,
        ...(episodic.follows ? { follows: stage(episodic.follows) } : {}),
      } } : {}),
      steps: steps.map(s => ({
        ...s, id: step(s.id), instruction: s.title,
        context: s.context.map((ref): ContextRef => {
          if (ref.kind === 'step') return { kind: ref.kind, stageId: stage(ref.stageId), stepId: step(ref.stepId) }
          if (ref.kind === 'follows_delivery') return { kind: ref.kind, stageId: stage(ref.stageId) }
          return ref
        }),
      })),
    })),
  }
}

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
    const source = { documentId: brandString<DocumentId>('source'), version: 1 }
    const base = { scope, title: method.name, createdAt: 0, updatedAt: 0 }
    const docs: DocumentView[] = [{ ...base, id: source.documentId, kind: 'text', currentVersion: 1 }]
    const work = new ScriptState(
      { ...definition(method), id, scope, stageCount: method.stages.length, updatedAt: 0 },
      { methodId: id, title: method.name, source, episodes }, { list: () => docs }, brandString<ScriptId>('work'), 1, 0,
    )
    const slotAt = ({ stageId, stepId, episode }: FixturePosition) =>
      locate(work.slots, { stageId: stage(stageId), stepId: step(stepId), episode })
    for (const record of adopted) {
      const documentId = brandString<DocumentId>(record.documentId)
      docs.push({ ...base, id: documentId, kind: 'script', currentVersion: record.version })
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
          id: quoteId, step: { ...slot.position, scriptId: work.id, expectedRevision: work.revision },
          requestDigest: candidate.runId, ceiling: { currency: 'CNY', amount: 0, metrics: {} }, materials, target: intent.target,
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
})
