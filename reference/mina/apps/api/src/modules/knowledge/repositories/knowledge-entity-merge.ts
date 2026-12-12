import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm'
import { KnowledgeEntityContentSchema, KnowledgeEntityMergePreviewSchema, KnowledgeEntityMergeResultSchema, type KnowledgeEntityMergeRequest, type KnowledgeApplyEntityMerge, type KnowledgeEntityMergePreview } from '@mina/contracts/modules/knowledge'
import type { MinaDbClient, MinaDbTransaction } from '../../../db/client'
import { knowledgeEntities as entities, knowledgeEntityVersions as versions, knowledgeBases as bases, knowledgeBaseVersions as baseVersions, knowledgeRelations as relations, knowledgeRelationVersions as relationVersions, knowledgeReleaseEntities as releaseEntities, knowledgeReleaseRelations as releaseRelations, knowledgeEvaluationCases as cases, knowledgeEvaluationCaseVersions as caseVersions, knowledgeSourceSpans as spans, knowledgeDocumentVersions as documents, knowledgeAuditEvents as audits } from '../../../db/knowledge-schema'
import { contentFingerprint } from '../domain/content-fingerprint'
import { validateGraph, type GraphRelation } from '../domain/graph-rules'
import { invalidDatabaseJsonPath } from '../domain/database-json'
import { knowledgeError } from '../knowledge-error'
import { readKnowledgeEntityContents } from './knowledge-entity-read'
import { insertKnowledgeEntityVersion } from './knowledge-entity-write'
import { loadKnowledgeGraph, insertKnowledgeRelationVersion } from './drizzle-knowledge-graph.repository'
import { applyMergeCandidates, prepareMergeCandidates } from './knowledge-merge-candidates'
import { audit, bumpGraph, conflict, graphLock, notFound, type KnowledgeDb } from './knowledge-db.helpers'
import type { KnowledgeWriteActor } from './knowledge-content.repository'

