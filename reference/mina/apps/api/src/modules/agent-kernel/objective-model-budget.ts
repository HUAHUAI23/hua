import { and, asc, eq, inArray, sql } from 'drizzle-orm'

import type { MinaDbClient } from '../../db/client'
import { agentLlmCalls, agentObjectiveModelCalls, agentObjectives, agentSessions } from '../../db/schema'
import type { ObjectiveModelBudgetPort } from './public/ports'

const credits = (value: number): string => (Math.round(value * 1_000_000) / 1_000_000).toString()
const finiteNonNegative = (value: number | undefined): number => value !== undefined && Number.isFinite(value) && value >= 0 ? value : 0

/**
 * Couples an agent objective to the model calls made by its chat thread. The row is written before
 * provider I/O and is the only place that can release the objective reservation. Unknown provider
 * outcomes intentionally retain the reservation until an operator or a future receipt reconciler
 * resolves them.
 */
export class DrizzleObjectiveModelBudget implements ObjectiveModelBudgetPort {
  constructor(private readonly db: MinaDbClient) {}

  async reserve(input: Parameters<ObjectiveModelBudgetPort['reserve']>[0]): Promise<Awaited<ReturnType<ObjectiveModelBudgetPort['reserve']>>> {
    const estimate = finiteNonNegative(input.estimatedCredits)
    const estimatedInputTokens = Math.max(0, Math.floor(finiteNonNegative(input.estimatedInputTokens)))
    const estimatedOutputTokens = Math.max(0, Math.floor(finiteNonNegative(input.estimatedOutputTokens)))
    return this.db.transaction(async tx => {
      const [session] = await tx.select().from(agentSessions).where(and(eq(agentSessions.threadId, input.threadId), eq(agentSessions.accountId, input.accountId))).limit(1).for('update')
      if (!session || session.workMode !== 'task') return 'not_applicable'
      if (session.paused) return 'not_active'
      const [existing] = await tx.select().from(agentObjectiveModelCalls).where(eq(agentObjectiveModelCalls.callId, input.callId)).limit(1).for('update')
      if (existing) return existing.status === 'held' && existing.sessionId === session.id && existing.runId === input.runId
        && existing.provider === input.provider && existing.model === input.model ? 'reserved' : 'not_reusable'
      const [objective] = await tx.select().from(agentObjectives).where(and(
        eq(agentObjectives.sessionId, session.id), inArray(agentObjectives.status, ['active', 'waiting']),
        session.activeObjectiveId ? eq(agentObjectives.id, session.activeObjectiveId) : undefined,
      )).limit(1).for('update')
      if (!objective) return 'not_active'
      const objectiveBudget = objective.budgetCredits === null ? undefined : Number(objective.budgetCredits)
      const sessionBudget = session.budgetCredits === null ? undefined : Number(session.budgetCredits)
      const hasFiniteBudget = objectiveBudget !== undefined || sessionBudget !== undefined
      // A finite objective cannot proceed with an unknown price or usage ceiling. The caller must
      // fail before dispatch instead of treating a missing price as free work.
      const inputUnitPrice = input.inputUnitPrice
      const outputUnitPrice = input.outputUnitPrice
      const priced = input.estimatedCredits !== undefined && Number.isFinite(input.estimatedCredits) && input.estimatedCredits >= 0
        && inputUnitPrice !== undefined && outputUnitPrice !== undefined
        && Number.isFinite(inputUnitPrice) && Number.isFinite(outputUnitPrice)
        && inputUnitPrice >= 0 && outputUnitPrice >= 0
      if (input.platformBilled !== false && !priced && hasFiniteBudget) return 'unpriced'

      // Objective history is an accounting ledger, not an execution quota. Long tasks
      // rotate bounded runs and compact context; elapsed time and past calls cannot
      // make an otherwise authorized request permanently inadmissible.

      // User-owned credentials are usage-only, even if the same model has a platform price.
      // They do not reserve, spend or fail against a platform-credit ceiling.
      if (input.platformBilled === false || !priced) {
        await tx.insert(agentObjectiveModelCalls).values({
          callId: input.callId, runId: input.runId, sessionId: session.id, objectiveId: objective.id,
          objectiveRevision: objective.revision, controlRevision: objective.controlRevision,
          provider: input.provider, model: input.model, priced: false, status: 'held', estimatedCredits: '0',
          inputUnitPrice: '0', outputUnitPrice: '0', estimatedInputTokens, estimatedOutputTokens,
          leaseUntil: input.leaseUntil,
        })
        return 'reserved'
      }

      if (input.estimatedCredits === undefined || !Number.isFinite(input.estimatedCredits) || input.estimatedCredits < 0
        || inputUnitPrice === undefined || outputUnitPrice === undefined || !Number.isFinite(inputUnitPrice) || !Number.isFinite(outputUnitPrice)
        || inputUnitPrice < 0 || outputUnitPrice < 0) return 'unpriced'
      const available = objectiveBudget === undefined ? Number.POSITIVE_INFINITY : objectiveBudget - Number(objective.spentCredits) - Number(objective.reservedCredits)
      const sessionAvailable = sessionBudget === undefined ? Number.POSITIVE_INFINITY : sessionBudget - Number(session.spentCredits) - Number(session.reservedCredits)
      if (Math.min(available, sessionAvailable) + 1e-9 < estimate) return 'exceeded'
      await tx.insert(agentObjectiveModelCalls).values({
        callId: input.callId, runId: input.runId, sessionId: session.id, objectiveId: objective.id,
        objectiveRevision: objective.revision, controlRevision: objective.controlRevision,
        provider: input.provider, model: input.model, priced: true, status: 'held', estimatedCredits: credits(estimate),
        inputUnitPrice: inputUnitPrice.toString(), outputUnitPrice: outputUnitPrice.toString(),
        estimatedInputTokens, estimatedOutputTokens, leaseUntil: input.leaseUntil,
      })
      await tx.update(agentObjectives).set({ reservedCredits: sql`${agentObjectives.reservedCredits} + ${credits(estimate)}`, updatedAt: new Date() }).where(eq(agentObjectives.id, objective.id))
      await tx.update(agentSessions).set({ reservedCredits: sql`${agentSessions.reservedCredits} + ${credits(estimate)}` }).where(eq(agentSessions.id, session.id))
      return 'reserved'
    })
  }

