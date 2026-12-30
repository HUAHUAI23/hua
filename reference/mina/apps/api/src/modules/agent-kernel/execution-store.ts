import { and, asc, desc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm'
import type { AgentExecutionPlanPage } from '@mina/contracts/modules/agent-kernel'
import type { MinaDbClient, MinaDbTransaction as Tx } from '../../db/client'
import { agentExecutionPlans as plans, agentExecutionTargets as targets, agentToolCalls } from '../../db/schema'
import { type Decision, type ExecutionPlan, type SummaryProjection, effectiveTarget, priceType, summaryOfPlan, total, unitsOf } from './domain/execution-plan'

export type ExecutionRow = typeof targets.$inferSelect
const read = (row?: typeof plans.$inferSelect) => row as ExecutionPlan | undefined

// Display-only projection. Execution and recovery still require the complete signed terms.
const projection = {
  id: plans.id, planHash: plans.planHash, expiresAt: plans.expiresAt, status: plans.status, tool: plans.tool,
  quote: sql<ExecutionPlan['quote']>`${plans.quote}`, confirmationRequired: plans.confirmationRequired,
  inputHash: plans.inputHash, callId: sql<string>`${plans.callId}`, requestKey: plans.requestKey, reason: plans.reason,
  body: sql<SummaryProjection['body']>`jsonb_build_object('origin', ${plans.body}->'origin',
    'summary', left(${plans.body}->>'summary',2000), 'generation', ${plans.body}->'generation')`,
}

/** All mutations except the bounded scheduler scan run inside the owning session transaction. */
export class ExecutionStore {
  constructor(private readonly db: MinaDbClient) {}

  async find(sessionId: string, id: string, tx?: Tx) {
    const [row] = await (tx ?? this.db).select().from(plans).where(and(eq(plans.id, id), eq(plans.sessionId, sessionId))).limit(1)
    return read(row)
  }

  async byRequest(sessionId: string, actor: string, requestKey: string, tx?: Tx) {
    const [row] = await (tx ?? this.db).select().from(plans).where(and(eq(plans.sessionId, sessionId), eq(plans.actor, actor),
      eq(plans.requestKey, requestKey))).limit(1)
    return read(row)
  }

  /** Called with the session row locked. Only active work and an explicit hold matter. */
  async batches(sessionId: string, tool: string, tx: Tx) {
    const where = and(eq(plans.sessionId, sessionId), eq(plans.tool, tool))
    const rows = await tx.select().from(plans).where(and(where, isNull(plans.closedAt),
      inArray(plans.status, ['proposed', 'committed']))).orderBy(desc(plans.createdAt))
    const [last] = await tx.select().from(plans).where(where).orderBy(desc(plans.createdAt)).limit(1)
    return { active: rows.map(row => read(row)!), held: last?.reason === 'deferred' ? read(last) : undefined }
  }

  async insert(plan: ExecutionPlan, tx: Tx) {
    await tx.insert(plans).values(plan)
  }

  async commit(plan: ExecutionPlan, decision: Decision, tx: Tx) {
    const [saved] = await tx.update(plans).set({ status: 'committed', decision, nextCheckAt: new Date(decision.timestamp) })
      .where(and(eq(plans.id, plan.id), eq(plans.status, 'proposed'))).returning()
    if (!saved) throw new Error('Execution plan was already decided.')
    await tx.insert(targets).values(plan.body.targets.map((item, ordinal) => ({
      planId: plan.id, targetKey: item.key, ordinal, reserved: total([effectiveTarget(item, decision)]).toFixed(6),
      admissionKey: `${plan.sessionId}:${plan.callId}:node:${item.key}`,
    })))
    return read(saved)!
  }

  async dismiss(id: string, status: 'rejected' | 'superseded' | 'expired', reason: string, now: Date, tx: Tx) {
    const [row] = await tx.update(plans).set({ status, reason, closedAt: now, nextCheckAt: null })
      .where(and(eq(plans.id, id), eq(plans.status, 'proposed'))).returning()
    return read(row)
  }

  async revoke(sessionId: string, now: Date, tx: Tx) {
    await tx.update(plans).set({ status: 'superseded', reason: 'control_changed', closedAt: now })
      .where(and(eq(plans.sessionId, sessionId), eq(plans.status, 'proposed')))
    // Keep accepted targets intact. A worker must still seal the list and account for each receipt.
    await tx.update(plans).set({ reason: 'control_changed', nextCheckAt: now })
      .where(and(eq(plans.sessionId, sessionId), eq(plans.status, 'committed'), isNull(plans.sealedAt)))
  }

  /** Keep identity tombstones for retries. Only proposals with a terminal refusal can be compacted.
   * No accepted row, worker lease, or account receipt is touched. */
  async pruneDeclined(before: Date, limit: number) {
    const removable = and(inArray(plans.status, ['expired', 'rejected', 'superseded']), lte(plans.closedAt, before),
      isNull(plans.decision), sql`${plans.body} ? 'args'`)
    const batch = this.db.select({ id: plans.id }).from(plans).where(removable).orderBy(asc(plans.closedAt)).limit(limit)
    const removed = await this.db.update(plans).set({
      body: sql`jsonb_build_object('origin', ${plans.body}->'origin', 'targets', '[]'::jsonb, 'redacted', true)`,
      quote: sql`jsonb_set(${plans.quote}, '{units}', '[]'::jsonb)`,
    }).where(and(removable, inArray(plans.id, batch))).returning({ id: plans.id })
    return removed.length
  }

  /** Once sealed and fully settled, admission inputs are unnecessary. Keep the original
   * hashes, decision, target identities, price breakdown and all settlement receipts. */
  async compactSettled(before: Date, limit: number) {
    return this.db.execute(sql`
      WITH batch AS (
        SELECT id FROM agent_execution_plans p
        WHERE closed_at <= ${before.toISOString()}::timestamptz AND sealed_at IS NOT NULL
          AND status='committed' AND decision IS NOT NULL AND NOT (body ? 'compacted')
          AND NOT EXISTS (SELECT 1 FROM agent_execution_targets t WHERE t.plan_id=p.id
            AND (t.status='pending' OR (t.status='accepted' AND t.spent IS NULL)))
        ORDER BY closed_at LIMIT ${limit} FOR UPDATE SKIP LOCKED
      )
      UPDATE agent_execution_plans p SET body=p.body || jsonb_build_object(
        'compacted', true, 'args', jsonb_strip_nulls(jsonb_build_object('pickupId',p.body->'args'->'pickupId')),
        'targets', (SELECT coalesce(jsonb_agg(t.value || '{"selection":{}}'::jsonb ORDER BY t.ord),'[]'::jsonb)
          FROM jsonb_array_elements(p.body->'targets') WITH ORDINALITY AS t(value,ord)))
      FROM batch WHERE p.id=batch.id RETURNING p.id`)
  }

  async due(now: Date, limit: number) {
    const expired = await this.db.select({ sessionId: plans.sessionId, id: plans.id }).from(plans)
      .where(and(eq(plans.status, 'proposed'), sql`${plans.body}->'generation' IS NULL`, lte(plans.expiresAt, now))).orderBy(asc(plans.expiresAt)).limit(limit)
    const pending = await this.db.select({ sessionId: plans.sessionId, id: plans.id }).from(plans)
      .where(and(eq(plans.status, 'committed'), isNull(plans.closedAt), isNull(plans.sealedAt), lte(plans.nextCheckAt, now),
        or(isNull(plans.leaseUntil), lte(plans.leaseUntil, now)))).orderBy(asc(plans.nextCheckAt)).limit(limit)
    return [...expired, ...pending]
  }

  async claim(plan: ExecutionPlan, now: Date, token: string, tx: Tx) {
    const until = new Date(now.getTime() + 60_000)
    const [row] = await tx.update(plans).set({ leaseUntil: until, leaseToken: token, nextCheckAt: until })
      .where(and(eq(plans.id, plan.id), eq(plans.status, 'committed'), isNull(plans.sealedAt),
        or(isNull(plans.leaseUntil), lte(plans.leaseUntil, now)))).returning()
    if (!row) return undefined
    const [call] = await tx.update(agentToolCalls).set({ status: 'running', startedAt: now, leasedBy: token, leaseUntil: until })
      .where(and(eq(agentToolCalls.sessionId, plan.sessionId), eq(agentToolCalls.planId, plan.id),
        inArray(agentToolCalls.status, ['intent', 'running']))).returning()
    if (!call) throw new Error('Cannot find the matching execution intent.')
    return read(row)
  }

  async rows(id: string, tx?: Tx): Promise<ExecutionRow[]> {
    return (tx ?? this.db).select().from(targets).where(eq(targets.planId, id)).orderBy(asc(targets.ordinal))
  }

  async record(id: string, ordinal: number, patch: Partial<ExecutionRow>, tx: Tx) {
    const [row] = await tx.update(targets).set(patch).where(and(eq(targets.planId, id), eq(targets.ordinal, ordinal),
      eq(targets.status, 'pending'))).returning()
    if (!row) throw new Error('The target has already been admitted or closed.')
    return row
  }

  async seal(id: string, token: string, now: Date, closed: boolean, tx: Tx) {
    const [row] = await tx.update(plans).set({ sealedAt: now, ...(closed ? { closedAt: now } : {}),
      leaseToken: null, leaseUntil: null, nextCheckAt: null })
      .where(and(eq(plans.id, id), eq(plans.leaseToken, token), isNull(plans.sealedAt))).returning()
    if (!row) throw new Error('The admission lease is no longer current.')
  }

  async settle(row: ExecutionRow, patch: Pick<ExecutionRow, 'settlement' | 'spent' | 'receipt' | 'settledAt'>, tx: Tx) {
    const [updated] = await tx.update(targets).set(patch).where(and(eq(targets.planId, row.planId), eq(targets.ordinal, row.ordinal),
      eq(targets.status, 'accepted'), isNull(targets.spent))).returning()
    return updated
  }

  async close(id: string, now: Date, tx: Tx) {
    await tx.update(plans).set({ closedAt: now, nextCheckAt: null }).where(eq(plans.id, id))
  }

  async requestCancellation(sessionId: string, tx: Tx, planId?: string) {
    const ids = tx.select({ id: plans.id }).from(plans).where(and(eq(plans.sessionId, sessionId), planId ? eq(plans.id, planId) : undefined, isNull(plans.closedAt)))
    return tx.update(targets).set({ cancellationRequested: true, cancelAfter: null })
      .where(and(inArray(targets.planId, ids), eq(targets.status, 'accepted'), eq(targets.cancellationRequested, false), isNull(targets.spent))).returning()
  }

  /** A cancellation is a request, not proof of a zero charge. Retry until acknowledged. */
  async claimCancellations(now: Date, sessionId?: string, limit = 50) {
    return this.db.transaction(async tx => {
      const rows = await tx.select({ planId: targets.planId, ordinal: targets.ordinal, sessionId: plans.sessionId,
        tool: plans.tool, toolVersion: plans.toolVersion, callId: plans.callId, body: plans.body,
        kind: targets.kind, refId: targets.refId, attempt: targets.cancelAttempt }).from(targets)
        .innerJoin(plans, eq(plans.id, targets.planId)).where(and(sessionId ? eq(plans.sessionId, sessionId) : undefined,
          eq(targets.cancellationRequested, true), eq(targets.status, 'accepted'), isNull(targets.spent), isNull(targets.cancelSentAt),
          or(isNull(targets.cancelAfter), lte(targets.cancelAfter, now))))
        .orderBy(asc(targets.cancelAttempt), asc(targets.admittedAt)).limit(limit).for('update', { of: targets, skipLocked: true })
      if (rows.length) await tx.update(targets).set({ cancelAttempt: sql`${targets.cancelAttempt} + 1`, cancelAfter: new Date(now.getTime() + 30_000) })
        .where(or(...rows.map(row => and(eq(targets.planId, row.planId), eq(targets.ordinal, row.ordinal)))))
      return rows.map(row => ({ ...row, body: row.body as ExecutionPlan['body'], attempt: row.attempt + 1 }))
    })
  }

  async cancellationSent(row: { planId: string; ordinal: number; attempt: number }, now: Date) {
    await this.db.update(targets).set({ cancelSentAt: now, cancelAfter: null })
      .where(and(eq(targets.planId, row.planId), eq(targets.ordinal, row.ordinal), eq(targets.cancelAttempt, row.attempt)))
  }

  private async counts(ids: string[], db: Tx | MinaDbClient = this.db) {
    const rows = await db.select({
      id: targets.planId,
      pending: sql<number>`count(*) filter (where status='pending')::int`,
      accepted: sql<number>`count(*) filter (where status='accepted')::int`,
      settled: sql<number>`count(spent)::int`,
      totals: sql<NonNullable<import('@mina/contracts/modules/agent-kernel').AgentExecutionSummary['totals']>>`
        jsonb_build_object('spent', coalesce(sum(spent),0),
          'reserved', coalesce(sum(reserved) filter (where spent is null),0),
          'released', coalesce(sum(reserved-spent),0), 'skipped', count(*) filter (where status='skipped'),
          'declined', count(*) filter (where status='declined'),
          'cancelling', count(*) filter (where cancellation_requested and spent is null))`,
    }).from(targets).where(inArray(targets.planId, ids)).groupBy(targets.planId)
    return new Map(rows.map(({ id, ...counts }) => [id, counts]))
  }

  async recent(sessionId: string, userId: string) {
    const visible = and(eq(plans.sessionId, sessionId), inArray(plans.actor, ['model', `person:${userId}`]))
    const live = this.db.select({ id: plans.id }).from(plans).where(and(visible, eq(plans.status, 'committed'), isNull(plans.closedAt)))
    const recent = this.db.select({ id: plans.id }).from(plans).where(visible).orderBy(desc(plans.createdAt), desc(plans.id)).limit(30)
    const items = await this.db.select(projection).from(plans).where(inArray(plans.id, live.union(recent)))
      .orderBy(desc(plans.createdAt), desc(plans.id))
    if (!items.length) return []
    const counts = await this.counts(items.map(item => item.id))
    return items.map(item => summaryOfPlan(item, counts.get(item.id)))
  }

  async page(plan: ExecutionPlan, offset: number, limit: number): Promise<AgentExecutionPlanPage> {
    const result = await this.pageFor(plan, offset, limit)
    if (!result) throw new Error('Execution plan unavailable')
    return result
  }

  async pageFor(scope: Pick<ExecutionPlan, 'sessionId' | 'accountId' | 'id'> & { userId?: string }, offset: number, limit: number) {
    return this.db.transaction(async tx => {
      const [plan] = await tx.select({ ...projection,
        decision: sql<Decision | null>`${plans.decision}`,
        size: sql<number>`jsonb_array_length(${plans.body}->'targets')`,
        page: sql<ExecutionPlan['body']['targets']>`jsonb_path_query_array(${plans.body}, '$.targets[$start to $end]',
          jsonb_build_object('start', ${offset}::int, 'end', ${offset + limit - 1}::int))`,
      }).from(plans).where(and(eq(plans.id, scope.id), eq(plans.sessionId, scope.sessionId), eq(plans.accountId, scope.accountId),
        scope.userId === undefined ? undefined : inArray(plans.actor, ['model', `person:${scope.userId}`])))
      if (!plan) return
      const rows = await tx.select({ ordinal: targets.ordinal, status: targets.status, cancellationRequested: targets.cancellationRequested,
        reason: targets.reason, settlement: targets.settlement, spent: targets.spent }).from(targets)
        .where(and(eq(targets.planId, plan.id), sql`${targets.ordinal} >= ${offset} AND ${targets.ordinal} < ${offset + limit}`))
        .orderBy(asc(targets.ordinal)).limit(limit)
      const counts = await this.counts([plan.id], tx)
      const states = new Map(rows.map(row => [row.ordinal, row]))
      const items = plan.page.map((original, index) => {
        const item = effectiveTarget(original, plan.decision)
        const row = states.get(offset + index)
        return { ordinal: offset + index, label: item.label, automatic: item.automatic, credits: total([item]),
          pricing: priceType(item.charges), units: unitsOf(item.charges), dependencies: item.dependsOn,
          charges: item.charges.map(price => ({ label: (price.label ?? price.key).slice(0, 300), pricing: price.pricing,
            credits: price.credits, units: unitsOf([price]) })),
          status: row?.status ?? 'pending' as const, cancellationRequested: row?.cancellationRequested ?? false,
          ...(row?.settlement ? { settlement: row.settlement } : {}), ...(row?.reason ? { reason: row.reason } : {}),
          ...(row?.spent != null ? { spent: Number(row.spent) } : {}) }
      })
      return { plan: summaryOfPlan(plan, counts.get(plan.id)), items,
        ...(items.length && offset + items.length < plan.size ? { nextOffset: offset + items.length } : {}) }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  }

}
