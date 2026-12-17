/** Local usage records for generation and LLM provider calls. */

import type { Context } from '@deepseek-ai/cordis'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ConnectionId, GenTaskId } from '@hua/ids'
import type {} from '@hua/db'
import type {} from '@hua/gen-tasks'
import { uuidv7 } from '@hua/ids'
import { z } from 'zod'
import { USAGE_MIGRATIONS } from './schema.ts'

/** A completed external call with provider attribution and optional billing reference. */
export interface UsageRecordInput {
  readonly callRef: string
  readonly sessionId?: SessionId
  readonly taskId?: GenTaskId
  readonly connectionId?: ConnectionId
  readonly source: 'byok' | 'cloud'
  readonly modelKey: string
  readonly metric: 'token' | 'image' | 'duration_second' | 'call'
  readonly quantity: number
  readonly costRef?: number
  readonly latencyMs: number
  readonly outcome: 'succeeded' | 'failed' | 'cancelled' | 'unknown'
  readonly createdAt?: number
}

/** Totals returned for a requested session or time interval. */
export interface UsageSummary {
  readonly calls: number
  readonly quantity: number
  readonly costRef: number
  readonly byModel: readonly { readonly modelKey: string; readonly calls: number; readonly quantity: number; readonly costRef: number }[]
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
  ctx.on('hua/task/settled', task => recordUsage(ctx, {
    callRef: `task:${task.id}:${task.statusVersion}`,
    taskId: task.id,
    ...(task.origin.initiator.author === 'agent' ? { sessionId: task.origin.initiator.sessionId } : {}),
    ...(task.connectionId === undefined ? {} : { connectionId: brandString<ConnectionId>(task.connectionId) }),
    source: task.source,
    modelKey: task.model,
    metric: 'call',
    quantity: 1,
    ...(task.estimate.amount > 0 ? { costRef: task.estimate.amount } : {}),
    latencyMs: Math.max(0, (task.settledAt ?? task.updatedAt) - task.createdAt),
    outcome: task.status === 'succeeded' ? 'succeeded' : task.status === 'cancelled' ? 'cancelled' : task.status === 'unknown' ? 'unknown' : 'failed',
    createdAt: task.settledAt ?? task.updatedAt,
  }))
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
    callRef: `session:${sessionId}:event:${event.seq}`,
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
    INSERT INTO usage_records (id, call_ref, session_id, task_id, connection_id, source, model_key, metric, quantity, cost_ref, latency_ms, outcome, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(call_ref) DO NOTHING`, [
    uuidv7(), input.callRef, input.sessionId ?? null, input.taskId ?? null,
    input.connectionId ?? null, input.source, input.modelKey, input.metric,
    input.quantity, input.costRef ?? null, input.latencyMs, input.outcome, createdAt,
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
      const totals = db.get(`SELECT COUNT(*) AS calls, COALESCE(SUM(quantity), 0) AS quantity, COALESCE(SUM(cost_ref), 0) AS costRef FROM usage_records ${predicate}`, values)
      const byModel = db.all(`SELECT model_key AS modelKey, COUNT(*) AS calls, COALESCE(SUM(quantity), 0) AS quantity, COALESCE(SUM(cost_ref), 0) AS costRef FROM usage_records ${predicate} GROUP BY model_key ORDER BY model_key`, values)
      return {
        calls: Number(totals?.calls ?? 0), quantity: Number(totals?.quantity ?? 0), costRef: Number(totals?.costRef ?? 0),
        byModel: byModel.map(row => ({ modelKey: String(row.modelKey), calls: Number(row.calls), quantity: Number(row.quantity), costRef: Number(row.costRef) })),
      }
    })
  }
}
