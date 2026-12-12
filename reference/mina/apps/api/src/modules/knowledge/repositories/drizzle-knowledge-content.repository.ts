import { previewKnowledgeEntityMerge, applyKnowledgeEntityMerge, readKnowledgeEntityMergeHistory } from './knowledge-entity-merge'
import { knowledgeEntityContentFromRows as versionInput } from './knowledge-entity-read'
import { insertKnowledgeDocumentVersion } from './knowledge-document-write'
import { sourceParentContexts } from '../domain/source-parent-context'
import { insertKnowledgeEntityVersion as insertEntityVersion } from './knowledge-entity-write'
import { newId, iso, conflict, notFound, reviewState, audit, graphLock, bumpGraph } from './knowledge-db.helpers'
import { validateRelationReview } from './drizzle-knowledge-graph.repository'
import { and, asc, count, desc, eq, ilike, inArray, isNull, isNotNull, or, sql } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import {
  KnowledgeBaseDetailSchema, KnowledgeBaseSchema, KnowledgeDocumentDetailSchema, KnowledgeDocumentSchema, KnowledgeDocumentVersionSchema,
  KnowledgeEntityDetailSchema, KnowledgeEntitySummarySchema, KnowledgeEntityVersionSchema,
  type KnowledgeImpact,
} from '@mina/contracts/modules/knowledge'
import type { MinaDbClient, MinaDbTransaction } from '../../../db/client'
import {
  knowledgeActiveRelease as active, knowledgeBaseVersions as bv, knowledgeBases as bases,
  knowledgeDocumentVersions as dv, knowledgeDocuments as documents, knowledgeEntities as entities, knowledgeEntitySources as sources,
  knowledgeEntityVersions as ev, knowledgeEvaluationCaseVersions as caseVersions, knowledgeEvaluationCases as cases,
  knowledgeJobs as jobs, knowledgeProjections as projections, knowledgeRelationEvidence as evidence,
  knowledgeRelationVersions as rv, knowledgeRelations as relations, knowledgeReleaseBases as releaseBases, knowledgeReleaseEntities as releaseEntities,
  knowledgeReleases as releases, knowledgeReviewEvents as reviews, knowledgeRuntimeSettings as runtimeSettings, knowledgeSourceSpans as spans,
} from '../../../db/knowledge-schema'
import { contentFingerprint, textHash } from '../domain/content-fingerprint'
import { knowledgeError } from '../knowledge-error'
import type { KnowledgeContentRepository, KnowledgeEntityListQuery, KnowledgeListQuery, KnowledgeWriteActor } from './knowledge-content.repository'

type Db = MinaDbClient | MinaDbTransaction
const archivedFilter = (column: AnyPgColumn, mode: KnowledgeListQuery['archive']) => mode === 'all' ? undefined : mode === 'archived' ? isNotNull(column) : isNull(column)
const searchTerm = (value: string) => `%${value.replace(/[\\%_]/g, char => `\\${char}`)}%`


async function checkBase(db: Db, id: string) {
  const [base] = await db.select().from(bases).where(eq(bases.id, id)).for('share')
  if (!base) throw notFound()
  if (base.archivedAt) throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'This knowledge base is archived.')
  return base
}
const entityFields = {
  id: entities.id, primaryBaseId: entities.primaryBaseId, baseName: bv.name, kind: entities.kind, mergedIntoId: entities.mergedIntoId, headVersionId: entities.headVersionId,
  revision: entities.revision, title: ev.title, summary: ev.summary, stages: sql`(${ev.applicabilityJson}->'stages')`, reviewState: reviewState(ev.id),
  activeVersionId: sql<string | null>`(select re.entity_version_id from knowledge_release_entities re join knowledge_active_release ar on ar.release_id = re.release_id where ar.singleton_key = 'platform' and re.entity_id = ${entities.id})`,
  archivedAt: entities.archivedAt, createdAt: entities.createdAt, updatedAt: ev.createdAt,
  relationCount: sql<number>`(select count(*)::int from knowledge_relations r where r.archived_at is null and (r.from_entity_id = ${entities.id} or r.to_entity_id = ${entities.id}))`,
  sourceCount: sql<number>`(select count(*)::int from knowledge_entity_sources s where s.entity_version_id = ${ev.id})`,
}
function parseSummary(row: Record<string, unknown>) {
  return KnowledgeEntitySummarySchema.parse({ ...row, createdAt: iso(row.createdAt as Date), updatedAt: iso(row.updatedAt as Date), archivedAt: iso(row.archivedAt as Date | null) })
}

