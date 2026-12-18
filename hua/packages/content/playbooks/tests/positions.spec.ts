/** 将 PLY-0 的样本映射到已发布的方法类型。 */
import { readFileSync } from 'node:fs'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ContextRef, MethodDefinition, StageId, StepId } from '@hua/playbooks'
import { describe, expect, it } from 'vitest'
import { expand, locate, validateMethod } from '../src/positions.ts'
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

  const waitingCases = fixtures.cases.flatMap(({ method, episodes, observations }) =>
    observations.flatMap(({ label, adopted, focusPosition, expectedWaiting }) =>
      focusPosition && expectedWaiting ? [{ label, method, episodes, adopted, focusPosition, expectedWaiting }] : []))

  it.each(waitingCases)('$label 只等待尚未采纳的必需位置', ({ method, episodes, adopted, focusPosition, expectedWaiting }) => {
    const slots = expand(definition(method), episodes)
    const slotAt = ({ stageId, stepId, episode }: FixturePosition) =>
      locate(slots, { stageId: stage(stageId), stepId: step(stepId), episode })
    const ready = new Set(adopted.map(item => slotAt(item.position)))
    const waiting = slotAt(focusPosition).required.filter(slot => !ready.has(slot))
    expect(waiting.map(slot => slot.position)).toEqual(expectedWaiting.map(item => item.requiredPosition))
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
