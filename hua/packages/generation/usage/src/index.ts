/** Local usage records for generation and LLM provider calls. */

import type { Context } from '@deepseek-ai/cordis'
import { lastAssistantStreamChunk } from '@deepseek-ai/dsh-llm/assistant-stream'
import type { Session, SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { ConnectionId, GenTaskId } from '@hua/ids'
import type { SqliteSession } from '@hua/db'
import { acknowledgeCharge, GenTaskError, readPendingCharges, readTaskReservations } from '@hua/gen-tasks'
import { uuidv7 } from '@hua/ids'
import { z } from 'zod'
import { USAGE_MIGRATIONS } from './schema.ts'

/** A completed external call with provider attribution and optional billing reference. */
export interface UsageRecordInput {
  readonly callRef: string
  readonly operation?: 'start' | 'poll' | 'cancel' | 'llm'
  readonly sessionId?: SessionId
  readonly taskId?: GenTaskId
  readonly connectionId?: ConnectionId
  readonly source: 'byok' | 'cloud'
  readonly modelKey: string
  readonly currency?: string
  readonly metric: string
  readonly quantity: number
  readonly costRef?: number
  readonly latencyMs: number
  readonly outcome: 'succeeded' | 'failed' | 'cancelled' | 'unknown'
  readonly createdAt?: number
}

/** Totals returned for a requested session or time interval. */
export interface UsageSummary {
  readonly groups: readonly {
    readonly currency?: string
    readonly metric: string
    readonly calls: number
    readonly quantity: number
    readonly costRef: number
    readonly byModel: readonly { readonly modelKey: string; readonly calls: number; readonly quantity: number; readonly costRef: number }[]
  }[]
}

/** Remote query filter. Time bounds are inclusive start and exclusive end. */
export interface UsageQuery {
  readonly sessionId?: SessionId
  readonly from?: number
  readonly to?: number
}

/** Provider billing source recorded on a usage entry. */
export type UsageSource = 'byok' | 'cloud'

/** Outcome call counts aggregated across matching usage records. */
export interface UsageOutcomeCounts {
  readonly calls: number
  readonly succeeded: number
  readonly failed: number
  readonly cancelled: number
  readonly unknown: number
}

/** Reference cost total for a single currency. */
export interface UsageCostTotal {
  readonly currency: string
  readonly costRef: number
}

type GenerationCharges =
  | { readonly amount: number, readonly currency: string, readonly unknownSpend: boolean }
  | { readonly amount?: never, readonly currency?: never, readonly unknownSpend: true }

/** Aggregated usage row grouped by model, source, metric, and optional currency. */
export interface UsageBreakdownRow extends UsageOutcomeCounts {
  readonly modelKey: string
  readonly source: UsageSource
  readonly metric: string
  readonly currency?: string
  readonly quantity: number
  readonly costRef: number
}

/** Detailed usage breakdown for the settings usage dashboard. */
export interface UsageBreakdown {
  /** Local calendar days and delivered media counts, requested by the usage page. */
  readonly daily?: readonly {
    readonly day: string
    readonly source: UsageSource
    readonly modelKey: string
    readonly calls: number
    readonly images: number
    readonly videos: number
  }[]
  readonly totals: UsageOutcomeCounts
  readonly bySource: readonly (UsageOutcomeCounts & { readonly source: UsageSource })[]
  readonly byokCostRef: readonly UsageCostTotal[]
  readonly rows: readonly UsageBreakdownRow[]
}

/** Remote query filter for {@link UsageController.breakdown}. Time bounds are inclusive start and exclusive end. */
export interface UsageBreakdownQuery extends UsageQuery {
  readonly daily?: boolean
  readonly source?: UsageSource
  readonly modelKey?: string
}

const UsageQuerySchema = z.strictObject({
  sessionId: z.string().min(1).optional(),
  from: z.number().int().nonnegative().optional(),
  to: z.number().int().nonnegative().optional(),
}).refine(query => query.from === undefined || query.to === undefined || query.from <= query.to)

const UsageBreakdownQuerySchema = z.strictObject({
  daily: z.boolean().optional(),
  sessionId: z.string().min(1).optional(),
  from: z.number().int().nonnegative().optional(),
  to: z.number().int().nonnegative().optional(),
  source: z.enum(['byok', 'cloud']).optional(),
  modelKey: z.string().min(1).optional(),
}).refine(query => query.from === undefined || query.to === undefined || query.from <= query.to)

declare module '@deepseek-ai/cordis' {
  interface Context { huaUsage: UsageController }
}

/** Plugin identifier used by the Host profile. */
export const name = 'hua-usage'
/** Usage requires the database and event sources for tasks and committed Session usage. */
export const inject = ['huaDb']

/** Install usage persistence, event listeners, and its Typert controller. */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.huaDb.registerMigrations('usage', USAGE_MIGRATIONS), 'usage migrations')
  retryPendingCharges(ctx)
  new UsageController(ctx)
  ctx.on('hua/generation/call-finished', event => {
    recordUsage(ctx, event)
  })
  ctx.on('session/event', (session, event) => {
    recordLlmUsage(ctx, session, event)
  })
}

