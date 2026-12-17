/** Local usage records for generation and LLM provider calls. */

import type { Context } from '@deepseek-ai/cordis'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { ConnectionId, GenTaskId } from '@hua/ids'
import type {} from '@hua/db'
import type {} from '@hua/gen-tasks'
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

const UsageQuerySchema = z.strictObject({
  sessionId: z.string().min(1).optional(),
  from: z.number().int().nonnegative().optional(),
  to: z.number().int().nonnegative().optional(),
}).refine(query => query.from === undefined || query.to === undefined || query.from <= query.to)

declare module '@deepseek-ai/cordis' {
  interface Context { huaUsage: UsageController }
  interface Events {
    /** One provider operation completed. The payload excludes credentials and request data. */
    'hua/generation/call-finished'(event: UsageRecordInput): void
  }
}

/** Plugin identifier used by the Host profile. */
export const name = 'hua-usage'
/** Usage requires the database and event sources for tasks and committed Session usage. */
export const inject = ['huaDb']

/** Install usage persistence, event listeners, and its Typert controller. */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.huaDb.registerMigrations('usage', USAGE_MIGRATIONS), 'usage migrations')
  new UsageController(ctx)
  ctx.on('hua/generation/call-finished', event => recordUsage(ctx, event))
  ctx.on('session/event', (session, event) => recordLlmUsage(ctx, session.id, event))
}

function recordLlmUsage(ctx: Context, sessionId: SessionId, event: SessionEvent): void {
  if (event.type !== 'assistant/message' || event.data.usage === undefined) return
  const { source } = event.data.message
  if (source.kind !== 'model') return
  const usage = event.data.usage
  const starts = event.data.stream.map(record => record.type === 'chunk' ? record.time : record.time0)
  const startedAt = starts.length ? Math.min(...starts) : event.time
  recordUsage(ctx, {
    callRef: `session:${sessionId}:event:${event.seq}`, operation: 'llm',
    sessionId,
    source: source.provider.startsWith('cloud/') ? 'cloud' : 'byok',
    modelKey: `${source.provider}/${source.model}`,
    metric: 'token',
    quantity: usage.totalTokens ?? usage.inputTokens + usage.outputTokens,
    latencyMs: Math.max(0, event.time - startedAt),
    outcome: event.data.interrupted === true ? 'cancelled' : 'succeeded',
    createdAt: event.time,
  })
}

/** Persist an event idempotently so retried listeners do not double count. */
export function recordUsage(ctx: Context, input: UsageRecordInput): void {
  const createdAt = input.createdAt ?? Date.now()
  ctx.huaDb.transaction(db => db.run(`
    INSERT INTO usage_records (id, call_ref, operation, session_id, task_id, connection_id, source, model_key, currency, metric, quantity, cost_ref, latency_ms, outcome, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(call_ref) DO NOTHING`, [
    uuidv7(), input.callRef, input.operation ?? null, input.sessionId ?? null, input.taskId ?? null,
    input.connectionId ?? null, input.source, input.modelKey, input.currency ?? null,
    input.metric, input.quantity, input.costRef ?? null, input.latencyMs, input.outcome, createdAt,
  ]))
}

/** Typert endpoints for usage summaries. */
export class UsageController extends TypertRemoteService {
  static inject = ['remoteAccess', 'typert', 'typertGateway', 'huaDb']

  constructor(ctx: Context) {
    super(ctx, 'huaUsage', { namespace: 'huaUsage' })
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
}
