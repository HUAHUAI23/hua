import { and, asc, count, desc, eq, inArray, isNull, isNotNull, or, sql } from 'drizzle-orm'
import {
  KnowledgeGraphEdgeSchema, KnowledgeGraphNodeSchema, KnowledgeGraphViewSchema, KnowledgeRelationDetailSchema, KnowledgeRelationSummarySchema, KnowledgeRelationVersionSchema,
  type KnowledgeRelationDetail, type KnowledgeRelationSummary,
} from '@mina/contracts/modules/knowledge'
import type { MinaDbClient, MinaDbTransaction } from '../../../db/client'
import {
  knowledgeBases as bases, knowledgeBaseVersions as bv, knowledgeEntities as entities, knowledgeEntityVersions as ev,
  knowledgeRelations as relations, knowledgeRelationVersions as rv, knowledgeRelationEvidence as evidence,
  knowledgeReviewEvents as reviews, knowledgeSourceSpans as spans, knowledgeDocumentVersions as dv, knowledgeGraphState as state, knowledgeGraphViews as views,
  knowledgeReleases as releases, knowledgeReleaseRelations as releasedRelations,
} from '../../../db/knowledge-schema'
import { contentFingerprint } from '../domain/content-fingerprint'
import { normalizeCondition, validateGraph, type GraphRelation } from '../domain/graph-rules'
import { knowledgeError } from '../knowledge-error'
import type { KnowledgeGraphRepository, KnowledgeGraphSnapshot } from './knowledge-graph.repository'
import type { KnowledgeWriteActor } from './knowledge-content.repository'
import { audit, bumpGraph, conflict, graphLock, iso, newId, notFound, reviewState, type KnowledgeDb } from './knowledge-db.helpers'

type Create = Parameters<KnowledgeGraphRepository['create']>[0]
type Update = Parameters<KnowledgeGraphRepository['update']>[1]
const selectedEntityVersion = (releaseId?: string) => releaseId ? sql`(select entity_version_id from knowledge_release_entities where release_id=${releaseId} and entity_id=${entities.id})` : entities.headVersionId
const selectedRelationVersion = (releaseId?: string) => releaseId ? sql`(select relation_version_id from knowledge_release_relations where release_id=${releaseId} and relation_id=${relations.id})` : relations.headVersionId

