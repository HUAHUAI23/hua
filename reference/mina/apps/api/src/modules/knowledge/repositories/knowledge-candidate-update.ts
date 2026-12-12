import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { KnowledgeCandidateMatchesSchema, KnowledgeCandidateUpdatePreviewSchema, KnowledgeEntityContentSchema, type KnowledgeCandidateUpdateRequest } from '@mina/contracts/modules/knowledge'
import type { MinaDbTransaction } from '../../../db/client'
import { knowledgeImportCandidates as candidates, knowledgeDocuments as documents, knowledgeDocumentVersions as documentVersions, knowledgeBases as bases, knowledgeBaseVersions as baseVersions, knowledgeEntities as entities, knowledgeEntityVersions as versions, knowledgeGraphState as graphState, knowledgeRelations as relations, knowledgeRelationVersions as relationVersions, knowledgeReleaseEntities as releaseEntities, knowledgeEvaluationCases as cases, knowledgeEvaluationCaseVersions as caseVersions } from '../../../db/knowledge-schema'
import { candidateMatchTerms, changedKnowledgeFields, compareKnowledgeCandidate } from '../domain/candidate-matches'
import { contentFingerprint } from '../domain/content-fingerprint'
import { knowledgeError } from '../knowledge-error'
import { conflict, graphLock, notFound, type KnowledgeDb } from './knowledge-db.helpers'
import { lockKnowledgeCandidate, validateKnowledgeCandidate, blockedKnowledgeCandidate } from './knowledge-candidate-write'
import { knowledgeCandidateDto, readKnowledgeCandidate } from './knowledge-candidate-read'
import { readKnowledgeEntityContent, readKnowledgeEntityContents } from './knowledge-entity-read'
import { knowledgeSourceSpans as spans } from '../../../db/knowledge-schema'

/** Lexical suggestions are bounded and never presented as embedding similarity. */
export async function matchKnowledgeCandidate(db: KnowledgeDb, importId: string, id: string, limit: number) {
  const candidate = await readKnowledgeCandidate(db, id)
  if (!candidate || candidate.importId !== importId) throw notFound()
  const proposal = candidate.proposal
  if (proposal?.kind !== 'entity') throw knowledgeError('KNOWLEDGE_CONDITION_INVALID', 'Choose a valid entity candidate to compare existing entries.')
  const terms = candidateMatchTerms(proposal.content), searchable = sql`lower(${versions.title} || ' ' || array_to_string(${versions.aliases}, ' ') || ' ' || ${versions.summary})`
  const rows = await db.select({ entityId: entities.id, versionId: versions.id, revision: entities.revision, primaryBaseId: entities.primaryBaseId, baseName: baseVersions.name, kind: entities.kind, title: versions.title, summary: versions.summary }).from(entities)
    .innerJoin(versions, eq(versions.id, entities.headVersionId)).innerJoin(bases, eq(bases.id, entities.primaryBaseId)).innerJoin(baseVersions, eq(baseVersions.id, bases.headVersionId))
    .where(and(eq(entities.kind, proposal.entityKind), isNull(entities.archivedAt), isNull(entities.mergedIntoId), isNull(bases.archivedAt), or(...terms.map(term => sql`strpos(${searchable}, ${term}) > 0`))))
    .orderBy(desc(sql`lower(btrim(${versions.title})) = ${proposal.content.title.toLowerCase().trim()}`), asc(entities.id)).limit(501)
  const examined = rows.slice(0, 500), contents = await readKnowledgeEntityContents(db, examined.map(row => row.versionId)), rank = { exact_content: 0, title_or_alias: 1, related_words: 2 }
  const items = examined.map(row => ({ ...row, ...compareKnowledgeCandidate(proposal, contents.get(row.versionId)!) })).sort((a, b) => rank[a.match] - rank[b.match] || b.matchedTerms.length - a.matchedTerms.length || a.entityId.localeCompare(b.entityId)).slice(0, limit)
  return KnowledgeCandidateMatchesSchema.parse({ candidateRevision: candidate.revision, items, examined: examined.length, truncated: rows.length > 500 })
}

