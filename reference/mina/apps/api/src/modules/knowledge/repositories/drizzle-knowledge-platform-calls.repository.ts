import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { MinaDbClient } from '../../../db/client'
import { knowledgePlatformCalls as calls, knowledgePlatformBindingVersions as secrets, knowledgeRetrievals as retrievals, knowledgeRunBindings as bindings, knowledgeReleases as releases } from '../../../db/knowledge-schema'
import { knowledgeError } from '../knowledge-error'
import { newId } from './knowledge-db.helpers'
import { lockKnowledgeLease } from './drizzle-knowledge-jobs.repository'
import { knowledgeChargedCost as charged, knowledgeDailyBudgetWindow, lockKnowledgeBudget } from './knowledge-call-cost'
import type { KnowledgeLease } from './knowledge-jobs.repository'
import type { KnowledgeCallOwner, KnowledgeCallReceipt, KnowledgeCallReservation, KnowledgeCallResult, KnowledgePlatformCallsRepository, ReservedKnowledgeCall } from './knowledge-platform-calls.repository'

const ownerFilter = (owner: KnowledgeCallOwner) => and(eq(calls.id, owner.id), eq(calls.dispatchToken, owner.token))
const safeCode = (code: string) => /^[A-Z][A-Z0-9_]{0,79}$/.test(code) ? code : 'KNOWLEDGE_PROVIDER_FAILED'

