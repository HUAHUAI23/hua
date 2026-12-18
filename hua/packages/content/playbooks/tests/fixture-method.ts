/** 将 PLY-0 样本中的标识和指令转换为工作台类型。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ContextRef, MethodDefinition, StageId, StepId } from '@hua/playbooks'
import type { FixtureMethodDefinition } from './fixtures/schema.ts'

const stage = brandString<StageId>
const step = brandString<StepId>

/**
 * @param method - PLY-0 样本方法。
 * @returns 可按指定分集展开的定义。
 */
export function definition(method: FixtureMethodDefinition): MethodDefinition {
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