function recordLlmUsage(ctx: Context, session: Session, event: SessionEvent): void {
  if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') return
  const { stream } = event.data
  const lastUsage = lastAssistantStreamChunk(stream, 'usage')?.usage
  const usage = event.type === 'assistant/message' ? event.data.usage ?? lastUsage : lastUsage
  if (usage === undefined) return
  const route = event.type === 'assistant/message' ? event.data.message.source : session.requestContext()
  if (route === undefined) return

  let outcome: UsageRecordInput['outcome']
  if (event.type === 'assistant/message') {
    outcome = event.data.interrupted === true ? 'cancelled' : 'succeeded'
  } else {
    const finish = lastAssistantStreamChunk(stream, 'finish')?.reason.kind
    if (finish === 'aborted') outcome = 'cancelled'
    else if (finish === 'error') outcome = 'failed'
    else outcome = 'unknown'
  }
  const { id: sessionId } = session
  const startedAt = stream.reduce((start, record) => Math.min(start, record.type === 'chunk' ? record.time : record.time0), event.time)
  const quantity = usage.totalTokens
    ?? (usage.inputTokens + usage.outputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0))
  recordUsage(ctx, {
    callRef: `session:${sessionId}:event:${event.seq}`, operation: 'llm',
    sessionId,
    source: route.provider.startsWith('cloud/') ? 'cloud' : 'byok',
    modelKey: `${route.provider}/${route.model}`,
    metric: 'token',
    quantity,
    latencyMs: event.time - startedAt,
    outcome,
    createdAt: event.time,
  })
}

/** Persist an event idempotently so retried listeners do not double count. */
export function recordUsage(ctx: Context, input: UsageRecordInput): void {
  ctx.huaDb.transaction(db => { recordUsageInTransaction(db, input) })
}

// 旧版成功费用使用 generation:<任务 ID>:<attempt>:start|poll:<UUID>。
function hasGenerationCharge(db: SqliteSession, chargeRef: string): boolean {
  const prefix = /^(generation:[0-9a-f-]+:\d+:)charge$/i.exec(chargeRef)?.[1]
  return !!prefix && !!db.get(
    'SELECT 1 FROM usage_records WHERE call_ref=? OR (call_ref GLOB ? AND cost_ref IS NOT NULL)',
    [chargeRef, prefix + '*'],
  )
}

/** 在调用方的写事务中按 callRef 去重，使运行终态和用量一起提交。 */
export function recordUsageInTransaction(db: SqliteSession, input: UsageRecordInput): void {
  const charge = input.taskId && input.costRef !== undefined
  if (charge && hasGenerationCharge(db, input.callRef)) {
    acknowledgeCharge(db, input.callRef)
    return
  }
  const createdAt = input.createdAt ?? Date.now()
  const unpriced = input.currency === 'UNPRICED'
  db.run(`
    INSERT INTO usage_records (id, call_ref, operation, session_id, task_id, connection_id, source, model_key, currency, metric, quantity, cost_ref, latency_ms, outcome, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(call_ref) DO NOTHING`, [
    uuidv7(), input.callRef, input.operation ?? null, input.sessionId ?? null, input.taskId ?? null,
    input.connectionId ?? null, input.source, input.modelKey, unpriced ? null : input.currency ?? null,
    input.metric, input.quantity, unpriced ? null : input.costRef ?? null, input.latencyMs, input.outcome, createdAt,
  ])
  if (charge && hasGenerationCharge(db, input.callRef)) acknowledgeCharge(db, input.callRef)
}