  async settle(input: Parameters<ObjectiveModelBudgetPort['settle']>[0]): Promise<void> {
    await this.db.transaction(async tx => {
      const [snapshot] = await tx.select().from(agentObjectiveModelCalls).where(eq(agentObjectiveModelCalls.callId, input.callId)).limit(1)
      if (!snapshot) return
      await tx.select({ id: agentSessions.id }).from(agentSessions).where(eq(agentSessions.id, snapshot.sessionId)).limit(1).for('update')
      if (snapshot.objectiveId) await tx.select({ id: agentObjectives.id }).from(agentObjectives).where(eq(agentObjectives.id, snapshot.objectiveId)).limit(1).for('update')
      const [row] = await tx.select().from(agentObjectiveModelCalls).where(eq(agentObjectiveModelCalls.callId, input.callId)).limit(1).for('update')
      if (!row || row.status === 'settled' || row.status === 'released') return
      if (input.status === 'released') {
        await tx.update(agentObjectiveModelCalls).set({ status: 'released', settledAt: new Date() }).where(eq(agentObjectiveModelCalls.callId, input.callId))
        if (row.objectiveId) await tx.update(agentObjectives).set({ reservedCredits: sql`greatest(0, ${agentObjectives.reservedCredits} - ${credits(Number(row.estimatedCredits))})`, updatedAt: new Date() }).where(eq(agentObjectives.id, row.objectiveId))
        await tx.update(agentSessions).set({ reservedCredits: sql`greatest(0, ${agentSessions.reservedCredits} - ${credits(Number(row.estimatedCredits))})` }).where(eq(agentSessions.id, row.sessionId))
        return
      }
      if (input.status === 'unknown' || input.inputTokens === undefined || input.outputTokens === undefined) {
        // An unpriced call (the person's own connection) reserved nothing: an unknown outcome has
        // nothing to reconcile, so it is released instead of waiting on an operator.
        if (!row.priced) {
          await tx.update(agentObjectiveModelCalls).set({ status: 'released', actualInputTokens: input.inputTokens ?? null, actualOutputTokens: input.outputTokens ?? null, settledAt: new Date() }).where(eq(agentObjectiveModelCalls.callId, input.callId))
          return
        }
        if (row.status === 'unknown') return
        await tx.update(agentObjectiveModelCalls).set({ status: 'unknown', actualInputTokens: input.inputTokens ?? null, actualOutputTokens: input.outputTokens ?? null, settledAt: new Date() }).where(eq(agentObjectiveModelCalls.callId, input.callId))
        return
      }
      const actualInput = Math.max(0, Math.floor(input.inputTokens))
      const actualOutput = Math.max(0, Math.floor(input.outputTokens))
      if (!row.priced) {
        await tx.update(agentObjectiveModelCalls).set({ status: 'settled', actualInputTokens: actualInput, actualOutputTokens: actualOutput, actualCredits: null, settledAt: new Date() }).where(eq(agentObjectiveModelCalls.callId, input.callId))
        return
      }
      const actual = actualInput * Number(row.inputUnitPrice) + actualOutput * Number(row.outputUnitPrice)
      const objective = row.objectiveId ? (await tx.select().from(agentObjectives).where(eq(agentObjectives.id, row.objectiveId)).limit(1))[0] : undefined
      const status = 'settled' as const
      const spent = actual
      await tx.update(agentObjectiveModelCalls).set({ status, actualInputTokens: actualInput, actualOutputTokens: actualOutput, actualCredits: credits(spent), settledAt: new Date() }).where(eq(agentObjectiveModelCalls.callId, input.callId))
      if (objective) await tx.update(agentObjectives).set({ reservedCredits: sql`greatest(0, ${agentObjectives.reservedCredits} - ${credits(Number(row.estimatedCredits))})`, spentCredits: sql`${agentObjectives.spentCredits} + ${credits(spent)}`, updatedAt: new Date() }).where(eq(agentObjectives.id, objective.id))
      await tx.update(agentSessions).set({ reservedCredits: sql`greatest(0, ${agentSessions.reservedCredits} - ${credits(Number(row.estimatedCredits))})`, spentCredits: sql`${agentSessions.spentCredits} + ${credits(spent)}` }).where(eq(agentSessions.id, row.sessionId))
    })
  }

