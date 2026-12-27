/** 从本机记录恢复方法，校验正文、摘要和依赖关系。 */
import { createHash } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import { CanvasIdSchema, ProjectIdSchema } from '@hua/contracts'
import type { SqliteRow } from '@hua/db'
import type { DocumentScope } from '@hua/documents'
import { UUID_V7_PATTERN } from '@hua/ids'
import { z } from 'zod'
import { PlaybookError } from './errors.ts'
import { stepModel, validateMethod } from './positions.ts'
import type { MethodDefinition, MethodId, MethodSnapshot, MethodSummary, StageId, StepId } from './types.ts'

const stageId = z.string().transform(id => brandString<StageId>(id))
const stepId = z.string().transform(id => brandString<StepId>(id))
const stepRef = z.strictObject({ stageId, stepId })
const context = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('source') }),
  stepRef.extend({ kind: z.literal('step') }),
  z.strictObject({ kind: z.literal('follows_delivery'), stageId, after: z.int().optional() }),
  z.strictObject({ kind: z.literal('continuity'), count: z.int(), stageId: stageId.optional() }),
])
const moduleKeys = z.array(z.string()).optional()
const step = z.strictObject({
  model: stepModel.optional(),
  modules: moduleKeys, mayActivate: moduleKeys, checkpoint: z.enum(['required', 'auto_if_ready']).optional(),
  id: stepId, title: z.string(), instruction: z.string(), scope: z.enum(['series', 'episode']), context: z.array(context),
})
const episodic = z.strictObject({
  batchSize: z.int(), resumeStep: stepId, continuity: z.int(), follows: stageId.optional(),
})
/** 存储与文件导入共用的方法字段校验。 */
export const definition = z.strictObject({
  description: z.string().max(2000).optional(),
  name: z.string(), language: z.enum(['zh-Hans', 'en']), formatVersion: z.int(), delivery: stepRef,
  modules: z.array(z.strictObject({
    key: z.string(), name: z.string(), body: z.string(), activateWhen: z.array(z.string()), isEnabled: z.boolean(), version: z.int(),
  })).optional(),
  stages: z.array(z.strictObject({
    id: stageId, title: z.string(), steps: z.array(step), episodic: episodic.optional(),
    instruction: z.string().optional(), openingMessage: z.string().optional(), deliverable: z.string().optional(),
  })),
})

/**
 * @param row - 方法或作品所在的行。
 * @returns 恢复品牌后的作用域，授权前不解析方法正文。
 */
export function storedScope(row: SqliteRow): DocumentScope {
  if (row.scope_kind === 'canvas') return { kind: 'canvas', id: CanvasIdSchema.parse(row.scope_id) }
  if (row.scope_kind === 'project') return { kind: 'project', id: ProjectIdSchema.parse(row.scope_id) }
  throw new PlaybookError('HUA_PLY_STORAGE_FAILED')
}

/**
 * @param json - 按原顺序保存的定义，不含快照 ID、作用域和时间。
 * @returns 用于核对持久化内容的 SHA-256 摘要。
 */
export function fingerprint(json: string): string {
  return createHash('sha256').update(json).digest('hex')
}

/**
 * @param row - 列表查询返回的方法元数据。
 * @returns 不含步骤和指令的摘要。
 */
export function methodSummary(row: SqliteRow): MethodSummary {
  return {
    id: brandString<MethodId>(z.string().regex(UUID_V7_PATTERN).parse(row.id)), scope: storedScope(row),
    name: z.string().parse(row.name), updatedAt: z.int().parse(row.updated_at), stageCount: z.int().positive().parse(row.stage_count),
  }
}

/**
 * @param row - 完整方法记录。
 * @param scope - 已经授权的作用域。
 * @returns 与保存时内容一致且引用有效的快照。
 */
export function storedDefinition(jsonValue: unknown, fingerprintValue: unknown): MethodDefinition {
  const json = z.string().parse(jsonValue)
  if (fingerprint(json) !== fingerprintValue) throw new PlaybookError('HUA_PLY_STORAGE_FAILED')
  return definition.parse(JSON.parse(json)) as MethodDefinition
}

/** @param row - 已授权的完整方法记录。 */
export function storedMethod(row: SqliteRow, scope: DocumentScope): MethodSnapshot {
  const parsed = storedDefinition(row.definition_json, row.fingerprint)
  if (parsed.name !== row.name) throw new PlaybookError('HUA_PLY_STORAGE_FAILED')
  try {
    validateMethod(parsed)
  } catch (cause) {
    throw new PlaybookError('HUA_PLY_STORAGE_FAILED', {}, { cause })
  }
  return {
    ...parsed, scope, id: brandString<MethodId>(z.string().regex(UUID_V7_PATTERN).parse(row.id)),
    stageCount: parsed.stages.length, updatedAt: z.int().parse(row.updated_at),
  }
}