export class DrizzleKnowledgeContentRepository implements KnowledgeContentRepository {
  constructor(private readonly db: MinaDbClient) {}
  mergePreview(input: Parameters<KnowledgeContentRepository['mergePreview']>[0]) { return previewKnowledgeEntityMerge(this.db, input) }
  merge(input: Parameters<KnowledgeContentRepository['merge']>[0], actor: KnowledgeWriteActor) { return applyKnowledgeEntityMerge(this.db, input, actor) }

  async overview() {
    const [baseCount, entityCount, pending, failed, current, settings] = await Promise.all([
      this.db.select({ count: count() }).from(bases).where(isNull(bases.archivedAt)), this.db.select({ count: count() }).from(entities).where(isNull(entities.archivedAt)),
      this.db.select({ count: count() }).from(entities).where(and(isNull(entities.archivedAt), eq(reviewState(entities.headVersionId), 'pending'))),
      this.db.select({ count: count() }).from(jobs).where(eq(jobs.state, 'failed')),
      this.db.select({ id: releases.id, sequence: releases.sequence }).from(active).innerJoin(releases, eq(releases.id, active.releaseId)),
      this.db.select({ enabled: runtimeSettings.enabled }).from(runtimeSettings),
    ])
    return { baseCount: baseCount[0]!.count, entityCount: entityCount[0]!.count, pendingCount: pending[0]!.count, failedJobCount: failed[0]!.count, activeRelease: current[0] ?? null, runtimeEnabled: settings[0]?.enabled ?? false }
  }