async function graphRevision(db: KnowledgeDb) { return (await db.select().from(state).where(eq(state.namespace, 'platform')))[0]!.revision }
export async function loadKnowledgeGraph(db: KnowledgeDb, releaseId?: string): Promise<KnowledgeGraphSnapshot> {
  if (releaseId && !(await db.select({ id: releases.id }).from(releases).where(eq(releases.id, releaseId))).length) throw notFound()
  const [revision, nodeRows, edgeRows, links] = await Promise.all([
    graphRevision(db),
    db.select({ id: entities.id, versionId: ev.id, title: ev.title, kind: entities.kind, primaryBaseId: bases.id, baseName: bv.name, stages: sql`${ev.applicabilityJson}->'stages'`, archived: sql`${entities.archivedAt} is not null or ${bases.archivedAt} is not null` })
      .from(entities).innerJoin(ev, eq(ev.id, selectedEntityVersion(releaseId))).innerJoin(bases, eq(bases.id, entities.primaryBaseId)).innerJoin(bv, eq(bv.id, releaseId ? sql`(select base_version_id from knowledge_release_bases where release_id=${releaseId} and base_id=${bases.id})` : bases.headVersionId)).orderBy(asc(entities.id)),
    db.select({ identity: relations, version: rv, reviewState: reviewState(rv.id, 'relation') }).from(relations).innerJoin(rv, eq(rv.id, selectedRelationVersion(releaseId))).where(releaseId ? undefined : isNull(relations.archivedAt)).orderBy(asc(relations.id)),
    db.select({ versionId: evidence.relationVersionId, spanId: evidence.spanId }).from(evidence).innerJoin(rv, eq(rv.id, evidence.relationVersionId)).innerJoin(relations, and(eq(relations.id, rv.relationId), eq(rv.id, selectedRelationVersion(releaseId)))).where(releaseId ? undefined : isNull(relations.archivedAt)),
  ])
  const nodes = nodeRows.map(row => KnowledgeGraphNodeSchema.parse(row)), nodeById = new Map(nodes.map(node => [node.id, node]))
  const sourceMap = new Map<string, string[]>()
  for (const link of links) sourceMap.set(link.versionId, [...(sourceMap.get(link.versionId) ?? []), link.spanId])
  return { graphRevision: revision, nodes,
    edges: edgeRows.map(({ identity, version, reviewState }) => KnowledgeGraphEdgeSchema.parse({ ...identity, versionId: version.id, reviewState, condition: version.conditionJson, fromTitle: nodeById.get(identity.fromEntityId)?.title ?? '', toTitle: nodeById.get(identity.toEntityId)?.title ?? '', endpointStale: identity.type !== 'supersedes' && (nodeById.get(identity.fromEntityId)?.versionId !== version.fromVersionId || nodeById.get(identity.toEntityId)?.versionId !== version.toVersionId || (!releaseId && Boolean(nodeById.get(identity.fromEntityId)?.archived || nodeById.get(identity.toEntityId)?.archived))), archivedAt: iso(identity.archivedAt), createdAt: iso(identity.createdAt) })),
    relations: edgeRows.map(({ identity, version }) => ({ id: identity.id, type: identity.type, fromEntityId: identity.fromEntityId, toEntityId: identity.toEntityId, fromVersionId: version.fromVersionId, toVersionId: version.toVersionId, condition: version.conditionJson, origin: version.origin, rationale: version.rationale, evidenceSpanIds: sourceMap.get(version.id) ?? [] })),
  }
}

async function candidate(db: KnowledgeDb, input: Create, id = 'candidate'): Promise<GraphRelation> {
  const endpoints = await db.select({ versionId: ev.id, entityId: ev.entityId }).from(ev).where(inArray(ev.id, [input.fromVersionId, input.toVersionId]))
  let fromVersionId = input.fromVersionId, toVersionId = input.toVersionId
  let fromEntityId = endpoints.find(item => item.versionId === fromVersionId)?.entityId, toEntityId = endpoints.find(item => item.versionId === toVersionId)?.entityId
  if (!fromEntityId || !toEntityId) throw notFound()
  if (input.type === 'conflicts_with' && fromEntityId > toEntityId) { [fromEntityId, toEntityId] = [toEntityId, fromEntityId]; [fromVersionId, toVersionId] = [toVersionId, fromVersionId] }
  const evidenceSpanIds = [...new Set(input.evidenceSpanIds)].sort()
  if (evidenceSpanIds.length && (await db.select({ id: spans.id }).from(spans).where(inArray(spans.id, evidenceSpanIds))).length !== evidenceSpanIds.length) throw knowledgeError('KNOWLEDGE_SOURCE_SPAN_INVALID', 'A relation evidence passage was not found.')
  return { id, type: input.type, fromEntityId, toEntityId, fromVersionId, toVersionId, condition: normalizeCondition(input.condition), origin: input.origin, rationale: input.rationale, evidenceSpanIds }
}
function inspect(snapshot: KnowledgeGraphSnapshot, proposed: GraphRelation) {
  const nodes = snapshot.nodes
  const issues = validateGraph(nodes, [...snapshot.relations.filter(relation => relation.id !== proposed.id), proposed])
    .filter(issue => issue.relationId === proposed.id || ['cycle', 'duplicate'].includes(issue.code))
  return { valid: !issues.length, graphRevision: snapshot.graphRevision, issues }
}
function enforce(result: ReturnType<typeof inspect>) {
  if (result.valid) return
  const cycle = result.issues.find(issue => issue.code === 'cycle')
  throw knowledgeError(cycle ? 'KNOWLEDGE_RELATION_CYCLE' : result.issues.some(issue => issue.code === 'duplicate') ? 'KNOWLEDGE_RELATION_DUPLICATE' : 'KNOWLEDGE_RELATION_INVALID', 'The relation violates graph constraints.', { issues: JSON.stringify(result.issues), ...(cycle?.path ? { path: cycle.path.join(' → ') } : {}) })
}
export async function insertKnowledgeRelationVersion(db: KnowledgeDb, proposed: GraphRelation, version: number, confidence: number | null) {
  const id = newId('krv')
  const content = { fromVersionId: proposed.fromVersionId, toVersionId: proposed.toVersionId, condition: proposed.condition, origin: proposed.origin, rationale: proposed.rationale, extractorConfidence: confidence, evidenceSpanIds: proposed.evidenceSpanIds }
  const hash = contentFingerprint(content)
  await db.insert(rv).values({ id, relationId: proposed.id, fromEntityId: proposed.fromEntityId, toEntityId: proposed.toEntityId, version, fromVersionId: proposed.fromVersionId, toVersionId: proposed.toVersionId, conditionJson: proposed.condition, conditionHash: contentFingerprint(proposed.condition), origin: proposed.origin, rationale: proposed.rationale, extractorConfidence: confidence, contentHash: hash })
  if (proposed.evidenceSpanIds.length) await db.insert(evidence).values(proposed.evidenceSpanIds.map(spanId => ({ relationVersionId: id, spanId, evidenceKind: proposed.origin === 'inferred' ? 'inference' : 'support', note: '' })))
  return { id, hash }
}