/** The same locked calculation drives preview and commit. No version is written here. */
export async function prepareKnowledgeCandidateUpdate(tx: MinaDbTransaction, importId: string, id: string, request: KnowledgeCandidateUpdateRequest) {
  await graphLock(tx)
  const { record, row } = await lockKnowledgeCandidate(tx, importId, id, request.expectedRevision)
  if (row.decision === 'rejected') throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'Reopen this rejected candidate before accepting it.')
  const current = knowledgeCandidateDto(row)
  if (current.proposal?.kind !== 'entity') throw knowledgeError('KNOWLEDGE_CONDITION_INVALID', 'Only an entity candidate can update an existing entry.')
  const payload = await validateKnowledgeCandidate(tx, record, row, current.proposal)
  if (payload.issues.length) throw blockedKnowledgeCandidate(payload.issues)
  const proposal = payload.proposal!
  if (proposal.kind !== 'entity') throw notFound()
  const [target] = await tx.select().from(entities).where(eq(entities.id, request.targetEntityId)).for('update')
  if (!target) throw notFound()
  if (target.revision !== request.expectedTargetRevision) throw conflict(target.revision)
  if (target.archivedAt || target.mergedIntoId || !target.headVersionId) throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'Choose an active target entry.')
  if (target.kind !== proposal.entityKind) throw knowledgeError('KNOWLEDGE_CONDITION_INVALID', 'The candidate and target must have the same entry type.')
  const [source] = await tx.select({ baseId: documents.baseId, archivedAt: documents.archivedAt }).from(documentVersions).innerJoin(documents, eq(documents.id, documentVersions.documentId)).where(eq(documentVersions.id, record.documentVersionId)).for('share')
  const baseIds = [...new Set([source!.baseId, target.primaryBaseId])]
  const availableBases = await tx.select({ id: bases.id, name: baseVersions.name, archivedAt: bases.archivedAt }).from(bases).innerJoin(baseVersions, eq(baseVersions.id, bases.headVersionId)).where(or(...baseIds.map(id => eq(bases.id, id)))).for('share')
  if (source!.archivedAt || availableBases.length !== baseIds.length || availableBases.some(base => base.archivedAt)) throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'The source and target knowledge bases must remain active.')
  const [head] = await tx.select().from(versions).where(eq(versions.id, target.headVersionId))
  const content = (await readKnowledgeEntityContent(tx, target.headVersionId))!
  const sources = request.sourcePolicy === 'candidate_only' ? proposal.content.sources : [...new Map([...content.sources, ...proposal.content.sources].map(source => [`${source.spanId}:${source.role}`, source])).values()]
  if (sources.length > 100) throw knowledgeError('KNOWLEDGE_CONDITION_INVALID', 'The combined evidence exceeds 100 passages. Curate the sources before updating this entry.')
  const proposed = KnowledgeEntityContentSchema.parse({ ...proposal.content, sources, validation: { level: 'unverified', artifactRefs: [], notes: proposal.content.validation.notes } })
  const sourceIds = [...new Set([...content.sources, ...proposed.sources].map(source => source.spanId))]
  const evidence = sourceIds.length ? await tx.select({ spanId: spans.id, quote: spans.quote, documentId: documentVersions.documentId, documentVersionId: documentVersions.id, documentTitle: documentVersions.title }).from(spans).innerJoin(documentVersions, eq(documentVersions.id, spans.documentVersionId)).where(inArray(spans.id, sourceIds)).orderBy(asc(spans.id)) : []
  const from = alias(versions, 'candidate_update_from'), to = alias(versions, 'candidate_update_to')
  const [edges, releases, evaluations, candidateRows, states] = await Promise.all([
    tx.select({ id: relations.id, headVersionId: relationVersions.id, revision: relations.revision, type: relations.type, fromEntityId: relations.fromEntityId, toEntityId: relations.toEntityId, fromTitle: from.title, toTitle: to.title, condition: relationVersions.conditionJson }).from(relations).innerJoin(relationVersions, eq(relationVersions.id, relations.headVersionId)).innerJoin(from, eq(from.id, relationVersions.fromVersionId)).innerJoin(to, eq(to.id, relationVersions.toVersionId)).where(and(isNull(relations.archivedAt), or(eq(relations.fromEntityId, target.id), eq(relations.toEntityId, target.id)))).orderBy(asc(relations.id)),
    tx.select({ id: releaseEntities.releaseId, versionId: releaseEntities.entityVersionId }).from(releaseEntities).where(eq(releaseEntities.entityId, target.id)).orderBy(asc(releaseEntities.releaseId)),
    tx.select({ id: cases.id, versionId: caseVersions.id }).from(cases).innerJoin(caseVersions, eq(caseVersions.id, cases.headVersionId)).where(or(sql`${target.id} = ANY(${caseVersions.expectedInclude})`, sql`${target.id} = ANY(${caseVersions.expectedExclude})`)).orderBy(asc(cases.id)),
    tx.select().from(candidates).where(and(eq(candidates.importId, importId), eq(candidates.kind, 'relation'))).orderBy(asc(candidates.id)),
    tx.select().from(graphState).where(eq(graphState.namespace, 'platform')),
  ])
  const candidateRelations = candidateRows.filter(item => { const value = knowledgeCandidateDto(item).proposal; return item.decision !== 'accepted' && item.decision !== 'rejected' && value?.kind === 'relation' && [value.fromKey, value.toKey].includes(row.temporaryKey) })
  const preview = { candidateId: id, temporaryKey: row.temporaryKey, request, target: { id: target.id, versionId: head!.id, version: head!.version, revision: target.revision, primaryBaseId: target.primaryBaseId, baseName: availableBases.find(base => base.id === target.primaryBaseId)!.name, kind: target.kind, content }, proposed, changedFields: changedKnowledgeFields(content, proposed), graphRevision: states[0]!.revision, relations: edges, releaseIds: releases.map(item => item.id), evaluationCaseIds: evaluations.map(item => item.id), candidateRelationIds: candidateRelations.map(item => item.id) }
  const fingerprint = contentFingerprint({ preview, evidence, payload, releases, evaluations, candidateRelations: candidateRelations.map(item => ({ id: item.id, revision: item.revision, payload: item.payloadJson, decision: item.decision })) })
  return { preview: KnowledgeCandidateUpdatePreviewSchema.parse({ ...preview, evidence, fingerprint }), row, payload, head: head! }
}