  async unknownUsage(sessionId: string): Promise<{ count: number; reservedCredits: number; unpricedCount: number }> {
    const [row] = await this.db.select({
      count: sql<number>`count(*)::int`,
      reservedCredits: sql<string>`coalesce(sum(case when ${agentObjectiveModelCalls.priced} then ${agentObjectiveModelCalls.estimatedCredits} else 0 end), 0)::text`,
      unpricedCount: sql<number>`count(*) filter (where not ${agentObjectiveModelCalls.priced})::int`,
    }).from(agentObjectiveModelCalls).where(and(
      eq(agentObjectiveModelCalls.sessionId, sessionId), eq(agentObjectiveModelCalls.status, 'unknown'),
    ))
    return { count: Number(row?.count ?? 0), reservedCredits: Number(row?.reservedCredits ?? 0), unpricedCount: Number(row?.unpricedCount ?? 0) }
  }

  /**
   * What the task's model calls used. Cache reads are the part of the input the provider served
   * from its prompt cache, as each call's trace recorded it; informational, never billed apart.
   */
  async objectiveUsage(objectiveId: string): Promise<{ calls: number; inputTokens: number; cacheReadTokens: number; outputTokens: number }> {
    const [row] = await this.db.select({
      calls: sql<number>`count(*)::int`,
      inputTokens: sql<string>`coalesce(sum(coalesce(${agentObjectiveModelCalls.actualInputTokens}, 0)), 0)::text`,
      cacheReadTokens: sql<string>`coalesce(sum(case when ${agentObjectiveModelCalls.actualInputTokens} is not null and jsonb_typeof(${agentLlmCalls.diagnostics}->'cacheReadTokens') = 'number'
        then (${agentLlmCalls.diagnostics}->>'cacheReadTokens')::bigint else 0 end), 0)::text`,
      outputTokens: sql<string>`coalesce(sum(coalesce(${agentObjectiveModelCalls.actualOutputTokens}, 0)), 0)::text`,
    }).from(agentObjectiveModelCalls)
      .leftJoin(agentLlmCalls, eq(agentLlmCalls.id, agentObjectiveModelCalls.callId))
      .where(eq(agentObjectiveModelCalls.objectiveId, objectiveId))
    return { calls: Number(row?.calls ?? 0), inputTokens: Number(row?.inputTokens ?? 0), cacheReadTokens: Number(row?.cacheReadTokens ?? 0), outputTokens: Number(row?.outputTokens ?? 0) }
  }