function retryPendingCharges(ctx: Context, sessionId?: SessionId) {
  const pending = ctx.huaDb.read(db => readPendingCharges(db, sessionId))
  for (const event of pending) {
    try {
      recordUsage(ctx, event)
    } catch {
      // 单条写入仍失败时保留回执和预留，其他任务可以独立结算。
      ctx.logger(name).warn('HUA_TASK_USAGE_RECORD_FAILED', { taskId: event.taskId })
    }
  }
  return pending
}

/**
 * 补账后再读取用量汇总，避免遗漏这次恢复的费用。
 * @param ctx - 安装了用量服务的 Host。
 * @param sessionId - 发起调用的会话。
 * @returns 尚未入账的任务预留。成功回执可先于下载和任务终态入账。
 */
export function pendingTaskCosts(ctx: Context, sessionId: SessionId): ReturnType<typeof readTaskReservations> {
  const pending = retryPendingCharges(ctx, sessionId)
  return ctx.huaDb.read(db => {
    const holds = new Map(readTaskReservations(db, sessionId).map(hold => [hold.chargeRef, hold]))
    for (const event of pending) {
      if (!event.callId) throw new GenTaskError('HUA_TASK_INVALID_INPUT')
      const hold = holds.get(event.callRef)
      holds.set(event.callRef, {
        chargeRef: event.callRef, callId: event.callId, currency: event.currency.trim(),
        amount: Math.max(hold?.amount ?? 0, event.costRef),
      })
    }
    return [...holds.values()].filter(hold => !hasGenerationCharge(db, hold.chargeRef))
  })
}

interface RunReservation {
  readonly tool: string
  readonly requestKey?: string
  readonly amount: number
  readonly currency: string
  /** 同一运行逐次入账时，用此前缀查回本会话已经结算的调用。 */
  readonly callPrefix?: string
}

type ReservationReader = (db: SqliteSession, sessionId: SessionId) => readonly RunReservation[]

/** Typert endpoints for usage summaries. */
export class UsageController extends TypertRemoteService {
  static inject = ['remoteAccess', 'typert', 'typertGateway', 'huaDb']

  constructor(ctx: Context) {
    super(ctx, 'huaUsage', { namespace: 'huaUsage' })
  }

  private readonly reservationReaders = new Set<ReservationReader>()

  /** 注册后台运行所属模块的持久预留查询，返回卸载函数。 */
  registerReservations(read: ReservationReader): () => void {
    this.reservationReaders.add(read)
    return () => { this.reservationReaders.delete(read) }
  }

  /** 同步读取运行预留和同一运行已入账的分笔费用。 */
  runReservations(sessionId: SessionId): readonly (RunReservation & { readonly recorded: readonly number[] })[] {
    return this.ctx.huaDb.read(db => [...this.reservationReaders].flatMap(read => read(db, sessionId).map(hold => {
      const recorded = hold.callPrefix ? db.all(`
        SELECT cost_ref FROM usage_records WHERE session_id=? AND currency=? AND call_ref GLOB ?
          AND cost_ref IS NOT NULL`, [sessionId, hold.currency, hold.callPrefix + '*']) : []
      return { ...hold, recorded: recorded.map(row => z.number().nonnegative().parse(row.cost_ref)) }
    })))
  }

