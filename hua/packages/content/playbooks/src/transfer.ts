/** 可移植方法包只含写作指导，不带本机归属、作品或发布标识。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import { z } from 'zod'
import { PlaybookError } from './errors.ts'
import { validateMethod } from './positions.ts'
import { definition } from './stored-method.ts'
import type { ContextRef, MethodDefinition, StageId, StepId } from './types.ts'

const number = z.int().positive()
const locale = z.enum(['zh-Hans', 'en'])
const title = z.string().trim().min(1).max(200)
const keys = z.array(z.string()).max(100)
const source = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('stage_final'), stage: number, episodes: z.unknown().optional() }),
  z.object({ kind: z.literal('step_final'), stage: number, step: number, stepId: z.string().optional() }),
])
const mina = z.strictObject({
  format: z.literal('mina.script-playbook.v4'), name: title, description: z.string().max(2000).default(''), locale: locale.optional(),
  modules: z.array(z.object({
    key: z.string(), name: title, body: z.string(), activateWhen: z.array(z.string()).default([]),
    isEnabled: z.boolean().default(true), version: number.default(1),
  })).max(100),
  stages: z.array(z.object({
    stage: number, title, locale, instruction: z.string(), openingMessage: z.string().optional(),
    deliverable: z.array(z.object({ title })).length(1),
    episodic: z.object({
      batchSize: number, resumeStep: number.default(1), continuity: z.int().default(0), follows: number.optional(),
    }).optional(),
    steps: z.array(z.object({
      no: number, id: z.string().min(1).optional(), title, instruction: z.string().max(100_000).optional(),
      checkpoint: z.enum(['required', 'auto_if_ready']), modules: keys, mayActivate: keys.default([]),
      context: z.object({ includeInitialInput: z.boolean().default(true), sources: z.array(source).max(1000).optional() }).optional(),
    })).min(1).max(100),
  })).min(1).max(100),
})

const hua = z.strictObject({ format: z.literal('hua.script-playbook.v1'), definition })
const stageId = (n: number) => brandString<StageId>(`stage_${n}`)
const stepId = (n: number, step: { id?: string | undefined; no: number }) =>
  brandString<StepId>(step.id ?? `step_${n}_${step.no}`)

function invalid(): never {
  throw new PlaybookError('HUA_PLY_INVALID_METHOD')
}

function convert(pack: z.infer<typeof mina>): MethodDefinition {
  const prior: ContextRef[] = []
  let references = 0
  const stages = pack.stages.map(stage => {
    const { stage: n, title, instruction, openingMessage, episodic } = stage
    const id = stageId(n)
    const follows = episodic?.follows && stageId(episodic.follows)
    const steps = stage.steps.map((step, index) => {
      if (step.no !== index + 1) invalid()
      const episode = !!episodic && step.no >= episodic.resumeStep
      const context: ContextRef[] = step.context?.includeInitialInput === false ? [] : [{ kind: 'source' }]
      if (step.context?.sources) {
        for (const ref of step.context.sources) {
          const target = pack.stages.find(item => item.stage === ref.stage) ?? invalid()
          const producer = (ref.kind === 'stage_final' ? target.steps.at(-1)
            : target.steps.find(item => ref.stepId ? stepId(ref.stage, item) === ref.stepId : item.no === ref.step)) ?? invalid()
          if (ref.kind === 'stage_final' && ref.stage === n && episode) {
            if (episodic.continuity) context.push({ kind: 'continuity', count: episodic.continuity })
          } else if (ref.kind === 'stage_final' && follows && ref.stage === episodic.follows && episode) {
            context.push({ kind: 'follows_delivery', stageId: follows })
          } else {
            context.push({ kind: 'step', stageId: stageId(ref.stage), stepId: stepId(ref.stage, producer) })
          }
        }
      } else {
        context.push(...prior)
        if (episode && episodic.continuity) context.push({ kind: 'continuity', count: episodic.continuity })
      }
      references += context.length
      if (references > 100_000) invalid()
      const key = stepId(n, step)
      prior.push({ kind: 'step', stageId: id, stepId: key })
      return {
        id: key, title: step.title, instruction: step.instruction?.trim() ? step.instruction : step.title,
        scope: episode ? 'episode' as const : 'series' as const, context,
        modules: step.modules, mayActivate: step.mayActivate, checkpoint: step.checkpoint,
      }
    })
    return {
      id, title, instruction, ...(openingMessage !== undefined && { openingMessage }),
      deliverable: stage.deliverable[0]?.title ?? invalid(), steps,
      ...(episodic && { episodic: {
        batchSize: episodic.batchSize, continuity: episodic.continuity,
        resumeStep: steps[episodic.resumeStep - 1]?.id ?? invalid(), ...(follows && { follows }),
      } }),
    }
  })
  const last = stages.at(-1) ?? invalid()
  return {
    name: pack.name, description: pack.description, language: pack.locale ?? pack.stages[0]?.locale ?? invalid(),
    stages, modules: pack.modules, formatVersion: 2, delivery: { stageId: last.id, stepId: last.steps.at(-1)?.id ?? invalid() },
  }
}

/**
 * @param json - 用户选取的完整 JSON 文件。
 * @returns 校验过的定义，预览时不向方法库写入任何内容。
 */
export function previewMethodImport(json: string): MethodDefinition {
  try {
    const value: unknown = JSON.parse(json)
    const parsed = hua.safeParse(value)
    const method = parsed.success ? parsed.data.definition as MethodDefinition : convert(mina.parse(value))
    validateMethod(method)
    return method
  } catch (cause) {
    throw new PlaybookError('HUA_PLY_INVALID_METHOD', {}, { cause })
  }
}

/**
 * @param method - 已授权的方法或内置方法。
 * @returns 可直接重新导入的 JSON，保留旧版交付位置。
 */
export function exportMethod(method: MethodDefinition): string {
  const { name, description, language, formatVersion, stages, modules, delivery } = method
  return JSON.stringify({ format: 'hua.script-playbook.v1', definition: { name, description, language, formatVersion, stages, modules, delivery } }, null, 2)
}