  async reconcileSettledTraces(input: { limit: number }): Promise<number> {
    const limit = Math.max(0, Math.min(1000, Math.floor(input.limit)))
    if (!limit) return 0
    const rows = await this.db.select({
      callId: agentObjectiveModelCalls.callId,
      inputTokens: agentLlmCalls.inputTokens,
      outputTokens: agentLlmCalls.outputTokens,
      diagnostics: agentLlmCalls.diagnostics,
    }).from(agentObjectiveModelCalls)
      .innerJoin(agentSessions, eq(agentSessions.id, agentObjectiveModelCalls.sessionId))
      .innerJoin(agentLlmCalls, and(
        eq(agentLlmCalls.id, agentObjectiveModelCalls.callId),
        eq(agentLlmCalls.runId, agentObjectiveModelCalls.runId),
        eq(agentLlmCalls.threadId, agentSessions.threadId),
        eq(agentLlmCalls.accountId, agentSessions.accountId),
      ))
      .where(and(
        inArray(agentObjectiveModelCalls.status, ['held', 'unknown']),
        sql`${agentLlmCalls.finishReason} is distinct from 'pending'`,
        sql`(
          (${agentLlmCalls.inputTokens} is not null and ${agentLlmCalls.outputTokens} is not null
            and (${agentLlmCalls.finishReason} is not null or ${agentLlmCalls.errorCode} is not null))
          or ${agentLlmCalls.diagnostics}->>'providerRequestStarted' = 'false'
          or ${agentLlmCalls.diagnostics}->>'requestOutcome' in ('not_sent', 'rejected')
        )`,
      )).orderBy(asc(agentObjectiveModelCalls.createdAt)).limit(limit)

    let reconciled = 0
    for (const row of rows) {
      const diagnostics = row.diagnostics as Record<string, unknown> | null
      const definitelyNotAccepted = diagnostics?.providerRequestStarted === false
        || diagnostics?.requestOutcome === 'not_sent' || diagnostics?.requestOutcome === 'rejected'
      if (definitelyNotAccepted) {
        await this.settle({ callId: row.callId, status: 'released' })
      } else if (row.inputTokens !== null && row.outputTokens !== null) {
        await this.settle({ callId: row.callId, status: 'settled', inputTokens: row.inputTokens, outputTokens: row.outputTokens })
      } else continue
      reconciled += 1
    }
    return reconciled
  }

  async markStaleUnknown(input: { before: Date; limit: number }): Promise<number> {
    return this.db.transaction(async tx => {
      const rows = await tx.select({ callId: agentObjectiveModelCalls.callId, priced: agentObjectiveModelCalls.priced }).from(agentObjectiveModelCalls)
        .where(and(eq(agentObjectiveModelCalls.status, 'held'), sql`${agentObjectiveModelCalls.leaseUntil} <= ${input.before.toISOString()}`))
        .orderBy(agentObjectiveModelCalls.leaseUntil).limit(Math.max(0, Math.min(1000, input.limit))).for('update', { skipLocked: true })
      // An unpriced call reserved nothing; its lost outcome has nothing to reconcile.
      for (const row of rows) await tx.update(agentObjectiveModelCalls).set({ status: row.priced ? 'unknown' : 'released', settledAt: new Date() }).where(eq(agentObjectiveModelCalls.callId, row.callId))
      return rows.length
    })
  }
}
