/** 校验 SQLite 中冻结的请求，保留原字段顺序以外的全部输入。 */
import { createHash } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  CanvasIdSchema, DocumentIdSchema, EpisodeIdSchema, MediaObjectIdSchema, ModelKeySchema, ModelParamsSchema,
  ProjectIdSchema, ShotIdSchema, TaskInitiatorSchema, type TaskInitiator,
} from '@hua/contracts'
import { UUID_V7_PATTERN, type CanvasId } from '@hua/ids'
import { z } from 'zod'
import type { PlaybookRunId } from './contract.ts'
import { ChainError } from './errors.ts'
import type { ChainRequest, ChainRunId } from './requests.ts'

/** 各资产项共用的剧本与风格摘要，以及各自的原始指纹。 */
export interface ExtractionBasis {
  readonly sourceHash: string
  readonly fingerprints: Readonly<Record<string, string>>
}

/** Host 在审批时锁定的业务请求与归属。 */
export interface ChainInput {
  readonly request: ChainRequest
  readonly initiator: TaskInitiator
  readonly playbookRunId?: PlaybookRunId
  /** Host 保存输入摘要，应用时对照当前快照。旧记录没有摘要时禁止首次应用。 */
  readonly basis?: {
    readonly contextHash: string
    /** 项目作用域不含画布 ID，工具运行另存当时的操作画布。 */
    readonly canvasId?: CanvasId
    /** 派发时仅凭会话工作目录核验的工作区，项目 ID 已在 request.scope 中。 */
    readonly writingByCwd?: true
    readonly canvasFingerprint?: string
    readonly draft?: true
    readonly extraction?: ExtractionBasis
  }
  readonly packDigest: string
}

/** 业务键涵盖原请求和采纳权限，重试时不随当前提示词或会话变动。 */
export function requestHash({ request, playbookRunId, basis }: ChainInput): string {
  return fingerprint(basis?.draft ? [request, playbookRunId, 'draft'] : [request, playbookRunId])
}

/** JSON 对象字段顺序不影响内容指纹。 */
export function fingerprint(input: unknown): string {
  const json = JSON.stringify(input, (_, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value
    const record: Record<string, unknown> = { ...value }
    return Object.fromEntries(Object.keys(record).sort().map(key => [key, record[key]]))
  })
  return createHash('sha256').update(json).digest('hex')
}

export const uuid = z.string().regex(UUID_V7_PATTERN)
export const runId = uuid.transform(id => brandString<ChainRunId>(id))
export const basis = z.strictObject({ documentId: DocumentIdSchema, version: z.int().positive() })
export const style = z.strictObject({ id: uuid, rev: z.int().positive() })
export const segment = z.strictObject({ mediaId: MediaObjectIdSchema, fromMs: z.int().nonnegative(), toMs: z.int().positive() })
export const assetType = z.enum(['character', 'scene', 'prop'])
const pendingCall = z.strictObject({
  unit: z.int().nonnegative(), attempt: z.int().positive(), modelKey: z.string().min(1),
  source: z.enum(['byok', 'cloud']), quantity: z.int().nonnegative(), costRef: z.number().nonnegative().optional(),
  latencyMs: z.int().nonnegative(), createdAt: z.int().nonnegative(),
})

export type PendingCall = z.infer<typeof pendingCall>

export const usageSchema = z.strictObject({
  pending: z.array(pendingCall).optional(),
  currency: z.string().min(1), amount: z.number().nonnegative(), metrics: z.record(z.string(), z.number()),
})

