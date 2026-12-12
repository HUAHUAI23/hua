import { asc, eq, sql } from 'drizzle-orm'
import { KnowledgeModelParametersSchema, KnowledgeRetryPreviewSchema } from '@mina/contracts/modules/knowledge'
import { knowledgeJobItems as items, knowledgeJobs as jobs, knowledgePlatformCalls as calls, knowledgeModelProfileVersions as profiles } from '../../../db/knowledge-schema'
import { contentFingerprint } from '../domain/content-fingerprint'
import { knowledgeModelRequestKey } from '../domain/model-request-key'
import { knowledgeError } from '../knowledge-error'
import type { KnowledgeDb } from './knowledge-db.helpers'

export async function knowledgeRetryPlan(db: KnowledgeDb, job: typeof jobs.$inferSelect, lockCalls = false) {
  if (!['failed', 'canceled'].includes(job.state)) throw knowledgeError('KNOWLEDGE_REVISION_CONFLICT', 'Only failed or canceled tasks can be retried.')
  const units = await db.select().from(items).where(eq(items.jobId, job.id)).orderBy(asc(items.itemKey))
  const query = db.select({ id: calls.id, requestKey: calls.requestKey, state: calls.state, dispatchedAt: calls.dispatchedAt, costEstimate: calls.costEstimate, costReconciledAt: calls.costReconciledAt, reservedUsd: calls.reservedUsd, usageSource: calls.usageSource,
    hasResult: sql<boolean>`${calls.resultJson} is not null`, unusableText: sql<boolean>`coalesce(${calls.resultJson} ? 'unusableTextJson',false)`,
  }).from(calls).where(eq(calls.jobId, job.id)).orderBy(asc(calls.id))
  const receipts = await (lockCalls ? query.for('update') : query)
  const profileId = (job.inputSnapshot as { profileVersionId?: unknown })?.profileVersionId
  const [profile] = typeof profileId === 'string' ? await db.select({ parameters: profiles.parameters }).from(profiles).where(eq(profiles.id, profileId)) : []
  const parameters = profile ? KnowledgeModelParametersSchema.parse(profile.parameters) : null
  const completedUnitKeys: string[] = [], resumeUnitKeys: string[] = [], newRequestUnitKeys: string[] = []
  const uncertainIds = new Set<string>(), unsentCallIds: string[] = []
  const generations = new Map<string, number>()
  for (const unit of units) {
    if (unit.state === 'succeeded') { completedUnitKeys.push(unit.itemKey); continue }
    resumeUnitKeys.push(unit.itemKey)
    const key = knowledgeModelRequestKey(job.kind, job.id, unit.itemKey, unit.callGeneration)
    const unitReceipts = receipts.filter(receipt => receipt.requestKey === key || receipt.requestKey.startsWith(`${key}:scene:`))
    const receiptUsable = (receipt: typeof receipts[number]) => receipt.state === 'succeeded' && receipt.hasResult && !receipt.unusableText && unit.errorCode !== 'KNOWLEDGE_EXTRACTION_RESPONSE_INVALID'
    const usable = unitReceipts.length > 0 && unitReceipts.every(receiptUsable)
    const resend = unitReceipts.some(receipt => receipt.dispatchedAt && !receiptUsable(receipt))
    for (const receipt of unitReceipts) {
      if (receipt.dispatchedAt && !receiptUsable(receipt) && ['pending', 'unknown'].includes(receipt.state)) uncertainIds.add(receipt.id)
      if (receipt.state === 'pending' && !receipt.dispatchedAt) unsentCallIds.push(receipt.id)
    }
    generations.set(unit.itemKey, unit.callGeneration + (resend ? 1 : 0))
    if (job.kind !== 'ingest' && !(['index', 'evaluate'].includes(job.kind) && (unit.itemKey === 'finalize' || !profileId)) && !usable) newRequestUnitKeys.push(unit.itemKey)
  }
  const uncertainCalls = receipts.filter(receipt => uncertainIds.has(receipt.id)).map(receipt => ({ id: receipt.id, state: receipt.state as 'pending' | 'unknown', reservedUsd: Number(receipt.costReconciledAt ? receipt.costEstimate : receipt.reservedUsd) }))
  const previousKnownCostUsd = receipts.reduce((total, receipt) => total + (receipt.costEstimate === null ? 0 : Number(receipt.costEstimate)), 0)
  const maximumAdditionalUsd = job.kind === 'ingest' || ['index', 'evaluate'].includes(job.kind) && !profileId ? 0 : parameters ? Math.ceil(newRequestUnitKeys.length * parameters.maxCallUsd * (job.kind === 'evaluate' ? 8 : 1) * 1e9) / 1e9 : null
  const fingerprint = contentFingerprint({ jobId: job.id, state: job.state, attempt: job.attempt, canceledAt: job.cancelRequestedAt?.toISOString() ?? null,
    units: units.map(unit => ({ id: unit.id, state: unit.state, attempt: unit.attempt, generation: unit.callGeneration, errorCode: unit.errorCode, resultRef: unit.resultRef })),
    receipts: receipts.map(receipt => ({ id: receipt.id, state: receipt.state, sent: receipt.dispatchedAt?.toISOString() ?? null, cost: receipt.costEstimate, usageSource: receipt.usageSource, result: receipt.hasResult, unusableText: receipt.unusableText })), maximumAdditionalUsd,
  })
  const preview = KnowledgeRetryPreviewSchema.parse({ jobId: job.id, fingerprint, completedUnitKeys, resumeUnitKeys, newRequestUnitKeys, uncertainCalls, previousKnownCostUsd, maximumAdditionalUsd, requiresConfirmation: uncertainCalls.length > 0 || newRequestUnitKeys.length > 0 && Boolean(profile || receipts.length) })
  return { preview, generations, unsentCallIds }
}