const operationId = (request: KnowledgeEntityMergeRequest) => `kem_${request.operationKey}`
async function existing(db: KnowledgeDb, request: KnowledgeEntityMergeRequest) {
  const [row] = await db.select().from(audits).where(eq(audits.id, operationId(request)))
  if (!row) return
  const result = KnowledgeEntityMergeResultSchema.parse(row.metadata)
  if (contentFingerprint(result.preview.request) !== contentFingerprint(request)) throw conflict(result.preview.target.revision)
  return result
}
async function prepare(tx: MinaDbTransaction, request: KnowledgeEntityMergeRequest) {
  const inputPath = invalidDatabaseJsonPath(request)
  if (inputPath !== null) throw knowledgeError('KNOWLEDGE_CONDITION_INVALID', 'Merge content contains unsupported text.', { path: inputPath })
  const ids = [request.target.id, ...request.sources.map(item => item.id)], selected = new Set(ids)
  const candidatePlan = await prepareMergeCandidates(tx, request)
  const rows = await tx.select().from(entities).where(inArray(entities.id, ids)).orderBy(asc(entities.id)).for('update')
  if (rows.length !== ids.length) throw notFound()
  for (const ref of [request.target, ...request.sources]) {
    const row = rows.find(row => row.id === ref.id)!
    if (row.revision !== ref.expectedRevision) throw conflict(row.revision)
    if (row.archivedAt || row.mergedIntoId || !row.headVersionId) throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'Only active entries can be merged.')
  }
  if (new Set(rows.map(row => row.kind)).size !== 1) throw knowledgeError('KNOWLEDGE_CONDITION_INVALID', 'Merge entries of the same kind.')
  const baseIds = [...new Set(rows.map(row => row.primaryBaseId))]
  const baseRows = await tx.select({ id: bases.id, archivedAt: bases.archivedAt, name: baseVersions.name }).from(bases).innerJoin(baseVersions, eq(baseVersions.id, bases.headVersionId)).where(inArray(bases.id, baseIds)).orderBy(asc(bases.id)).for('share')
  if (baseRows.some(row => row.archivedAt) || baseRows.length !== baseIds.length) throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'Merged entries must belong to active knowledge bases.')
  const heads = await tx.select().from(versions).where(inArray(versions.id, rows.map(row => row.headVersionId!)))
  const contents = await readKnowledgeEntityContents(tx, heads.map(row => row.id))
  const entries = ids.map(id => {
    const row = rows.find(row => row.id === id)!, head = heads.find(head => head.id === row.headVersionId)!
    return { id, versionId: head.id, version: head.version, revision: row.revision, primaryBaseId: row.primaryBaseId, baseName: baseRows.find(base => base.id === row.primaryBaseId)!.name, kind: row.kind, content: contents.get(head.id)! }
  })
  const target = entries[0]!, sources = entries.slice(1), absorbed = new Set(sources.map(row => row.id))
  const aliases = request.aliasesPolicy === 'curated' ? request.content.aliases : [...new Set([...request.content.aliases, ...entries.flatMap(item => [item.content.title, ...item.content.aliases])])].filter(alias => alias !== request.content.title)
  const sourceLinks = request.sourcesPolicy === 'curated' ? request.content.sources : [...new Map([...entries.flatMap(item => item.content.sources), ...request.content.sources].map(source => [`${source.spanId}:${source.role}`, source])).values()]
  const parsed = KnowledgeEntityContentSchema.safeParse({ ...request.content, aliases, sources: sourceLinks.sort((a, b) => `${a.spanId}:${a.role}`.localeCompare(`${b.spanId}:${b.role}`)), projections: [...request.content.projections].sort((a, b) => `${a.stage}:${a.slot}`.localeCompare(`${b.stage}:${b.slot}`)), extractorConfidence: null, validation: { level: 'unverified', artifactRefs: [], notes: request.content.validation.notes } })
  if (!parsed.success) throw knowledgeError('KNOWLEDGE_CONDITION_INVALID', 'Combined aliases or sources exceed the content limits. Curate the combined content explicitly.', { issues: JSON.stringify(parsed.error.issues) })
  const proposed = parsed.data
  if (target.kind !== 'concept' && !proposed.projections.length) throw knowledgeError('KNOWLEDGE_CONDITION_INVALID', 'Non-concept entries require a stage projection.')
  const sourceIds = [...new Set([...entries.flatMap(item => item.content.sources), ...proposed.sources].map(item => item.spanId))]
  const evidence = sourceIds.length ? await tx.select({ spanId: spans.id, quote: spans.quote, documentId: documents.documentId, documentVersionId: documents.id, documentTitle: documents.title }).from(spans).innerJoin(documents, eq(documents.id, spans.documentVersionId)).where(inArray(spans.id, sourceIds)).orderBy(asc(spans.id)) : []
  if (evidence.length !== sourceIds.length) throw knowledgeError('KNOWLEDGE_SOURCE_SPAN_INVALID', 'A merged evidence span was not found.')
  const graph = await loadKnowledgeGraph(tx), proposedVersionId = `kev_merge_${request.operationKey}`
  const affected = graph.relations.filter(edge => edge.type !== 'supersedes' && (selected.has(edge.fromEntityId) || selected.has(edge.toEntityId)))
  const relationHeads = affected.length ? await tx.select().from(relationVersions).where(inArray(relationVersions.id, graph.edges.filter(edge => affected.some(item => item.id === edge.id)).map(edge => edge.versionId))) : []
  const blockers = [...candidatePlan.blockers]
  const effects: KnowledgeEntityMergePreview['relations'] = affected.map((before, index) => {
    const identity = graph.edges.find(item => item.id === before.id)!, choice = request.relations.find(item => item.id === before.id)
    if (choice && choice.expectedRevision !== identity.revision) throw conflict(identity.revision)
    if (!choice) blockers.push({ code: 'missing_relation_decision', id: before.id })
    let fromEntityId = absorbed.has(before.fromEntityId) ? target.id : before.fromEntityId, toEntityId = absorbed.has(before.toEntityId) ? target.id : before.toEntityId
    let fromVersionId = selected.has(before.fromEntityId) ? proposedVersionId : graph.nodes.find(node => node.id === fromEntityId)!.versionId, toVersionId = selected.has(before.toEntityId) ? proposedVersionId : graph.nodes.find(node => node.id === toEntityId)!.versionId
    if (before.type === 'conflicts_with' && fromEntityId > toEntityId) { [fromEntityId, toEntityId] = [toEntityId, fromEntityId]; [fromVersionId, toVersionId] = [toVersionId, fromVersionId] }
    const id = fromEntityId === before.fromEntityId && toEntityId === before.toEntityId ? before.id : `kr_merge_${request.operationKey}_${index}`
    return { id: before.id, revision: identity.revision, versionId: identity.versionId, fromTitle: identity.fromTitle, toTitle: identity.toTitle, action: choice?.action ?? null, before: { ...before, extractorConfidence: relationHeads.find(head => head.id === identity.versionId)!.extractorConfidence }, after: choice?.action === 'archive' ? null : { ...before, id, fromEntityId, toEntityId, fromVersionId, toVersionId, extractorConfidence: null } }
  })
  for (const choice of request.relations) if (!effects.some(item => item.id === choice.id)) throw conflict(graph.graphRevision)
  const lineage: KnowledgeEntityMergePreview['lineage'] = target.kind === 'concept' ? [] : sources.map((source, index) => ({ id: `kr_lineage_${request.operationKey}_${index}`, type: 'supersedes', fromEntityId: target.id, toEntityId: source.id, fromVersionId: proposedVersionId, toVersionId: source.versionId, condition: null, origin: 'curator_assertion', rationale: request.reason, extractorConfidence: null, evidenceSpanIds: [] }))
  const planned: GraphRelation[] = [...graph.relations.filter(edge => !affected.some(item => item.id === edge.id)), ...effects.flatMap(item => item.after ? [item.after] : []), ...lineage]
  const nodes = graph.nodes.map(node => ({ ...node, versionId: node.id === target.id ? proposedVersionId : node.versionId, archived: node.archived || absorbed.has(node.id) }))
  const changedIds = new Set([...effects.flatMap(item => item.after ? [item.after.id] : []), ...lineage.map(item => item.id)])
  const graphIssues = validateGraph(nodes, planned).filter(issue => changedIds.has(issue.relationId) || ['cycle', 'duplicate'].includes(issue.code))
  const dependent = new Set(ids), queue = [...ids]
  while (queue.length) { const id = queue.shift()!; for (const edge of graph.relations) if (edge.type === 'requires' && edge.toEntityId === id && !dependent.has(edge.fromEntityId)) { dependent.add(edge.fromEntityId); queue.push(edge.fromEntityId) } }
  const [releasedEntries, releasedEdges, evaluations] = await Promise.all([
    tx.select().from(releaseEntities).where(inArray(releaseEntities.entityId, ids)).orderBy(asc(releaseEntities.releaseId), asc(releaseEntities.entityId)),
    affected.length ? tx.select().from(releaseRelations).where(inArray(releaseRelations.relationId, affected.map(item => item.id))).orderBy(asc(releaseRelations.releaseId), asc(releaseRelations.relationId)) : Promise.resolve([]),
    tx.select({ id: cases.id, versionId: caseVersions.id }).from(cases).innerJoin(caseVersions, eq(caseVersions.id, cases.headVersionId)).where(or(...ids.flatMap(id => [sql`${id} = ANY(${caseVersions.expectedInclude})`, sql`${id} = ANY(${caseVersions.expectedExclude})`]))).orderBy(asc(cases.id)),
  ])
  const body = { operationId: operationId(request), request, target, sources, proposed, proposedVersionId, graphRevision: graph.graphRevision, evidence, relations: effects, candidateRelations: candidatePlan.effects, lineage, retainedLineageIds: graph.relations.filter(edge => edge.type === 'supersedes' && (selected.has(edge.fromEntityId) || selected.has(edge.toEntityId))).map(edge => edge.id), dependentEntityIds: [...dependent].filter(id => !selected.has(id)).sort(), releaseIds: [...new Set([...releasedEntries, ...releasedEdges].map(item => item.releaseId))].sort(), evaluationCaseIds: evaluations.map(item => item.id), graphIssues, blockers, canApply: !blockers.length && !graphIssues.length }
  const fingerprint = contentFingerprint({ body, releasedEntries, releasedEdges, evaluations, candidateFingerprint: candidatePlan.fingerprint })
  return { preview: KnowledgeEntityMergePreviewSchema.parse({ ...body, fingerprint }), candidatePlan, heads }
}

