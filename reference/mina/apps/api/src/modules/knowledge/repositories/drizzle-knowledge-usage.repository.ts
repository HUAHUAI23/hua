import { and, count, desc, eq, sql } from 'drizzle-orm'
import { KnowledgeUsageCallSchema, type KnowledgeReconcileCost, type KnowledgeUsageListQuery } from '@mina/contracts/modules/knowledge'
import type { MinaDbClient } from '../../../db/client'
import { knowledgePlatformCalls as calls } from '../../../db/knowledge-schema'
import { contentFingerprint } from '../domain/content-fingerprint'
import { invalidDatabaseJsonPath } from '../domain/database-json'
import { knowledgeError } from '../knowledge-error'
import { audit, notFound } from './knowledge-db.helpers'
import { knowledgeChargedCost, knowledgeDailyBudgetWindow, knowledgeToday, knowledgeUnsettledCost, lockKnowledgeBudget } from './knowledge-call-cost'
import type { KnowledgeUsageRepository } from './knowledge-usage.repository'
import type { KnowledgeWriteActor } from './knowledge-content.repository'

const fields = {
  id: calls.id, jobId: calls.jobId, purpose: calls.purpose, modelProfileVersionId: calls.modelProfileVersionId, state: calls.state,
  inputTokens: calls.inputTokens, outputTokens: calls.outputTokens, costEstimate: calls.costEstimate, usageSource: calls.usageSource, reservedUsd: calls.reservedUsd,
  providerRequestId: calls.providerRequestId, startedAt: calls.startedAt, dispatchedAt: calls.dispatchedAt, finishedAt: calls.finishedAt, errorCode: calls.errorCode,
  costReconciledAt: calls.costReconciledAt, costReconciledBy: calls.costReconciledBy, costReconciliation: calls.costReconciliation,
}
type UsageRow = Pick<typeof calls.$inferSelect, keyof typeof fields>
const fingerprint = (row: UsageRow) => contentFingerprint({ id: row.id, state: row.state, cost: row.costEstimate, input: row.inputTokens, output: row.outputTokens, source: row.usageSource, finished: row.finishedAt?.toISOString() ?? null, reconciledAt: row.costReconciledAt?.toISOString() ?? null, reconciledBy: row.costReconciledBy, reconciliation: row.costReconciliation })
const dto = (row: UsageRow) => KnowledgeUsageCallSchema.parse({
  id: row.id, jobId: row.jobId, purpose: row.purpose, profileVersionId: row.modelProfileVersionId, state: row.state,
  inputTokens: row.inputTokens, outputTokens: row.outputTokens, costUsd: row.costEstimate === null ? null : Number(row.costEstimate), usageSource: row.usageSource, reservedUsd: Number(row.reservedUsd),
  providerRequestId: row.providerRequestId, startedAt: row.startedAt.toISOString(), dispatchedAt: row.dispatchedAt?.toISOString() ?? null, finishedAt: row.finishedAt?.toISOString() ?? null, errorCode: row.errorCode,
  reconciliation: row.costReconciledAt ? { ...(row.costReconciliation as object), operatorId: row.costReconciledBy, recordedAt: row.costReconciledAt.toISOString() } : null, receiptFingerprint: fingerprint(row),
})
export class DrizzleKnowledgeUsageRepository implements KnowledgeUsageRepository {
  constructor(private readonly db: MinaDbClient) {}
  async get(id: string) { const [row] = await this.db.select(fields).from(calls).where(eq(calls.id, id)); return row ? dto(row) : undefined }
  async list(query: KnowledgeUsageListQuery) {
    const where = and(query.purpose ? eq(calls.purpose, query.purpose) : undefined, query.state ? eq(calls.state, query.state) : undefined, query.jobId ? eq(calls.jobId, query.jobId) : undefined)
    const [rows, totals] = await Promise.all([this.db.select(fields).from(calls).where(where).orderBy(desc(calls.startedAt), desc(calls.id)).limit(query.pageSize).offset((query.page - 1) * query.pageSize), this.db.select({ total: count() }).from(calls).where(where)])
    return { items: rows.map(dto), total: totals[0]!.total, page: query.page, pageSize: query.pageSize }
  }
  async summary() {
    const [row] = await this.db.select({
      currentDailyBudgetUsageUsd: sql<string>`coalesce(sum(${knowledgeChargedCost}) filter (where ${knowledgeDailyBudgetWindow}),0)`,
      recordedCostTodayUsd: sql<string>`coalesce(sum(${calls.costEstimate}) filter (where ${knowledgeToday}),0)`,
      unresolvedReservedUsd: sql<string>`coalesce(sum(${knowledgeChargedCost}) filter (where ${knowledgeUnsettledCost}),0)`,
      unknownReceiptCount: sql<number>`count(*) filter (where ${calls.state}='unknown')::int`,
      callsToday: sql<number>`count(*) filter (where ${knowledgeToday})::int`,
    }).from(calls)
    return { currentDailyBudgetUsageUsd: Number(row!.currentDailyBudgetUsageUsd), recordedCostTodayUsd: Number(row!.recordedCostTodayUsd), unresolvedReservedUsd: Number(row!.unresolvedReservedUsd), unknownReceiptCount: row!.unknownReceiptCount, callsToday: row!.callsToday }
  }
  async reconcile(id: string, input: KnowledgeReconcileCost, actor: KnowledgeWriteActor) {
    if (invalidDatabaseJsonPath(input) !== null) throw knowledgeError('KNOWLEDGE_CONDITION_INVALID', 'The reconciliation contains unsupported text.')
    return this.db.transaction(async tx => {
      await tx.execute(lockKnowledgeBudget)
      const [row] = await tx.select(fields).from(calls).where(eq(calls.id, id)).for('update'); if (!row) throw notFound()
      if (fingerprint(row) !== input.expectedFingerprint) throw knowledgeError('KNOWLEDGE_REVISION_CONFLICT', 'The call receipt changed. Review its latest cost before reconciling.')
      if (row.state !== 'unknown' || !row.dispatchedAt) throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'Only an uncertain dispatched call can be reconciled manually.')
      const reconciliation = { costUsd: input.costUsd, reference: input.reference, reason: input.reason }
      const [updated] = await tx.update(calls).set({ costEstimate: String(input.costUsd), usageSource: 'estimate', costReconciledAt: new Date(), costReconciledBy: actor.userId, costReconciliation: reconciliation }).where(eq(calls.id, id)).returning(fields)
      // Receipt state and result remain unknown. A later exact provider receipt
      // may still arrive and supersede this operator-declared cost estimate.
      await audit(tx, actor, 'platform-call.reconcile-cost', 'platform_call', id, fingerprint(row), fingerprint(updated!), {
        previous: { costUsd: row.costEstimate, usageSource: row.usageSource, reconciliation: row.costReconciliation, operatorId: row.costReconciledBy, recordedAt: row.costReconciledAt?.toISOString() ?? null },
        next: reconciliation,
      })
      return dto(updated!)
    })
  }
}
