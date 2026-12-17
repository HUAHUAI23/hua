/** 将 PLY-0 的样本映射到已发布的方法类型。 */
import { readFileSync } from 'node:fs'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ContextRef, MethodDefinition, StageId, StepId } from '@hua/playbooks'
import { describe, expect, it } from 'vitest'
import { expand, validateMethod } from '../src/fake-positions.ts'
import type { FixtureMethodDefinition, ProgressionFixtureSet } from './fixtures/schema.ts'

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
})
