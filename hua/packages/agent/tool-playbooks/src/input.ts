/** 工具只接收创作参数。作用域、审批和作者由 Host 绑定。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { InferArgs, ParameterSchemaSpec } from '@deepseek-ai/dsh-tools'
import type { BasisRef } from '@hua/documents'
import { PlaybookError, type MethodDefinition, type Position, type StageId, type StepId } from '@hua/playbooks'

export const text = { type: 'string', required: true } as const
export const integer = { type: 'integer', required: true } as const
export const episode = { oneOf: [{ type: 'integer' }, { type: 'null' }], required: true, description: '全剧传 null，分集从 1 开始。' } as const
const object = { type: 'object', additionalProperties: false } as const
const ref = { stageId: text, stepId: text } as const
export const position = { ...object, properties: { ...ref, episode } } as const
export const basis = { ...object, required: true, properties: { documentId: text, version: integer } } as const

const context = {
  oneOf: [
    { ...object, properties: { kind: { ...text, const: 'source' } } },
    { ...object, properties: { kind: { ...text, const: 'step' }, ...ref } },
    { ...object, properties: { kind: { ...text, const: 'follows_delivery' }, stageId: text } },
    { ...object, properties: { kind: { ...text, const: 'continuity' }, count: integer } },
  ],
} as const
const step = {
  ...object, properties: {
    id: text, title: text, instruction: text, scope: { ...text, enum: ['series', 'episode'] },
    context: { type: 'array', required: true, items: context },
  },
} as const
const stage = {
  ...object, properties: {
    id: text, title: text, steps: { type: 'array', required: true, items: step },
    episodic: { ...object, properties: {
      batchSize: integer, resumeStep: text, continuity: integer, follows: { type: 'string' },
    } },
  },
} as const
export const publish = {
  name: text, language: { ...text, enum: ['zh-Hans', 'en'] }, formatVersion: integer,
  stages: { type: 'array', required: true, items: stage }, delivery: { ...object, required: true, properties: ref },
} as const
export const create = {
  title: text, methodId: text, source: basis,
  episodes: { type: 'array', required: true, items: { ...object, properties: { episode: integer, title: text } } },
} as const

/** @param args - 模型实参。
 * @param parameters - 当前入口允许的字段。
 */
export function checkKeys(args: object, parameters: ParameterSchemaSpec): void {
  if (Object.keys(args).some(key => !Object.hasOwn(parameters, key))) throw new PlaybookError('HUA_PLY_INVALID_POSITION')
}

const stageId = brandString<StageId>
const stepId = brandString<StepId>

/** @param value - 已校验的坐标。
 * @returns 服务坐标。
 */
export function focus(value: InferArgs<typeof position.properties>): Position {
  return { stageId: stageId(value.stageId), stepId: stepId(value.stepId), episode: value.episode }
}

/** @param value - 版本引用。
 * @returns DOC 引用。
 */
export function document(value: InferArgs<typeof basis.properties>): BasisRef {
  return { documentId: brandString<BasisRef['documentId']>(value.documentId), version: value.version }
}

/** @param args - 结构已由工具参数校验，引用关系由 PLY 检查。
 * @returns 含稳定标识的写作方法。
 */
export function definition(args: InferArgs<typeof publish>): MethodDefinition {
  return {
    ...args,
    delivery: { stageId: stageId(args.delivery.stageId), stepId: stepId(args.delivery.stepId) },
    stages: args.stages.map(({ id, title, steps, episodic }) => ({
      id: stageId(id), title,
      ...(episodic && { episodic: {
        batchSize: episodic.batchSize, continuity: episodic.continuity, resumeStep: stepId(episodic.resumeStep),
        ...(episodic.follows !== undefined && { follows: stageId(episodic.follows) }),
      } }),
      steps: steps.map(item => ({
        ...item, id: stepId(item.id),
        context: item.context.map(source => {
          if (source.kind === 'step') return { ...source, stageId: stageId(source.stageId), stepId: stepId(source.stepId) }
          if (source.kind === 'follows_delivery') return { ...source, stageId: stageId(source.stageId) }
          return source
        }),
      })),
    })),
  }
}