const source = basis.extend({ range: z.strictObject({ from: z.int().nonnegative(), to: z.int().nonnegative() }).optional() })
const target = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('create'), title: z.string() }),
  z.strictObject({ kind: z.literal('save'), documentId: DocumentIdSchema, expectedVersion: z.int().positive() }),
])
const model = z.strictObject({ model: ModelKeySchema, params: ModelParamsSchema })
const context = {
  assets: z.strictObject({ type: assetType.optional(), includeImages: z.boolean().optional(), maxTokens: z.int().optional() }),
  style: style.optional(),
}
const shots = { storyboard: source, shotIds: z.array(ShotIdSchema).min(1) }
const writingModule = z.strictObject({
  key: z.string().min(1).max(120), name: z.string().min(1).max(200), body: z.string().max(100_000), version: z.int().positive(),
})
const intents = {
  screenplay: z.strictObject({
    creativeNotes: z.string().optional(),
    authorRequest: z.string().optional(),
    step: z.strictObject({
      title: z.string(), stageInstruction: z.string().optional(), episode: z.int().positive().nullable(), result: z.string(),
      modules: z.array(writingModule).max(100),
      mayActivate: z.array(writingModule.extend({ activateWhen: z.array(z.string().min(1).max(1000)).max(20) })).max(100),
      isLast: z.boolean().optional(),
      work: z.strictObject({ title: z.string(), episodeCount: z.int().positive().optional() }).optional(),
      referenceHeads: z.array(z.int().positive()).optional(),
      references: z.array(z.strictObject({
        title: z.string(), stageNumber: z.int().positive().optional(), stage: z.string().optional(), episode: z.int().positive().optional(),
      })).optional(),
      current: z.strictObject({
        text: z.string(), authorEdits: z.array(z.string()), previousRequests: z.array(z.string()),
      }).optional(),
      written: z.strictObject({
        text: z.string().min(1), requests: z.array(z.string()),
      }).optional(),
    }).optional(),
    instruction: z.string(), target, source: source.optional(), draft: source.optional(), continuity: z.array(source).optional(),
  }),
  style: z.strictObject({ description: z.string().optional(), script: source.optional(), current: style.optional() })
    .refine(value => value.description !== undefined || value.script !== undefined),
  assets_extract: z.strictObject({ ...context, script: source }),
  storyboard: z.strictObject({ ...context, video: model.optional(), instruction: z.string().trim().min(1).optional(), script: source, draft: source.optional(), target }),
  shots_compile: z.strictObject({
    ...shots, ...context, canvasId: CanvasIdSchema, video: model, firstFrame: model.optional(),
    edits: z.array(z.strictObject({
      shotId: ShotIdSchema, body: z.string().optional(), firstFrame: z.string().nullable().optional(),
    })).optional(),
    script: source.optional(), uploads: z.array(MediaObjectIdSchema).optional(), episodeId: EpisodeIdSchema.optional(),
  }),
  review: z.strictObject({
    ...shots, subject: z.strictObject({ kind: z.enum(['plan', 'watch']), runId }), requirements: z.string().optional(),
  }),
  watch: z.strictObject({ segments: z.array(segment).min(1), referenceText: z.string().optional() }),
} satisfies Record<ChainRequest['chain'], z.ZodType>

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const inputSchema = z.strictObject({
  request: z.strictObject({
    chain: z.enum(Object.keys(intents) as (keyof typeof intents)[]),
    scope: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('canvas'), id: CanvasIdSchema }),
      z.strictObject({ kind: z.literal('project'), id: ProjectIdSchema }),
    ]),
    locale: z.enum(['zh-Hans', 'en']), idempotencyKey: z.string().min(1), intent: z.unknown(),
  }),
  basis: z.strictObject({
    canvasId: CanvasIdSchema.optional(),
    writingByCwd: z.literal(true).optional(),
    contextHash: digest, canvasFingerprint: z.string().optional(), draft: z.literal(true).optional(),
    extraction: z.strictObject({ sourceHash: digest, fingerprints: z.record(uuid, digest) }).optional(),
  }).optional(),
  initiator: TaskInitiatorSchema, playbookRunId: z.string().min(1).optional(), packDigest: z.string().min(1),
})

const remoteRequest = inputSchema.shape.request.omit({ scope: true })
  .refine(request => request.idempotencyKey.trim().length > 0)

/** Remote 不接受作用域或审批等 Host 字段。 */
export function validateRemoteRequest(value: unknown): void {
  const parsed = remoteRequest.safeParse(value)
  if (!parsed.success || !intents[parsed.data.chain].safeParse(parsed.data.intent).success) {
    throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  }
}

/** 按业务键校验意图并恢复品牌类型。 */
export function storedInput(json: unknown): ChainInput {
  const value = inputSchema.parse(JSON.parse(z.string().parse(json)))
  intents[value.request.chain].parse(value.request.intent)
  if (value.playbookRunId !== undefined && value.request.chain !== 'screenplay') throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  return value as ChainInput
}

/** SQLite 失败或快照损坏均不得被当成查无记录。 */
export function storage<T>(action: () => T): T {
  try {
    return action()
  } catch (cause) {
    if (cause instanceof ChainError) throw cause
    throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN', { cause })
  }
}
