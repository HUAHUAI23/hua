import { and, eq, inArray } from 'drizzle-orm'
import { knowledgeRelationEndpoints, type KnowledgeCandidatePayload, type KnowledgeCandidateIssue } from '@mina/contracts/modules/knowledge'
import type { MinaDbTransaction } from '../../../db/client'
import { knowledgeImportCandidates as candidates, knowledgeImports as imports, knowledgeJobs as jobs, knowledgeSourceSpans as spans } from '../../../db/knowledge-schema'
import { checkCandidateEvidence, candidateSemanticFingerprint, type CheckedKnowledgeCandidate } from '../domain/extraction-candidates'
import { invalidDatabaseJsonPath } from '../domain/database-json'
import { knowledgeError } from '../knowledge-error'
import { conflict, notFound } from './knowledge-db.helpers'
import { KnowledgeExtractionInputSchema } from './knowledge-extraction.repository'
import { knowledgeCandidateDto as dto } from './knowledge-candidate-read'

type Stored = CheckedKnowledgeCandidate & { curatorEdited?: boolean }
export async function lockKnowledgeCandidate(tx: MinaDbTransaction, importId: string, id: string, revision: number) {
  const [record] = await tx.select().from(imports).where(eq(imports.id, importId)).for('update')
  if (!record) throw notFound()
  const [row] = await tx.select().from(candidates).where(and(eq(candidates.importId, importId), eq(candidates.id, id))).for('update')
  if (!row) throw notFound()
  if (row.revision !== revision) throw conflict(row.revision)
  if (row.decision === 'accepted') throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'Accepted candidates are immutable. Edit their materialized draft as a new version.')
  if (row.supersededByRestructureId) throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'This candidate was replaced by a split or merge. Continue with its replacement candidates.')
  return { record, row }
}
export async function validateKnowledgeCandidate(tx: MinaDbTransaction, record: typeof imports.$inferSelect, row: typeof candidates.$inferSelect, proposal: KnowledgeCandidatePayload, curatorEdit = false, endpointOverrides: readonly { temporaryKey: string; decision: string; proposal: KnowledgeCandidatePayload | null }[] = []): Promise<Stored> {
  const invalidPath = invalidDatabaseJsonPath(proposal)
  if (invalidPath !== null) throw knowledgeError('KNOWLEDGE_CONDITION_INVALID', 'Candidate text contains unsupported Unicode or JSON values.', { path: invalidPath })
  if (proposal.key !== row.temporaryKey || proposal.kind !== row.kind) throw knowledgeError('KNOWLEDGE_REVISION_CONFLICT', 'Candidate identity cannot be changed.')
  const stored = row.payloadJson as Stored, edited = curatorEdit || stored.curatorEdited === true
  const [job] = await tx.select({ input: jobs.inputSnapshot }).from(jobs).where(eq(jobs.id, record.jobId))
  const input = KnowledgeExtractionInputSchema.parse(job!.input)
  const sourceSpans = await tx.select({ id: spans.id, quote: spans.quote }).from(spans).where(eq(spans.documentVersionId, record.documentVersionId))
  const window = input.windows.find(window => row.temporaryKey.startsWith(`${window.key}:`))
  const scope = new Set(edited ? sourceSpans.map(span => span.id) : [...(window?.ownedSpanIds ?? []), ...(window?.contextSpanIds ?? [])])
  const checked = checkCandidateEvidence(proposal, { spans: sourceSpans.filter(span => scope.has(span.id)), ownedSpanIds: edited ? [...scope] : window?.ownedSpanIds ?? [] }, edited ? 'curator' : 'model')
  const issues = checked.issues
  // Import acceptance cannot certify invented media experiments. Such metadata
  // can be entered explicitly on the resulting content version after review.
  if (proposal.kind === 'entity' && proposal.content.validation.level !== 'unverified' && !issues.some(issue => issue.code === 'UNVERIFIED_CLAIM')) issues.push({ code: 'UNVERIFIED_CLAIM', path: 'content.validation' })
  if (!edited) issues.push(...stored.issues.filter(issue => issue.code === 'DUPLICATE_TEMPORARY_KEY' || issue.code === 'MISSING_ENDPOINT'))
  if (proposal.kind === 'relation') {
    const endpoints = await tx.select().from(candidates).where(and(eq(candidates.importId, record.id), inArray(candidates.temporaryKey, [proposal.fromKey, proposal.toKey])))
    for (const [path, key] of [['fromKey', proposal.fromKey], ['toKey', proposal.toKey]] as const) {
      const endpoint = endpointOverrides.find(endpoint => endpoint.temporaryKey === key) ?? endpoints.find(endpoint => endpoint.temporaryKey === key), value = endpoint ? ('proposal' in endpoint ? endpoint.proposal : dto(endpoint).proposal) : null
      if (!endpoint || endpoint.decision === 'rejected' || !value || value.kind !== 'entity') issues.push({ code: 'MISSING_ENDPOINT', path })
      else if (!(path === 'fromKey' ? knowledgeRelationEndpoints[proposal.relationType].from : knowledgeRelationEndpoints[proposal.relationType].to).includes(value.entityKind)) issues.push({ code: 'INVALID_ENDPOINT_KIND', path })
    }
    if (proposal.fromKey === proposal.toKey) issues.push({ code: 'SELF_RELATION', path: 'toKey' })
  }
  const others = await tx.select().from(candidates).where(eq(candidates.importId, record.id)), fingerprint = candidateSemanticFingerprint(checked.proposal)
  const duplicateCandidateKeys = others.filter(other => { const candidate = dto(other); return other.id !== row.id && !other.supersededByRestructureId && candidate.proposal && candidateSemanticFingerprint(candidate.proposal) === fingerprint }).map(other => other.temporaryKey)
  return { ...stored, ...checked, temporaryKey: row.temporaryKey, kind: row.kind as 'entity' | 'relation', issues, curatorEdited: edited, duplicateCandidateKeys }
}
export const blockedKnowledgeCandidate = (issues: KnowledgeCandidateIssue[]) => knowledgeError('KNOWLEDGE_CONDITION_INVALID', 'Resolve the candidate validation issues before accepting it.', { issues: JSON.stringify(issues) })