  /**
   * @param sessionId - 调用会话，不读取其他会话或界面任务的费用。
   * @param taskIds - 已核对访问权的生成任务。
   * @returns 已入账的参考费用。未入账与实收零元分开，币种不一致时不合计。
   */
  generationCharges(sessionId: SessionId, taskIds: readonly GenTaskId[]): GenerationCharges {
    const rows = this.ctx.huaDb.read(db => db.all(`
      SELECT currency, SUM(cost_ref) AS amount, COUNT(DISTINCT task_id) AS charged
      FROM usage_records WHERE session_id=? AND task_id IN (SELECT value FROM json_each(?))
        AND cost_ref IS NOT NULL GROUP BY currency`, [sessionId, JSON.stringify(taskIds)]))
    const row = rows[0]
    if (rows.length !== 1 || !row || typeof row.currency !== 'string') return { unknownSpend: true }
    return {
      amount: z.number().nonnegative().parse(row.amount), currency: row.currency,
      unknownSpend: row.charged !== new Set(taskIds).size,
    }
  }

  /** Summarize matching calls, optionally grouped by model. */
  @Remote
  summary(query: UsageQuery): UsageSummary {
    const parsed = UsageQuerySchema.parse(query)
    const where: string[] = []
    const values: (string | number)[] = []
    if (parsed.sessionId !== undefined) { where.push('session_id = ?'); values.push(parsed.sessionId) }
    if (parsed.from !== undefined) { where.push('created_at >= ?'); values.push(parsed.from) }
    if (parsed.to !== undefined) { where.push('created_at < ?'); values.push(parsed.to) }
    const predicate = where.length ? `WHERE ${where.join(' AND ')}` : ''
    return this.ctx.huaDb.read(db => {
      const groups = db.all(`SELECT currency, metric, COUNT(*) AS calls, COALESCE(SUM(quantity), 0) AS quantity,
        COALESCE(SUM(cost_ref), 0) AS costRef FROM usage_records ${predicate}
        GROUP BY currency, metric ORDER BY currency, metric`, values)
      return {
        groups: groups.map(group => {
          const groupWhere = [...where, 'currency IS ? AND metric = ?']
          const groupValues = [...values, group.currency ?? null, String(group.metric)]
          const byModel = db.all(`SELECT model_key AS modelKey, COUNT(*) AS calls, COALESCE(SUM(quantity), 0) AS quantity,
            COALESCE(SUM(cost_ref), 0) AS costRef FROM usage_records WHERE ${groupWhere.join(' AND ')}
            GROUP BY model_key ORDER BY model_key`, groupValues)
          return {
            ...(group.currency === null ? {} : { currency: String(group.currency) }),
            metric: String(group.metric), calls: Number(group.calls), quantity: Number(group.quantity), costRef: Number(group.costRef),
            byModel: byModel.map(row => ({ modelKey: String(row.modelKey), calls: Number(row.calls), quantity: Number(row.quantity), costRef: Number(row.costRef) })),
          }
        }),
      }
    })
  }