/** Call while holding the shared graph lock, including for historical reviews. */
export async function validateRelationReview(db: KnowledgeDb, identity: typeof relations.$inferSelect, version: typeof rv.$inferSelect) {
  const linked = await db.select({ spanId: evidence.spanId }).from(evidence).where(eq(evidence.relationVersionId, version.id))
  const graph = await loadKnowledgeGraph(db)
  enforce(inspect(graph, { id: identity.id, type: identity.type, fromEntityId: identity.fromEntityId, toEntityId: identity.toEntityId, fromVersionId: version.fromVersionId, toVersionId: version.toVersionId, condition: version.conditionJson, origin: version.origin, rationale: version.rationale, evidenceSpanIds: linked.map(item => item.spanId) }))
}

/** Compose relation creation with candidate acceptance in one transaction.
 * The graph lock protects every endpoint, duplicate and cycle check. */
export async function createKnowledgeRelationDraft(tx: MinaDbTransaction, input: Create, actor: KnowledgeWriteActor) {
  await graphLock(tx); const graph = await loadKnowledgeGraph(tx)
  if (graph.graphRevision !== input.expectedGraphRevision) throw conflict(graph.graphRevision)
  const id = newId('kr'), proposed = await candidate(tx, input, id); enforce(inspect(graph, proposed))
  await tx.insert(relations).values({ id, type: proposed.type, fromEntityId: proposed.fromEntityId, toEntityId: proposed.toEntityId })
  const version = await insertKnowledgeRelationVersion(tx, proposed, 1, input.extractorConfidence)
  await tx.update(relations).set({ headVersionId: version.id }).where(eq(relations.id, id)); await bumpGraph(tx); await audit(tx, actor, 'relation.create', 'relation', id, null, version.hash)
  return { id, version }
}

