import { and, asc, eq, inArray, or } from 'drizzle-orm'
import { KnowledgeManifestSchema, KnowledgePolicySchema, type KnowledgeBuildReportSchema } from '@mina/contracts/modules/knowledge'
import type { z } from 'zod'
import * as k from '../../../db/knowledge-schema'
import { contentFingerprint, textHash } from '../domain/content-fingerprint'
import { validateGraph } from '../domain/graph-rules'
import { knowledgeError } from '../knowledge-error'
import { notFound, reviewState, type KnowledgeDb } from './knowledge-db.helpers'
import { readKnowledgeEntityContents } from './knowledge-entity-read'

export type ReleaseIssue = z.infer<typeof KnowledgeBuildReportSchema>['issues'][number]
export async function loadReleaseMaterial(db: KnowledgeDb, input: z.infer<typeof KnowledgeManifestSchema>, allowArchived = false, checkOmittedStrong = false) {
  const manifest = KnowledgeManifestSchema.parse(input)
  const [bases, entities, relations, projections, evidence, contents] = await Promise.all([
    db.select({ identity: k.knowledgeBases, version: k.knowledgeBaseVersions }).from(k.knowledgeBaseVersions).innerJoin(k.knowledgeBases, eq(k.knowledgeBases.id, k.knowledgeBaseVersions.baseId)).where(inArray(k.knowledgeBaseVersions.id, manifest.baseVersionIds)),
    db.select({ identity: k.knowledgeEntities, version: k.knowledgeEntityVersions, review: reviewState(k.knowledgeEntityVersions.id) }).from(k.knowledgeEntityVersions).innerJoin(k.knowledgeEntities, eq(k.knowledgeEntities.id, k.knowledgeEntityVersions.entityId)).where(inArray(k.knowledgeEntityVersions.id, manifest.entityVersionIds)),
    db.select({ identity: k.knowledgeRelations, version: k.knowledgeRelationVersions, review: reviewState(k.knowledgeRelationVersions.id, 'relation') }).from(k.knowledgeRelationVersions).innerJoin(k.knowledgeRelations, eq(k.knowledgeRelations.id, k.knowledgeRelationVersions.relationId)).where(inArray(k.knowledgeRelationVersions.id, manifest.relationVersionIds)),
    db.select().from(k.knowledgeProjections).where(inArray(k.knowledgeProjections.entityVersionId, manifest.entityVersionIds)).orderBy(asc(k.knowledgeProjections.id)),
    db.select().from(k.knowledgeRelationEvidence).where(inArray(k.knowledgeRelationEvidence.relationVersionId, manifest.relationVersionIds)),
    readKnowledgeEntityContents(db, manifest.entityVersionIds),
  ])
  if (bases.length !== manifest.baseVersionIds.length || entities.length !== manifest.entityVersionIds.length || relations.length !== manifest.relationVersionIds.length) throw notFound()
  if (new Set(bases.map(row => row.identity.id)).size !== bases.length || new Set(entities.map(row => row.identity.id)).size !== entities.length || new Set(relations.map(row => row.identity.id)).size !== relations.length) throw knowledgeError('KNOWLEDGE_REVISION_CONFLICT', 'A release may contain only one version of each identity.')
  const issues: ReleaseIssue[] = [], add = (code: string, targetId: string, message: string) => issues.push({ code, targetId, message, severity: 'blocker' })
  for (const row of bases) if (!allowArchived && row.identity.archivedAt) add('base_archived', row.version.id, 'This base is archived.')
  const baseIds = new Set(bases.map(row => row.identity.id))
  for (const row of entities) {
    if (!baseIds.has(row.identity.primaryBaseId)) add('base_missing', row.version.id, 'Include the exact base version for this entry.')
    if (!allowArchived && row.identity.archivedAt) add('entry_archived', row.version.id, 'This entry is archived.')
    if (row.review !== 'approved') add('entry_not_approved', row.version.id, 'Approve this exact entry version before building or activating.')
    const content = contents.get(row.version.id)!
    if (row.identity.kind !== 'concept' && !content.projections.length) add('projection_missing', row.version.id, 'Executable entries require an approved stage projection.')
    if (row.version.provenanceKind !== 'inferred' && !content.sources.length) add('evidence_missing', row.version.id, 'Source evidence is required.')
    const base = bases.find(base => base.identity.id === row.identity.primaryBaseId)
    for (const projection of content.projections) if (!content.applicability.stages.includes(projection.stage) || base && !base.version.enabledStages.includes(projection.stage)) add('stage_not_enabled', row.version.id, 'The projection stage must be enabled by its entry and fixed base version.')
  }
  for (const row of relations) {
    if (row.review !== 'approved') add('relation_not_approved', row.version.id, 'Approve this exact relationship version.')
    if (!allowArchived && row.identity.archivedAt) add('relation_archived', row.version.id, 'This relationship is archived.')
    if (row.identity.type === 'supersedes') add('historical_relation', row.version.id, 'Historical supersedes edges do not belong in the runtime graph.')
  }
  const graph = relations.map(row => ({ id: row.identity.id, type: row.identity.type, fromEntityId: row.version.fromEntityId, toEntityId: row.version.toEntityId, fromVersionId: row.version.fromVersionId, toVersionId: row.version.toVersionId, condition: row.version.conditionJson, origin: row.version.origin, rationale: row.version.rationale, evidenceSpanIds: evidence.filter(link => link.relationVersionId === row.version.id).map(link => link.spanId) }))
  for (const issue of validateGraph(entities.map(row => ({ id: row.identity.id, kind: row.identity.kind, versionId: row.version.id })), graph)) add(issue.code, issue.relationId, issue.path ? `Invalid graph path: ${issue.path.join(' → ')}` : `Invalid graph: ${issue.code}`)
  // An administrator cannot bypass a reviewed strong dependency/conflict merely
  // by omitting its edge from a newly constructed runtime manifest.
  const strong = checkOmittedStrong ? await db.select({ version: k.knowledgeRelationVersions, review: reviewState(k.knowledgeRelationVersions.id, 'relation') }).from(k.knowledgeRelationVersions).innerJoin(k.knowledgeRelations, and(eq(k.knowledgeRelations.headVersionId, k.knowledgeRelationVersions.id), inArray(k.knowledgeRelations.type, ['requires', 'conflicts_with']))).where(or(inArray(k.knowledgeRelationVersions.fromVersionId, manifest.entityVersionIds), and(eq(k.knowledgeRelations.type, 'conflicts_with'), inArray(k.knowledgeRelationVersions.toVersionId, manifest.entityVersionIds)))) : []
  for (const row of strong) if (row.review === 'approved' && !manifest.relationVersionIds.includes(row.version.id)) add('strong_relation_missing', row.version.id, 'Include the reviewed strong relation and its exact endpoints, or remove its source entry.')
  const spanIds = [...new Set([...contents.values()].flatMap(content => content.sources.map(source => source.spanId)).concat(evidence.map(link => link.spanId)))]
  if (spanIds.length) {
    const rows = await db.select({ span: k.knowledgeSourceSpans, document: k.knowledgeDocumentVersions }).from(k.knowledgeSourceSpans).innerJoin(k.knowledgeDocumentVersions, eq(k.knowledgeDocumentVersions.id, k.knowledgeSourceSpans.documentVersionId)).where(inArray(k.knowledgeSourceSpans.id, spanIds))
    if (rows.length !== spanIds.length) add('source_missing', manifest.entityVersionIds[0]!, 'Some source passages are missing.')
    const points = new Map<string, string[]>()
    for (const { span, document } of rows) {
      if (!points.has(document.id)) { points.set(document.id, Array.from(document.extractedText)); if (textHash(document.extractedText) !== document.textHash) add('source_hash', document.id, 'Source text hash mismatch.') }
      if (points.get(document.id)!.slice(span.charStart, span.charEnd).join('') !== span.quote || textHash(span.quote) !== span.quoteHash) add('span_hash', span.id, 'Source passage does not match its immutable original.')
    }
  }
  return { bases, entities, relations, projections, graph, contents, issues }
}
export async function readRelease(db: KnowledgeDb, id: string) {
  const [release] = await db.select().from(k.knowledgeReleases).where(eq(k.knowledgeReleases.id, id))
  if (!release) throw notFound()
  const manifest = KnowledgeManifestSchema.parse(release.manifestJson)
  if (contentFingerprint(manifest) !== release.manifestHash) throw knowledgeError('KNOWLEDGE_BUILD_NOT_READY', 'The frozen manifest hash is invalid.')
  const [row] = await db.select().from(k.knowledgePolicyVersions).where(eq(k.knowledgePolicyVersions.id, release.policyVersionId))
  if (!row) throw notFound()
  const policy = KnowledgePolicySchema.parse({ evaluatorVersion: row.evaluatorVersion, routing: row.routingJson, ranking: row.rankingJson, budgets: row.budgetsJson, sourcePolicy: row.sourcePolicyJson })
  if (contentFingerprint(policy) !== row.configHash) throw knowledgeError('KNOWLEDGE_BUILD_NOT_READY', 'The fixed policy hash is invalid.')
  return { release, manifest, policy, policyHash: row.configHash }
}