  /** Return call counts, outcome splits, BYOK reference cost totals, and per-model/source breakdown rows. */
  @Remote
  breakdown(query: UsageBreakdownQuery): UsageBreakdown {
    const parsed = UsageBreakdownQuerySchema.parse(query)
    const where: string[] = []
    const values: (string | number)[] = []
    if (parsed.sessionId !== undefined) { where.push('session_id = ?'); values.push(parsed.sessionId) }
    if (parsed.from !== undefined) { where.push('created_at >= ?'); values.push(parsed.from) }
    if (parsed.to !== undefined) { where.push('created_at < ?'); values.push(parsed.to) }
    if (parsed.source !== undefined) { where.push('source = ?'); values.push(parsed.source) }
    if (parsed.modelKey !== undefined) { where.push('model_key = ?'); values.push(parsed.modelKey) }
    const predicate = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const outcomeCols = `COUNT(*) AS calls,
      COALESCE(SUM(CASE WHEN outcome = 'succeeded' THEN 1 ELSE 0 END), 0) AS succeeded,
      COALESCE(SUM(CASE WHEN outcome = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
      COALESCE(SUM(CASE WHEN outcome = 'cancelled' THEN 1 ELSE 0 END), 0) AS cancelled,
      COALESCE(SUM(CASE WHEN outcome = 'unknown' THEN 1 ELSE 0 END), 0) AS unknown`
    const toCounts = (row: Record<string, unknown> | undefined): UsageOutcomeCounts => ({
      calls: Number(row?.calls ?? 0),
      succeeded: Number(row?.succeeded ?? 0),
      failed: Number(row?.failed ?? 0),
      cancelled: Number(row?.cancelled ?? 0),
      unknown: Number(row?.unknown ?? 0),
    })

    return this.ctx.huaDb.read(db => {
      const totalsRow = db.get(`SELECT ${outcomeCols} FROM usage_records ${predicate}`, values)
      const sourceRows = db.all(
        `SELECT source, ${outcomeCols} FROM usage_records ${predicate} GROUP BY source ORDER BY source`,
        values,
      )
      const byokWhere = [...where, "source = 'byok'", 'currency IS NOT NULL', 'cost_ref IS NOT NULL']
      const byokCostRows = db.all(
        `SELECT currency, COALESCE(SUM(cost_ref), 0) AS costRef FROM usage_records
         WHERE ${byokWhere.join(' AND ')} GROUP BY currency ORDER BY currency`,
        values,
      )
      const detailRows = db.all(
        `SELECT model_key AS modelKey, source, metric, currency, ${outcomeCols},
         COALESCE(SUM(quantity), 0) AS quantity, COALESCE(SUM(cost_ref), 0) AS costRef
         FROM usage_records ${predicate}
         GROUP BY model_key, source, metric, currency
         ORDER BY calls DESC, model_key ASC, source ASC, metric ASC, currency ASC`,
        values,
      )
      // A task can have multiple provider calls. Count its delivered files only once, on the last call.
      const hasOutputs = parsed.daily && db.get("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'gen_task_resources'")
      const daily = parsed.daily ? db.all(`
        WITH last_calls AS (
          SELECT id, task_id, ROW_NUMBER() OVER (PARTITION BY task_id ORDER BY created_at DESC, id DESC) AS rank
          FROM usage_records WHERE task_id IS NOT NULL
        ), calls AS (
          SELECT source, model_key, created_at, metric, quantity, outcome, task_id, id
          FROM usage_records ${predicate}
        ), outputs AS (
          ${hasOutputs ? `SELECT r.task_id, SUM(m.mime LIKE 'image/%') AS images, SUM(m.mime LIKE 'video/%') AS videos
          FROM gen_task_resources r JOIN media_objects m ON m.id = r.media_id
          WHERE r.role = 'output' AND r.task_id IN (SELECT task_id FROM calls)
          GROUP BY r.task_id` : 'SELECT NULL AS task_id, 0 AS images, 0 AS videos WHERE 0'}
        )
        SELECT date(created_at / 1000, 'unixepoch', 'localtime') AS day, source, model_key, COUNT(*) AS calls,
          SUM(CASE WHEN calls.task_id IS NULL AND outcome = 'succeeded' AND metric = 'image'
            THEN quantity ELSE COALESCE(images, 0) END) AS images,
          SUM(CASE WHEN calls.task_id IS NULL AND outcome = 'succeeded' AND metric = 'video'
            THEN quantity ELSE COALESCE(videos, 0) END) AS videos
        FROM calls LEFT JOIN last_calls ON calls.id = last_calls.id AND last_calls.rank = 1
        LEFT JOIN outputs ON outputs.task_id = last_calls.task_id
        GROUP BY day, source, model_key ORDER BY day`, values).map(row => ({
        day: String(row.day), source: String(row.source) as UsageSource, modelKey: String(row.model_key),
        calls: Number(row.calls), images: Number(row.images), videos: Number(row.videos),
      })) : undefined
      return {
        ...(daily && { daily }),
        totals: toCounts(totalsRow),
        bySource: sourceRows.map(row => ({
          source: String(row.source) as UsageSource,
          ...toCounts(row),
        })),
        byokCostRef: byokCostRows.map(row => ({
          currency: String(row.currency),
          costRef: Number(row.costRef),
        })),
        rows: detailRows.map(row => ({
          modelKey: String(row.modelKey),
          source: String(row.source) as UsageSource,
          metric: String(row.metric),
          ...(row.currency === null ? {} : { currency: String(row.currency) }),
          ...toCounts(row),
          quantity: Number(row.quantity),
          costRef: Number(row.costRef),
        })),
      }
    })
  }
}