export function previewKnowledgeEntityMerge(db: MinaDbClient, request: KnowledgeEntityMergeRequest) {
  return db.transaction(async tx => { await graphLock(tx); return (await existing(tx, request))?.preview ?? (await prepare(tx, request)).preview })
}
export function applyKnowledgeEntityMerge(db: MinaDbClient, input: KnowledgeApplyEntityMerge, actor: KnowledgeWriteActor) {
  return db.transaction(async tx => {
    await graphLock(tx)
    const prior = await existing(tx, input.request)
    if (prior) { if (prior.preview.fingerprint !== input.fingerprint) throw conflict(prior.preview.target.revision); return prior }
    const { preview, candidatePlan, heads } = await prepare(tx, input.request)
    if (preview.fingerprint !== input.fingerprint) throw conflict(preview.graphRevision)
    if (!preview.canApply) throw knowledgeError('KNOWLEDGE_RELATION_INVALID', 'Resolve all merge decisions and graph constraints before applying.', { issues: JSON.stringify([...preview.blockers, ...preview.graphIssues]) })
    const createdAt = new Date(), target = preview.target
    const version = await insertKnowledgeEntityVersion(tx, target.id, target.version + 1, preview.proposed, preview.proposedVersionId)
    await tx.update(entities).set({ headVersionId: version.id, revision: target.revision + 1 }).where(eq(entities.id, target.id))
    for (const source of preview.sources) await tx.update(entities).set({ archivedAt: createdAt, mergedIntoId: target.id, revision: source.revision + 1 }).where(eq(entities.id, source.id))
    const relationIds: string[] = []
    for (const effect of preview.relations) {
      if (!effect.after || effect.after.id !== effect.id) await tx.update(relations).set({ archivedAt: createdAt, revision: effect.revision + 1 }).where(eq(relations.id, effect.id))
      if (!effect.after) continue
      const after = effect.after, replacing = after.id !== effect.id
      if (replacing) await tx.insert(relations).values({ id: after.id, type: after.type, fromEntityId: after.fromEntityId, toEntityId: after.toEntityId })
      const [head] = replacing ? [] : await tx.select().from(relationVersions).where(eq(relationVersions.id, effect.versionId))
      const result = await insertKnowledgeRelationVersion(tx, after, replacing ? 1 : head!.version + 1, null)
      await tx.update(relations).set({ headVersionId: result.id, revision: replacing ? 1 : effect.revision + 1 }).where(eq(relations.id, after.id))
      relationIds.push(after.id)
    }
    for (const edge of preview.lineage) {
      await tx.insert(relations).values({ id: edge.id, type: edge.type, fromEntityId: edge.fromEntityId, toEntityId: edge.toEntityId })
      const result = await insertKnowledgeRelationVersion(tx, edge, 1, null)
      await tx.update(relations).set({ headVersionId: result.id }).where(eq(relations.id, edge.id)); relationIds.push(edge.id)
    }
    const candidateIds = await applyMergeCandidates(tx, candidatePlan, preview)
    await bumpGraph(tx)
    const result = KnowledgeEntityMergeResultSchema.parse({ preview, entityVersionId: version.id, relationIds, candidateIds, createdAt: createdAt.toISOString(), createdBy: actor.userId })
    await tx.insert(audits).values({ id: preview.operationId, actorId: actor.userId, requestId: actor.requestId, action: 'entity.merge', targetType: 'entity', targetId: target.id, beforeHash: heads.find(head => head.id === target.versionId)!.contentHash, afterHash: version.hash, metadata: result })
    for (const source of preview.sources) await audit(tx, actor, 'entity.merged_into', 'entity', source.id, null, version.hash, { operationId: preview.operationId, targetEntityId: target.id, targetVersionId: version.id, sourceVersionId: source.versionId, reason: input.request.reason })
    return result
  })
}

/** Read immutable audit snapshots for either side of a merge, including chains. */
export async function readKnowledgeEntityMergeHistory(db: KnowledgeDb, id: string) {
  const links = await db.select().from(audits).where(and(eq(audits.targetType, 'entity'), eq(audits.targetId, id), inArray(audits.action, ['entity.merge', 'entity.merged_into']))).orderBy(desc(audits.createdAt), desc(audits.id))
  const ids = links.map(row => row.action === 'entity.merge' ? row.id : String(row.metadata.operationId))
  const rows = ids.length ? await db.select().from(audits).where(inArray(audits.id, ids)).orderBy(desc(audits.createdAt), desc(audits.id)) : []
  return rows.map(row => { const result = KnowledgeEntityMergeResultSchema.parse(row.metadata), preview = result.preview; return { id: row.id, reason: preview.request.reason, createdAt: result.createdAt, createdBy: result.createdBy, targetId: preview.target.id, targetVersionId: result.entityVersionId, title: preview.proposed.title, sources: preview.sources.map(source => ({ id: source.id, versionId: source.versionId, title: source.content.title })) } })
}