export class DrizzleKnowledgePlatformCallsRepository implements KnowledgePlatformCallsRepository {
  constructor(private readonly db: MinaDbClient) {}
  async reserve(input: KnowledgeCallReservation): Promise<ReservedKnowledgeCall> {
    if (![input.dailyBudgetUsd, input.jobBudgetUsd, input.profile.parameters.maxCallUsd].every(value => Number.isFinite(value) && value > 0)) throw knowledgeError('KNOWLEDGE_BUDGET_EXCEEDED', 'Knowledge model budgets must be configured.')
    await this.recoverExpired()
    return this.db.transaction(async tx => {
      if (input.lease) await lockKnowledgeLease(tx, input.lease)
      // All instances share the ledger lock; separate schemas used by tests do not.
      await tx.execute(lockKnowledgeBudget)
      const [existing] = await tx.select().from(calls).where(eq(calls.requestKey, input.requestKey)).for('update')
      if (existing) {
        if (existing.inputHash !== input.inputHash || existing.modelProfileVersionId !== input.profile.id || existing.purpose !== input.purpose || existing.jobId !== (input.lease?.jobId ?? null) || existing.retrievalId !== (input.retrievalId ?? null)) throw knowledgeError('KNOWLEDGE_REVISION_CONFLICT', 'The model request key belongs to different immutable inputs.')
        if (existing.state === 'succeeded' && existing.resultJson) return { kind: 'cached', result: existing.resultJson as KnowledgeCallResult }
        if (existing.dispatchedAt || existing.state === 'pending') throw knowledgeError('KNOWLEDGE_UNAVAILABLE', 'The previous model request is pending or has an uncertain receipt; it cannot be sent again.')
      }
      const [usage] = await tx.select({ daily: sql<string>`coalesce(sum(${charged}) filter (where ${knowledgeDailyBudgetWindow}),0)`, job: input.lease ? sql<string>`coalesce(sum(${charged}) filter (where ${calls.jobId} = ${input.lease.jobId}),0)` : sql<string>`0` }).from(calls)
      const reserved = input.profile.parameters.maxCallUsd
      if (Number(usage!.daily) + reserved > input.dailyBudgetUsd + 1e-9 || input.lease && Number(usage!.job) + reserved > input.jobBudgetUsd + 1e-9) throw knowledgeError('KNOWLEDGE_BUDGET_EXCEEDED', 'The platform or task model budget is exhausted.')
      const token = crypto.randomUUID(), now = new Date(), deadlineAt = new Date(now.getTime() + input.profile.parameters.timeoutMs + 30_000)
      const execution = { state: 'pending', dispatchToken: token, startedAt: now, deadlineAt, finishedAt: null, errorCode: null, costEstimate: null, usageSource: 'unknown' }
      const id = existing?.id ?? newId('kpc')
      if (existing) await tx.update(calls).set(execution).where(eq(calls.id, id))
      else await tx.insert(calls).values({ id, ...execution, jobId: input.lease?.jobId ?? null, retrievalId: input.retrievalId ?? null, purpose: input.purpose, bindingVersionId: input.profile.bindingVersionId, modelProfileVersionId: input.profile.id, requestKey: input.requestKey, inputHash: input.inputHash, reservedUsd: String(reserved) })
      return { kind: 'owner', owner: { id, token } }
    })
  }
  async dispatch(owner: KnowledgeCallOwner, lease?: KnowledgeLease) {
    await this.db.transaction(async tx => {
      if (lease) await lockKnowledgeLease(tx, lease)
      const [call] = await tx.select().from(calls).where(and(ownerFilter(owner), eq(calls.state, 'pending'), isNull(calls.dispatchedAt), sql`${calls.deadlineAt} > clock_timestamp()`)).for('update')
      if (!call) throw knowledgeError('KNOWLEDGE_LEASE_LOST', 'The model request no longer owns its reservation.')
      if (call.retrievalId) {
        const [release] = await tx.select({ revokedAt: releases.revokedAt }).from(retrievals).innerJoin(bindings, eq(bindings.id, retrievals.bindingId)).innerJoin(releases, eq(releases.id, bindings.releaseId)).where(eq(retrievals.id, call.retrievalId)).for('share', { of: releases })
        if (!release || release.revokedAt) throw knowledgeError('KNOWLEDGE_RELEASE_REVOKED', 'The fixed release was revoked before model dispatch.')
      }
      // A revoke and dispatch serialize on this exact historical credential.
      const [secret] = await tx.select().from(secrets).where(eq(secrets.id, call.bindingVersionId)).for('share')
      if (!secret || secret.revokedAt) throw knowledgeError('KNOWLEDGE_CONFIG_MISSING', 'The pinned model credential was revoked.')
      await tx.update(calls).set({ dispatchedAt: sql`clock_timestamp()` }).where(ownerFilter(owner))
    })
  }
  async succeed(owner: KnowledgeCallOwner, receipt: KnowledgeCallReceipt) {
    // Receipts remain recordable after job cancellation or lease loss. Only the
    // separately fenced artifact transaction may publish the result to a job.
    const [row] = await this.db.update(calls).set({ state: 'succeeded', resultJson: receipt.result, inputTokens: receipt.inputTokens, outputTokens: receipt.outputTokens, costEstimate: String(receipt.costUsd), usageSource: receipt.usageSource, providerRequestId: receipt.providerRequestId, finishedAt: sql`clock_timestamp()`, errorCode: null }).where(and(ownerFilter(owner), inArray(calls.state, ['pending', 'unknown']), sql`${calls.dispatchedAt} is not null`)).returning({ id: calls.id })
    if (!row) throw knowledgeError('KNOWLEDGE_LEASE_LOST', 'The model receipt no longer owns its reservation.')
  }
  async fail(owner: KnowledgeCallOwner, errorCode: string) {
    await this.db.update(calls).set({ state: sql`case when ${calls.dispatchedAt} is null then 'canceled' else 'unknown' end`, costEstimate: sql`case when ${calls.dispatchedAt} is null then 0 else null end`, usageSource: sql`case when ${calls.dispatchedAt} is null then 'estimate' else 'unknown' end`, finishedAt: sql`clock_timestamp()`, errorCode: safeCode(errorCode) }).where(and(ownerFilter(owner), eq(calls.state, 'pending')))
  }
  async recoverExpired() {
    await this.db.update(calls).set({ state: sql`case when ${calls.dispatchedAt} is null then 'canceled' else 'unknown' end`, costEstimate: sql`case when ${calls.dispatchedAt} is null then 0 else null end`, usageSource: sql`case when ${calls.dispatchedAt} is null then 'estimate' else 'unknown' end`, finishedAt: sql`clock_timestamp()`, errorCode: 'KNOWLEDGE_RECEIPT_EXPIRED' }).where(and(eq(calls.state, 'pending'), sql`${calls.deadlineAt} < clock_timestamp()`))
  }
}