export class DrizzleKnowledgeGraphRepository implements KnowledgeGraphRepository {
  constructor(private readonly db: MinaDbClient) {}
  snapshot(releaseId?: string) { return this.db.transaction(tx => loadKnowledgeGraph(tx, releaseId), { isolationLevel: 'repeatable read', accessMode: 'read only' }) }
  async version(id: string, versionId: string) {
    const [row] = await this.db.select({ version: rv, reviewState: reviewState(rv.id, 'relation') }).from(rv).where(and(eq(rv.id, versionId), eq(rv.relationId, id)))
    if (!row) return undefined
    const [linked, events] = await Promise.all([
      this.db.select({ span: spans, documentId: dv.documentId, documentTitle: dv.title }).from(evidence).innerJoin(spans, eq(spans.id, evidence.spanId)).innerJoin(dv, eq(dv.id, spans.documentVersionId)).where(eq(evidence.relationVersionId, versionId)).orderBy(asc(spans.id)),
      this.db.select().from(reviews).where(eq(reviews.relationVersionId, versionId)).orderBy(desc(reviews.createdAt), desc(reviews.id)),
    ])
    return KnowledgeRelationVersionSchema.parse({ ...row.version, reviewState: row.reviewState, createdAt: iso(row.version.createdAt), content: { fromVersionId: row.version.fromVersionId, toVersionId: row.version.toVersionId, condition: row.version.conditionJson, origin: row.version.origin, rationale: row.version.rationale, extractorConfidence: row.version.extractorConfidence, evidenceSpanIds: linked.map(item => item.span.id) }, evidence: linked.map(item => ({ ...item.span, documentId: item.documentId, documentTitle: item.documentTitle })), reviews: events.map(event => ({ ...event, createdAt: iso(event.createdAt) })) })
  }
  async get(id: string): Promise<KnowledgeRelationDetail | undefined> {
    const [identity] = await this.db.select().from(relations).where(eq(relations.id, id))
    if (!identity) return undefined
    const [version, versions, impact, revision, endpoints] = await Promise.all([
      this.version(id, identity.headVersionId!), this.db.select({ id: rv.id, version: rv.version, contentHash: rv.contentHash, createdAt: rv.createdAt }).from(rv).where(eq(rv.relationId, id)).orderBy(desc(rv.version)), this.impact(id), graphRevision(this.db), this.db.select({ id: entities.id, versionId: entities.headVersionId, title: ev.title, archived: sql<boolean>`${entities.archivedAt} is not null or ${bases.archivedAt} is not null` }).from(entities).innerJoin(ev, eq(ev.id, entities.headVersionId)).innerJoin(bases, eq(bases.id, entities.primaryBaseId)).where(inArray(entities.id, [identity.fromEntityId, identity.toEntityId])),
    ])
    const from = endpoints.find(node => node.id === identity.fromEntityId), to = endpoints.find(node => node.id === identity.toEntityId)
    return KnowledgeRelationDetailSchema.parse({ ...identity, fromTitle: from?.title ?? '', toTitle: to?.title ?? '', version, versions: versions.map(item => ({ ...item, createdAt: iso(item.createdAt) })), endpointStale: identity.type !== 'supersedes' && (from?.versionId !== version!.content.fromVersionId || to?.versionId !== version!.content.toVersionId || Boolean(from?.archived || to?.archived)), createdAt: iso(identity.createdAt), archivedAt: iso(identity.archivedAt), releaseIds: impact.releaseIds, graphRevision: revision })
  }
  async list(query: Parameters<KnowledgeGraphRepository['list']>[0]) {
    const stale = sql`${relations.type} <> 'supersedes' and exists(select 1 from knowledge_entity_versions v join knowledge_entities e on e.id=v.entity_id join knowledge_bases b on b.id=e.primary_base_id where v.id in (${rv.fromVersionId},${rv.toVersionId}) and (e.head_version_id<>v.id or e.archived_at is not null or b.archived_at is not null))`
    const filter = and(query.archive === 'all' ? undefined : query.archive === 'archived' ? isNotNull(relations.archivedAt) : isNull(relations.archivedAt), query.type ? eq(relations.type, query.type) : undefined,
      query.entity ? or(eq(relations.fromEntityId, query.entity), eq(relations.toEntityId, query.entity)) : undefined, query.reviewState ? eq(reviewState(rv.id, 'relation'), query.reviewState) : undefined,
      query.stale === 'all' ? undefined : query.stale === 'stale' ? stale : sql`not (${stale})`, query.q ? sql`exists(select 1 from knowledge_entities e join knowledge_entity_versions v on v.id=e.head_version_id where e.id in (${relations.fromEntityId},${relations.toEntityId}) and position(lower(${query.q}) in lower(v.title))>0)` : undefined)
    const [rows, totals] = await Promise.all([this.db.select({ id: relations.id }).from(relations).innerJoin(rv, eq(rv.id, relations.headVersionId)).where(filter).orderBy(query.sort === 'title_asc' ? asc(sql`(select v.title from knowledge_entity_versions v join knowledge_entities e on e.head_version_id=v.id where e.id=${relations.fromEntityId})`) : query.sort === 'created_desc' ? desc(relations.createdAt) : desc(rv.createdAt), asc(relations.id)).limit(query.pageSize).offset((query.page - 1) * query.pageSize), this.db.select({ total: count() }).from(relations).innerJoin(rv, eq(rv.id, relations.headVersionId)).where(filter)])
    const items: KnowledgeRelationSummary[] = []
    for (const row of rows) { const detail = await this.get(row.id); if (detail) items.push(KnowledgeRelationSummarySchema.parse(detail)) }
    return { items, total: totals[0]!.total, page: query.page, pageSize: query.pageSize }
  }
  validate(input: Create, relationId?: string) {
    return this.db.transaction(async tx => inspect(await loadKnowledgeGraph(tx), await candidate(tx, input, relationId)), { isolationLevel: 'repeatable read', accessMode: 'read only' })
  }
  async create(input: Create, actor: KnowledgeWriteActor) {
    const result = await this.db.transaction(tx => createKnowledgeRelationDraft(tx, input, actor))
    return (await this.get(result.id))!
  }
  async update(id: string, input: Update, actor: KnowledgeWriteActor) {
    await this.db.transaction(async tx => {
      await graphLock(tx); const graph = await loadKnowledgeGraph(tx)
      if (graph.graphRevision !== input.expectedGraphRevision) throw conflict(graph.graphRevision)
      const [identity] = await tx.select().from(relations).where(eq(relations.id, id)).for('update')
      if (!identity) throw notFound()
      if (identity.revision !== input.expectedRevision) throw conflict(identity.revision)
      if (identity.archivedAt) throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'Archived relations cannot be edited.')
      const proposed = await candidate(tx, { ...input, type: identity.type }, id)
      if (proposed.fromEntityId !== identity.fromEntityId || proposed.toEntityId !== identity.toEntityId) throw knowledgeError('KNOWLEDGE_RELATION_INVALID', 'A relation version must retain its endpoint identities.')
      enforce(inspect(graph, proposed))
      const [head] = await tx.select().from(rv).where(eq(rv.id, identity.headVersionId!))
      const normalized = { fromVersionId: proposed.fromVersionId, toVersionId: proposed.toVersionId, condition: proposed.condition, origin: proposed.origin, rationale: proposed.rationale, extractorConfidence: input.extractorConfidence, evidenceSpanIds: proposed.evidenceSpanIds }
      if (head!.contentHash === contentFingerprint(normalized)) return
      const version = await insertKnowledgeRelationVersion(tx, proposed, head!.version + 1, input.extractorConfidence)
      await tx.update(relations).set({ headVersionId: version.id, revision: identity.revision + 1 }).where(eq(relations.id, id)); await bumpGraph(tx); await audit(tx, actor, 'relation.version', 'relation', id, head!.contentHash, version.hash)
    })
    return (await this.get(id))!
  }
  private async impactIn(db: KnowledgeDb, id: string) {
    const [identity] = await db.select().from(relations).where(eq(relations.id, id)); if (!identity) throw notFound()
    const references = await db.select({ id: releasedRelations.releaseId }).from(releasedRelations).where(eq(releasedRelations.relationId, id)).orderBy(asc(releasedRelations.releaseId))
    const result = { releaseIds: references.map(row => row.id), fromEntityId: identity.fromEntityId, toEntityId: identity.toEntityId }
    return { ...result, fingerprint: contentFingerprint(result) }
  }
  impact(id: string) { return this.impactIn(this.db, id) }
  async archive(id: string, input: Parameters<KnowledgeGraphRepository['archive']>[1], actor: KnowledgeWriteActor) {
    await this.db.transaction(async tx => {
      await graphLock(tx); const revision = await graphRevision(tx); if (revision !== input.expectedGraphRevision) throw conflict(revision)
      const [identity] = await tx.select().from(relations).where(eq(relations.id, id)).for('update'); if (!identity) throw notFound()
      if (identity.revision !== input.expectedRevision) throw conflict(identity.revision)
      const impact = await this.impactIn(tx, id); if (input.impactHash !== impact.fingerprint) throw conflict(revision)
      if (identity.archivedAt) return
      await tx.update(relations).set({ archivedAt: new Date(), revision: identity.revision + 1 }).where(eq(relations.id, id)); await bumpGraph(tx); await audit(tx, actor, 'relation.archive', 'relation', id, impact.fingerprint, null, { reason: input.reason })
    })
  }
  async rebase(id: string) {
    const relation = await this.get(id); if (!relation) throw notFound()
    const snapshot = await this.snapshot(), from = snapshot.nodes.find(node => node.id === relation.fromEntityId), to = snapshot.nodes.find(node => node.id === relation.toEntityId)
    if (!from || !to) throw notFound()
    const proposed = { ...relation.version.content, fromVersionId: from.versionId, toVersionId: to.versionId, expectedRevision: relation.revision, expectedGraphRevision: snapshot.graphRevision }
    return { relation, proposed, validation: await this.validate({ ...proposed, type: relation.type }, id) }
  }
  private view(row: typeof views.$inferSelect) { return KnowledgeGraphViewSchema.parse({ id: row.id, revision: row.revision, name: row.name, filter: row.filterJson, pinnedPositions: row.pinnedPositions, collapsedIds: row.collapsedIds, viewport: row.viewport }) }
  async listViews(adminId: string) { return (await this.db.select().from(views).where(eq(views.adminId, adminId)).orderBy(asc(views.name))).map(row => this.view(row)) }
  async createView(input: Parameters<KnowledgeGraphRepository['createView']>[0], actor: KnowledgeWriteActor) {
    const [row] = await this.db.insert(views).values({ id: newId('kgv'), adminId: actor.userId, name: input.name, filterJson: input.filter, pinnedPositions: input.pinnedPositions, collapsedIds: input.collapsedIds, viewport: input.viewport }).onConflictDoNothing().returning()
    if (!row) throw knowledgeError('KNOWLEDGE_REVISION_CONFLICT', 'A saved graph view already uses this name.')
    return this.view(row)
  }
  async updateView(id: string, input: Parameters<KnowledgeGraphRepository['updateView']>[1], actor: KnowledgeWriteActor) {
    let rows: typeof views.$inferSelect[]
    try { rows = await this.db.update(views).set({ name: input.name, filterJson: input.filter, pinnedPositions: input.pinnedPositions, collapsedIds: input.collapsedIds, viewport: input.viewport, revision: input.expectedRevision + 1 }).where(and(eq(views.id, id), eq(views.adminId, actor.userId), eq(views.revision, input.expectedRevision))).returning() }
    catch (error) {
      const cause = error instanceof Error && error.cause ? error.cause : error
      if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === '23505') throw knowledgeError('KNOWLEDGE_REVISION_CONFLICT', 'A saved graph view already uses this name.')
      throw error
    }
    const [row] = rows
    if (!row) { if (!(await this.db.select({ id: views.id }).from(views).where(and(eq(views.id, id), eq(views.adminId, actor.userId))))[0]) throw notFound(); throw conflict(input.expectedRevision) }
    return this.view(row)
  }
  async deleteView(id: string, revision: number, adminId: string) {
    const [row] = await this.db.delete(views).where(and(eq(views.id, id), eq(views.adminId, adminId), eq(views.revision, revision))).returning()
    if (!row) { if (!(await this.db.select({ id: views.id }).from(views).where(and(eq(views.id, id), eq(views.adminId, adminId))))[0]) throw notFound(); throw conflict(revision) }
  }
}