  async listBases(query: KnowledgeListQuery) {
    const filter = and(archivedFilter(bases.archivedAt, query.archive), query.q ? or(ilike(bv.name, searchTerm(query.q)), ilike(bases.key, searchTerm(query.q))) : undefined)
    const [rows, totals] = await Promise.all([
      this.db.select({ identity: bases, version: bv,
        entityCount: sql<number>`(select count(*)::int from knowledge_entities e where e.primary_base_id = ${bases.id} and e.archived_at is null)`,
        pendingCount: sql<number>`(select count(*)::int from knowledge_entities e where e.primary_base_id = ${bases.id} and e.archived_at is null and ${reviewState(sql`e.head_version_id`)} = 'pending')`,
      }).from(bases).innerJoin(bv, eq(bv.id, bases.headVersionId)).where(filter).orderBy(query.sort === 'title_asc' ? asc(bv.name) : query.sort === 'created_desc' ? desc(bases.createdAt) : desc(bv.createdAt), asc(bases.id)).limit(query.pageSize).offset((query.page - 1) * query.pageSize),
      this.db.select({ total: count() }).from(bases).innerJoin(bv, eq(bv.id, bases.headVersionId)).where(filter),
    ])
    return { items: rows.map(row => this.baseRow(row)), page: query.page, pageSize: query.pageSize, total: totals[0]!.total }
  }
  private baseRow(row: { identity: typeof bases.$inferSelect; version: typeof bv.$inferSelect; entityCount: number; pendingCount: number }) {
    return KnowledgeBaseSchema.parse({ ...row.identity, version: row.version.version, contentHash: row.version.contentHash,
      content: { name: row.version.name, description: row.version.description, routingSummary: row.version.routingSummary, enabledStages: row.version.enabledStages },
      createdAt: iso(row.identity.createdAt), updatedAt: iso(row.version.createdAt), archivedAt: iso(row.identity.archivedAt), entityCount: row.entityCount, pendingCount: row.pendingCount })
  }
  async getBase(id: string) {
    const [row] = await this.db.select({ identity: bases, version: bv }).from(bases).innerJoin(bv, eq(bv.id, bases.headVersionId)).where(eq(bases.id, id))
    if (!row) return undefined
    const [history, totals, pending] = await Promise.all([
      this.db.select().from(bv).where(eq(bv.baseId, id)).orderBy(desc(bv.version)),
      this.db.select({ count: count() }).from(entities).where(and(eq(entities.primaryBaseId, id), isNull(entities.archivedAt))),
      this.db.select({ count: count() }).from(entities).where(and(eq(entities.primaryBaseId, id), isNull(entities.archivedAt), eq(reviewState(entities.headVersionId), 'pending'))),
    ])
    return KnowledgeBaseDetailSchema.parse({ ...this.baseRow({ ...row, entityCount: totals[0]!.count, pendingCount: pending[0]!.count }), versions: history.map(v => ({ id: v.id, version: v.version, contentHash: v.contentHash, createdAt: iso(v.createdAt), content: { name: v.name, description: v.description, routingSummary: v.routingSummary, enabledStages: v.enabledStages } })) })
  }
  async createBase(input: Parameters<KnowledgeContentRepository['createBase']>[0], actor: KnowledgeWriteActor) {
    const id = newId('kb'), versionId = newId('kbv'), hash = contentFingerprint(input.content)
    await this.db.transaction(async tx => {
      const inserted = await tx.insert(bases).values({ id, key: input.key, createdBy: actor.userId }).onConflictDoNothing({ target: bases.key }).returning()
      if (!inserted.length) throw knowledgeError('KNOWLEDGE_REVISION_CONFLICT', 'This stable base key is already in use.')
      await tx.insert(bv).values({ id: versionId, baseId: id, version: 1, ...input.content, contentHash: hash })
      await tx.update(bases).set({ headVersionId: versionId }).where(eq(bases.id, id))
      await audit(tx, actor, 'base.create', 'base', id, null, hash)
    })
    return (await this.getBase(id))!
  }
  async updateBase(id: string, input: Parameters<KnowledgeContentRepository['updateBase']>[1], actor: KnowledgeWriteActor) {
    await this.db.transaction(async tx => {
      await graphLock(tx)
      const [base] = await tx.select().from(bases).where(eq(bases.id, id)).for('update')
      if (!base) throw notFound()
      if (base.revision !== input.expectedRevision) throw conflict(base.revision)
      if (base.archivedAt) throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'Archived bases cannot be edited.')
      const [head] = await tx.select().from(bv).where(eq(bv.id, base.headVersionId!))
      const hash = contentFingerprint(input.content)
      if (head!.contentHash === hash) return
      const versionId = newId('kbv')
      await tx.insert(bv).values({ id: versionId, baseId: id, version: head!.version + 1, ...input.content, contentHash: hash })
      await tx.update(bases).set({ headVersionId: versionId, revision: base.revision + 1 }).where(eq(bases.id, id))
      await bumpGraph(tx); await audit(tx, actor, 'base.version', 'base', id, head!.contentHash, hash)
    })
    return (await this.getBase(id))!
  }

  async listEntities(query: KnowledgeEntityListQuery) {
    const filter = and(archivedFilter(entities.archivedAt, query.archive), query.base ? eq(entities.primaryBaseId, query.base) : undefined,
      query.kind ? eq(entities.kind, query.kind) : undefined,
      query.stage ? sql`${ev.applicabilityJson}->'stages' ? ${query.stage}` : undefined,
      query.model ? sql`(${ev.applicabilityJson}->'modelIds' = '[]'::jsonb or ${ev.applicabilityJson}->'modelIds' ? ${query.model})` : undefined,
      query.reviewState ? eq(reviewState(ev.id), query.reviewState) : undefined,
      query.source ? sql`exists (select 1 from knowledge_entity_sources s join knowledge_source_spans sp on sp.id=s.span_id join knowledge_document_versions d on d.id=sp.document_version_id where s.entity_version_id=${ev.id} and d.document_id=${query.source})` : undefined,
      query.concept ? sql`exists (select 1 from knowledge_relations r where r.archived_at is null and r.type='classified_as' and r.from_entity_id=${entities.id} and r.to_entity_id=${query.concept})` : undefined,
      query.q ? or(ilike(ev.title, searchTerm(query.q)), ilike(ev.summary, searchTerm(query.q)), sql`exists (select 1 from unnest(${ev.aliases}) alias where alias ilike ${searchTerm(query.q)})`) : undefined)
    const [rows, totals] = await Promise.all([
      this.db.select(entityFields).from(entities).innerJoin(ev, eq(ev.id, entities.headVersionId)).innerJoin(bases, eq(bases.id, entities.primaryBaseId)).innerJoin(bv, eq(bv.id, bases.headVersionId))
        .where(filter).orderBy(query.sort === 'title_asc' ? asc(ev.title) : query.sort === 'created_desc' ? desc(entities.createdAt) : desc(ev.createdAt), asc(entities.id)).limit(query.pageSize).offset((query.page - 1) * query.pageSize),
      this.db.select({ total: count() }).from(entities).innerJoin(ev, eq(ev.id, entities.headVersionId)).where(filter),
    ])
    return { items: rows.map(parseSummary), page: query.page, pageSize: query.pageSize, total: totals[0]!.total }
  }
  async getEntity(id: string) {
    const [row] = await this.db.select(entityFields).from(entities).innerJoin(ev, eq(ev.id, entities.headVersionId)).innerJoin(bases, eq(bases.id, entities.primaryBaseId)).innerJoin(bv, eq(bv.id, bases.headVersionId)).where(eq(entities.id, id))
    if (!row) return undefined
    const [version, history] = await Promise.all([this.getEntityVersion(id, row.headVersionId!), this.db.select({ id: ev.id, version: ev.version, title: ev.title, contentHash: ev.contentHash, createdAt: ev.createdAt, reviewState: reviewState(ev.id) }).from(ev).where(eq(ev.entityId, id)).orderBy(desc(ev.version))])
    return KnowledgeEntityDetailSchema.parse({ ...parseSummary(row), version, mergeHistory: await readKnowledgeEntityMergeHistory(this.db, id), versions: history.map(v => ({ ...v, createdAt: iso(v.createdAt) })) })
  }
  async getEntityVersion(id: string, versionId: string) {
    const [row] = await this.db.select({ version: ev, reviewState: reviewState(ev.id) }).from(ev).where(and(eq(ev.id, versionId), eq(ev.entityId, id)))
    if (!row) return undefined
    const [projected, linked, events] = await Promise.all([
      this.db.select().from(projections).where(eq(projections.entityVersionId, versionId)).orderBy(asc(projections.stage), asc(projections.slot)),
      this.db.select({ link: sources, span: spans, documentId: documents.id, documentTitle: dv.title, sourceMetadata: dv.sourceMetadata }).from(sources).innerJoin(spans, eq(spans.id, sources.spanId)).innerJoin(dv, eq(dv.id, spans.documentVersionId)).innerJoin(documents, eq(documents.id, dv.documentId)).where(eq(sources.entityVersionId, versionId)).orderBy(asc(sources.spanId), asc(sources.role)),
      this.db.select().from(reviews).where(eq(reviews.entityVersionId, versionId)).orderBy(desc(reviews.createdAt), desc(reviews.id)),
    ])
    return KnowledgeEntityVersionSchema.parse({ id: row.version.id, entityId: id, version: row.version.version, contentHash: row.version.contentHash, createdAt: iso(row.version.createdAt), reviewState: row.reviewState,
      content: versionInput(row.version, projected, linked.map(source => source.link)), reviews: events.map(event => ({ ...event, createdAt: iso(event.createdAt) })),
      sources: [...new Map(linked.map(source => [source.span.id, { ...source.span, documentId: source.documentId, documentTitle: source.documentTitle, sourceMetadata: source.sourceMetadata }])).values()],
    })
  }
  async createEntity(input: Parameters<KnowledgeContentRepository['createEntity']>[0], actor: KnowledgeWriteActor) {
    const id = newId('ke')
    await this.db.transaction(async tx => {
      await graphLock(tx); await checkBase(tx, input.primaryBaseId)
      await tx.insert(entities).values({ id, primaryBaseId: input.primaryBaseId, kind: input.kind })
      const version = await insertEntityVersion(tx, id, 1, input.content)
      await tx.update(entities).set({ headVersionId: version.id }).where(eq(entities.id, id))
      await bumpGraph(tx); await audit(tx, actor, 'entity.create', 'entity', id, null, version.hash)
    })
    return (await this.getEntity(id))!
  }
  async createEntityVersion(id: string, input: Parameters<KnowledgeContentRepository['createEntityVersion']>[1], actor: KnowledgeWriteActor) {
    await this.db.transaction(async tx => {
      await graphLock(tx)
      const [entity] = await tx.select().from(entities).where(eq(entities.id, id)).for('update')
      if (!entity) throw notFound()
      if (entity.revision !== input.expectedRevision) throw conflict(entity.revision)
      if (entity.archivedAt) throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'Archived entries cannot be edited.')
      await checkBase(tx, entity.primaryBaseId)
      if (entity.kind !== 'concept' && !input.content.projections.length) throw knowledgeError('KNOWLEDGE_CONDITION_INVALID', 'Executable entries require a stage projection.')
      const [head] = await tx.select().from(ev).where(eq(ev.id, entity.headVersionId!))
      if (head!.contentHash === contentFingerprint(input.content)) return
      const version = await insertEntityVersion(tx, id, head!.version + 1, input.content)
      await tx.update(entities).set({ headVersionId: version.id, revision: entity.revision + 1 }).where(eq(entities.id, id))
      await bumpGraph(tx); await audit(tx, actor, 'entity.version', 'entity', id, head!.contentHash, version.hash)
    })
    return (await this.getEntity(id))!
  }

  private async impact(db: Db, ids: string[], baseId?: string): Promise<KnowledgeImpact> {
    const edges = ids.length ? await db.select().from(relations).where(and(isNull(relations.archivedAt), or(inArray(relations.fromEntityId, ids), inArray(relations.toEntityId, ids)))) : []
    const releaseRows = ids.length ? await db.select({ id: releaseEntities.releaseId }).from(releaseEntities).where(inArray(releaseEntities.entityId, ids)) : []
    if (baseId) releaseRows.push(...await db.select({ id: releaseBases.releaseId }).from(releaseBases).where(eq(releaseBases.baseId, baseId)))
    const [current] = await db.select().from(active).where(eq(active.singletonKey, 'platform'))
    const allDependencies = ids.length ? await db.select({ from: relations.fromEntityId, to: relations.toEntityId }).from(relations).where(and(eq(relations.type, 'requires'), isNull(relations.archivedAt))) : []
    const affected = new Set(ids), pending = [...ids]
    const parents = new Map<string, string[]>()
    for (const edge of allDependencies) parents.set(edge.to, [...(parents.get(edge.to) ?? []), edge.from])
    while (pending.length) for (const parent of parents.get(pending.pop()!) ?? []) if (!affected.has(parent)) { affected.add(parent); pending.push(parent) }
    const idArray = sql`ARRAY[${sql.join(ids.map(id => sql`${id}`), sql`, `)}]::text[]`
    const evalRows = ids.length ? await db.select({ id: cases.id }).from(cases).innerJoin(caseVersions, eq(caseVersions.id, cases.headVersionId)).where(or(sql`${caseVersions.expectedInclude} && ${idArray}`, sql`${caseVersions.expectedExclude} && ${idArray}`)) : []
    const sourceRows = ids.length ? await db.select({ id: dv.documentId }).from(sources).innerJoin(ev, eq(ev.id, sources.entityVersionId)).innerJoin(spans, eq(spans.id, sources.spanId)).innerJoin(dv, eq(dv.id, spans.documentVersionId)).where(inArray(ev.entityId, ids)) : []
    const uniq = (values: string[]) => [...new Set(values)].sort()
    const releaseIds = uniq(releaseRows.map(row => row.id))
    const result = { entityIds: [...ids].sort(), incomingRelationIds: edges.filter(edge => ids.includes(edge.toEntityId)).map(edge => edge.id).sort(), outgoingRelationIds: edges.filter(edge => ids.includes(edge.fromEntityId)).map(edge => edge.id).sort(),
      dependentEntityIds: [...affected].filter(id => !ids.includes(id)).sort(), releaseIds, activeReleaseId: current?.releaseId && releaseIds.includes(current.releaseId) ? current.releaseId : null,
      evaluationCaseIds: uniq(evalRows.map(row => row.id)), sourceDocumentIds: uniq(sourceRows.map(row => row.id)) }
    return { ...result, fingerprint: contentFingerprint(result) }
  }
  async entityImpact(id: string) {
    if (!(await this.db.select({ id: entities.id }).from(entities).where(eq(entities.id, id))).length) throw notFound()
    return this.impact(this.db, [id])
  }
  async baseImpact(id: string) {
    if (!(await this.db.select({ id: bases.id }).from(bases).where(eq(bases.id, id))).length) throw notFound()
    const members = await this.db.select({ id: entities.id }).from(entities).where(and(eq(entities.primaryBaseId, id), isNull(entities.archivedAt)))
    return this.impact(this.db, members.map(row => row.id), id)
  }
  async archiveEntity(id: string, input: Parameters<KnowledgeContentRepository['archiveEntity']>[1], actor: KnowledgeWriteActor) {
    await this.db.transaction(async tx => {
      await graphLock(tx)
      const [entity] = await tx.select().from(entities).where(eq(entities.id, id)).for('update')
      if (!entity) throw notFound()
      if (entity.revision !== input.expectedRevision) throw conflict(entity.revision)
      const impact = await this.impact(tx, [id])
      if (impact.fingerprint !== input.impactHash) throw knowledgeError('KNOWLEDGE_REVISION_CONFLICT', 'The archive impact changed. Review it again.')
      if (entity.archivedAt) return
      await tx.update(entities).set({ archivedAt: new Date(), revision: entity.revision + 1 }).where(eq(entities.id, id))
      await bumpGraph(tx); await audit(tx, actor, 'entity.archive', 'entity', id, impact.fingerprint, contentFingerprint({ reason: input.reason }), { reason: input.reason })
    })
  }
  async archiveBase(id: string, input: Parameters<KnowledgeContentRepository['archiveBase']>[1], actor: KnowledgeWriteActor) {
    await this.db.transaction(async tx => {
      await graphLock(tx)
      const [base] = await tx.select().from(bases).where(eq(bases.id, id)).for('update')
      if (!base) throw notFound()
      if (base.revision !== input.expectedRevision) throw conflict(base.revision)
      const members = await tx.select({ id: entities.id }).from(entities).where(and(eq(entities.primaryBaseId, id), isNull(entities.archivedAt)))
      const impact = await this.impact(tx, members.map(row => row.id), id)
      if (impact.fingerprint !== input.impactHash) throw knowledgeError('KNOWLEDGE_REVISION_CONFLICT', 'The archive impact changed. Review it again.')
      // Entries remain intact and visible for maintenance; the archived library
      // prevents new writes and is excluded from future manifests.
      if (base.archivedAt) return
      await tx.update(bases).set({ archivedAt: new Date(), revision: base.revision + 1 }).where(eq(bases.id, id))
      await bumpGraph(tx); await audit(tx, actor, 'base.archive', 'base', id, impact.fingerprint, contentFingerprint({ reason: input.reason }), { reason: input.reason })
    })
  }
  async submitReview(id: string, input: Parameters<KnowledgeContentRepository['submitReview']>[1], actor: KnowledgeWriteActor) {
    await this.db.transaction(async tx => {
      await graphLock(tx)
      const [entity] = await tx.select().from(entities).where(eq(entities.id, id)).for('update')
      if (!entity || entity.archivedAt) throw notFound()
      if (entity.headVersionId !== input.versionId) throw conflict(entity.revision)
      await audit(tx, actor, 'review.submit', 'entity_version', input.versionId, null, contentFingerprint({ reason: input.reason }), { reason: input.reason })
    })
  }
  async review(input: Parameters<KnowledgeContentRepository['review']>[0], actor: KnowledgeWriteActor) {
    await this.db.transaction(async tx => {
      await graphLock(tx)
      if (input.target.kind === 'entity') {
        const [target] = await tx.select({ version: ev, entity: entities }).from(ev).innerJoin(entities, eq(entities.id, ev.entityId)).where(eq(ev.id, input.target.versionId)).for('update', { of: entities })
        if (!target) throw notFound()
        if (input.decision === 'approve') {
          if (target.entity.archivedAt) throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'Archived entries cannot be approved.')
          await checkBase(tx, target.entity.primaryBaseId)
          const source = await tx.select().from(sources).where(eq(sources.entityVersionId, target.version.id))
          if (target.version.provenanceKind !== 'inferred' && !source.length) throw knowledgeError('KNOWLEDGE_SOURCE_SPAN_INVALID', 'Documented and anecdotal entries need source evidence before approval.')
          const projected = await tx.select().from(projections).where(eq(projections.entityVersionId, target.version.id))
          if (target.entity.kind !== 'concept' && !projected.length) throw knowledgeError('KNOWLEDGE_CONDITION_INVALID', 'Executable entries need a projection before approval.')
        }
        await tx.insert(reviews).values({ id: newId('kre'), entityVersionId: target.version.id, decision: input.decision, reviewerId: actor.userId, reason: input.reason })
      } else {
        const [target] = await tx.select({ version: rv, relation: relations }).from(rv).innerJoin(relations, eq(relations.id, rv.relationId)).where(eq(rv.id, input.target.versionId)).for('update', { of: relations })
        if (!target) throw notFound()
        if (input.decision === 'approve') {
          if (target.relation.archivedAt) throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'Archived relations cannot be approved.')
          await validateRelationReview(tx, target.relation, target.version)
          const linked = await tx.select().from(evidence).where(eq(evidence.relationVersionId, target.version.id))
          if (['requires', 'conflicts_with'].includes(target.relation.type) && !linked.length && !(target.version.origin === 'curator_assertion' && target.version.rationale.trim())) throw knowledgeError('KNOWLEDGE_SOURCE_SPAN_INVALID', 'Strong relations require evidence or a curator rationale.')
        }
        await tx.insert(reviews).values({ id: newId('kre'), relationVersionId: target.version.id, decision: input.decision, reviewerId: actor.userId, reason: input.reason })
      }
      await audit(tx, actor, `review.${input.decision}`, `${input.target.kind}_version`, input.target.versionId, null, contentFingerprint({ reason: input.reason }))
    })
  }

  async listDocuments(query: Parameters<KnowledgeContentRepository['listDocuments']>[0]) {
    const filter = and(archivedFilter(documents.archivedAt, query.archive), query.base ? eq(documents.baseId, query.base) : undefined, query.q ? ilike(documents.title, searchTerm(query.q)) : undefined)
    const [rows, total] = await Promise.all([
      this.db.select({ id: documents.id, baseId: documents.baseId, title: documents.title, headVersionId: documents.headVersionId, revision: documents.revision, archivedAt: documents.archivedAt, createdAt: documents.createdAt }).from(documents).innerJoin(dv, eq(dv.id, documents.headVersionId)).where(filter).orderBy(query.sort === 'title_asc' ? asc(documents.title) : query.sort === 'created_desc' ? desc(documents.createdAt) : desc(dv.createdAt), asc(documents.id)).limit(query.pageSize).offset((query.page - 1) * query.pageSize),
      this.db.select({ total: count() }).from(documents).where(filter),
    ])
    return { items: rows.map(row => KnowledgeDocumentSchema.parse({ ...row, createdAt: iso(row.createdAt), archivedAt: iso(row.archivedAt) })), page: query.page, pageSize: query.pageSize, total: total[0]!.total }
  }
  async getDocument(id: string) {
    const [document] = await this.db.select().from(documents).where(eq(documents.id, id))
    if (!document) return undefined
    const versions = await this.db.select({ id: dv.id, documentId: dv.documentId, version: dv.version, title: dv.title, originalHash: dv.originalHash, textHash: dv.textHash, parserVersion: dv.parserVersion, sourceMetadata: dv.sourceMetadata, createdAt: dv.createdAt }).from(dv).where(eq(dv.documentId, id)).orderBy(desc(dv.version))
    return KnowledgeDocumentDetailSchema.parse({ ...document, createdAt: iso(document.createdAt), archivedAt: iso(document.archivedAt), versions: versions.map(version => ({ ...version, createdAt: iso(version.createdAt) })) })
  }
  async getDocumentVersion(id: string, versionId: string) {
    const [row] = await this.db.select({ version: dv, title: dv.title }).from(dv).where(and(eq(dv.documentId, id), eq(dv.id, versionId)))
    if (!row) return undefined
    const sourceSpans = await this.db.select().from(spans).where(eq(spans.documentVersionId, versionId)).orderBy(asc(spans.ordinal))
    const parents = sourceParentContexts(row.version.extractedText, sourceSpans)
    return KnowledgeDocumentVersionSchema.parse({ ...row.version, title: row.title, text: row.version.extractedText, createdAt: iso(row.version.createdAt), spans: sourceSpans.map(span => ({ ...span, ...(parents.has(span.id) ? { parentContext: parents.get(span.id) } : {}) })) })
  }
  async documentObjectKey(id: string, versionId: string) {
    return (await this.db.select({ key: dv.objectKey }).from(dv).where(and(eq(dv.documentId, id), eq(dv.id, versionId))))[0]?.key
  }
  async isDocumentObjectReferenced(key: string) { return (await this.db.select({ id: dv.id }).from(dv).where(eq(dv.objectKey, key)).limit(1)).length > 0 }

  async createDocument(input: Parameters<KnowledgeContentRepository['createDocument']>[0], stored: Parameters<KnowledgeContentRepository['createDocument']>[1], actor: KnowledgeWriteActor) {
    const id = newId('kd')
    const versionId = await this.db.transaction(async tx => {
      await checkBase(tx, input.baseId)
      await tx.insert(documents).values({ id, baseId: input.baseId, title: input.title })
      const versionId = await insertKnowledgeDocumentVersion(tx, id, 1, input, stored)
      await tx.update(documents).set({ headVersionId: versionId }).where(eq(documents.id, id))
      await audit(tx, actor, 'document.create', 'document', id, null, stored.originalHash)
      return versionId
    })
    return (await this.getDocumentVersion(id, versionId))!
  }
  async createDocumentVersion(id: string, input: Parameters<KnowledgeContentRepository['createDocumentVersion']>[1], stored: Parameters<KnowledgeContentRepository['createDocumentVersion']>[2], actor: KnowledgeWriteActor) {
    const versionId = await this.db.transaction(async tx => {
      const [document] = await tx.select().from(documents).where(eq(documents.id, id)).for('update')
      if (!document || document.archivedAt) throw notFound()
      if (document.revision !== input.expectedRevision) throw conflict(document.revision)
      await checkBase(tx, document.baseId)
      const [head] = await tx.select().from(dv).where(eq(dv.id, document.headVersionId!))
      if (head!.textHash === textHash(input.text) && contentFingerprint(head!.sourceMetadata) === contentFingerprint(input.sourceMetadata) && document.title === input.title) return head!.id
      const versionId = await insertKnowledgeDocumentVersion(tx, id, head!.version + 1, input, stored)
      await tx.update(documents).set({ headVersionId: versionId, title: input.title, revision: document.revision + 1 }).where(eq(documents.id, id))
      await audit(tx, actor, 'document.version', 'document', id, head!.originalHash, stored.originalHash)
      return versionId
    })
    return (await this.getDocumentVersion(id, versionId))!
  }
}
