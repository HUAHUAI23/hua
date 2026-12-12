import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import { DEFAULT_KNOWLEDGE_POLICY, KnowledgeRelationContentSchema } from '@mina/contracts/modules/knowledge'
import type { MinaDbClient } from '../../../db/client'
import * as k from '../../../db/knowledge-schema'
import { contentFingerprint } from '../domain/content-fingerprint'
import { initialBases, initialEntities, initialRelations, initialSources, initialManifest, initialKnowledgeSummary, INITIAL_KNOWLEDGE_ACTOR, INITIAL_KNOWLEDGE_HASH, INITIAL_KNOWLEDGE_PACK } from '../seeds/initial-knowledge'
import { insertKnowledgeEntityVersion } from './knowledge-entity-write'
import { audit, bumpGraph, graphLock, newId, type KnowledgeDb } from './knowledge-db.helpers'
import { DrizzleKnowledgePublicationRepository } from './drizzle-knowledge-publication.repository'

const actor = { userId: INITIAL_KNOWLEDGE_ACTOR, requestId: `seed:${INITIAL_KNOWLEDGE_PACK}` }
const receiptWhere = and(eq(k.knowledgeAuditEvents.action, 'seed.sync'), eq(k.knowledgeAuditEvents.targetId, INITIAL_KNOWLEDGE_PACK), eq(k.knowledgeAuditEvents.actorId, INITIAL_KNOWLEDGE_ACTOR))
async function receipt(db: KnowledgeDb) {
  const [row] = await db.select().from(k.knowledgeAuditEvents).where(receiptWhere).limit(1)
  if (row && row.afterHash !== INITIAL_KNOWLEDGE_HASH) throw new Error('Initial knowledge edition changed. Use a new pack version instead of overwriting an installed edition.')
  return row
}
const reviewReason = '系统初始知识包的入库许可：按用户提供材料提炼并通过结构校验，允许构建待发布索引；非人工实测，validation仍为unverified。启用前可在管理台复核或撤回。'

/** One graph transaction: either the complete edition and receipt exist, or none
 * does. A repeated sync never re-approves, resurrects or replaces administrator edits. */
export async function syncInitialKnowledge(db: MinaDbClient) {
  const installed = await db.transaction(async tx => {
    await graphLock(tx)
    if (await receipt(tx)) return false
    for (const base of initialBases) {
      await tx.insert(k.knowledgeBases).values({ id: base.id, key: `initial-${base.key}-v1`, createdBy: INITIAL_KNOWLEDGE_ACTOR })
      await tx.insert(k.knowledgeBaseVersions).values({ id: base.versionId, baseId: base.id, version: 1, contentHash: contentFingerprint(base.content), ...base.content })
      await tx.update(k.knowledgeBases).set({ headVersionId: base.versionId }).where(eq(k.knowledgeBases.id, base.id))
    }
    for (const source of initialSources) {
      const baseId = initialBases.find(base => base.key === source.base)!.id
      await tx.insert(k.knowledgeDocuments).values({ id: source.id, baseId, title: source.title })
      await tx.insert(k.knowledgeDocumentVersions).values({ id: source.versionId, documentId: source.id, version: 1, title: source.title, objectKey: source.objectKey, originalHash: source.hash, extractedText: source.text, textHash: source.hash, parserVersion: 'initial-verbatim-excerpts-v1', sourceMetadata: source.metadata })
      await tx.insert(k.knowledgeSourceSpans).values(source.spans)
      await tx.update(k.knowledgeDocuments).set({ headVersionId: source.versionId }).where(eq(k.knowledgeDocuments.id, source.id))
    }
    for (const entity of initialEntities) {
      await tx.insert(k.knowledgeEntities).values({ id: entity.id, primaryBaseId: entity.baseId, kind: entity.kind })
      await insertKnowledgeEntityVersion(tx, entity.id, 1, entity.content, entity.versionId)
      await tx.update(k.knowledgeEntities).set({ headVersionId: entity.versionId }).where(eq(k.knowledgeEntities.id, entity.id))
      await tx.insert(k.knowledgeReviewEvents).values({ id: newId('kre'), entityVersionId: entity.versionId, decision: 'approve', reviewerId: INITIAL_KNOWLEDGE_ACTOR, reason: reviewReason })
    }
    for (const relation of initialRelations) {
      const content = KnowledgeRelationContentSchema.parse({ fromVersionId: relation.fromVersionId, toVersionId: relation.toVersionId, origin: 'curator_assertion', rationale: '初始资料按使用场景分类；分类不代表模型验证或强制采用。', evidenceSpanIds: [relation.evidenceSpanId] })
      await tx.insert(k.knowledgeRelations).values({ id: relation.id, type: 'classified_as', fromEntityId: relation.fromEntityId, toEntityId: relation.toEntityId })
      await tx.insert(k.knowledgeRelationVersions).values({ id: relation.versionId, relationId: relation.id, version: 1, fromEntityId: relation.fromEntityId, toEntityId: relation.toEntityId, fromVersionId: relation.fromVersionId, toVersionId: relation.toVersionId, contentHash: contentFingerprint(content), conditionJson: null, conditionHash: contentFingerprint(null), origin: content.origin, rationale: content.rationale })
      await tx.insert(k.knowledgeRelationEvidence).values({ relationVersionId: relation.versionId, spanId: relation.evidenceSpanId, evidenceKind: 'inference', note: content.rationale })
      await tx.update(k.knowledgeRelations).set({ headVersionId: relation.versionId }).where(eq(k.knowledgeRelations.id, relation.id))
      await tx.insert(k.knowledgeReviewEvents).values({ id: newId('kre'), relationVersionId: relation.versionId, decision: 'approve', reviewerId: INITIAL_KNOWLEDGE_ACTOR, reason: reviewReason })
    }
    await bumpGraph(tx)
    await audit(tx, actor, 'seed.sync', 'seed-pack', INITIAL_KNOWLEDGE_PACK, null, INITIAL_KNOWLEDGE_HASH, { ...initialKnowledgeSummary(), manifest: initialManifest })
    return true
  })
  return { ...initialKnowledgeSummary(), installed }
}

/** Reconciles persisted intent, including profile-before-seed and crash recovery.
 * Only queues the existing budgeted, fenced indexing pipeline. Never activates
 * a release, retries terminal work or changes runtime rollout settings. */
export class InitialKnowledgeIndexer {
  constructor(private readonly db: MinaDbClient, private readonly publication = new DrizzleKnowledgePublicationRepository(db)) {}
  async reconcile() {
    if (!await receipt(this.db)) return { state: 'seed_missing' as const }
    // Most recently configured usable embedding head wins. Do not fall back to
    // revoked/retired credentials or pick extraction/reranking profiles.
    const [profile] = await this.db.select({ versionId: k.knowledgeModelProfileVersions.id }).from(k.knowledgeModelProfiles)
      .innerJoin(k.knowledgeModelProfileVersions, eq(k.knowledgeModelProfileVersions.id, k.knowledgeModelProfiles.headVersionId))
      .innerJoin(k.knowledgePlatformBindingVersions, eq(k.knowledgePlatformBindingVersions.id, k.knowledgeModelProfileVersions.encryptedBindingVersionId))
      .innerJoin(k.knowledgePlatformBindings, eq(k.knowledgePlatformBindings.id, k.knowledgePlatformBindingVersions.bindingId))
      .where(and(eq(k.knowledgeModelProfiles.purpose, 'embedding'), isNull(k.knowledgeModelProfiles.retiredAt), isNull(k.knowledgePlatformBindings.retiredAt), isNull(k.knowledgePlatformBindingVersions.revokedAt)))
      .orderBy(desc(k.knowledgeModelProfileVersions.createdAt), desc(k.knowledgeModelProfileVersions.id)).limit(1)
    if (!profile) return { state: 'embedding_missing' as const }
    const requestId = `seed-index:${contentFingerprint({ pack: INITIAL_KNOWLEDGE_PACK, hash: INITIAL_KNOWLEDGE_HASH, profileVersionId: profile.versionId })}`
    const [previous] = await this.db.select({ releaseId: k.knowledgeReleases.id, status: k.knowledgeReleases.status, built: sql<boolean>`exists(select 1 from knowledge_index_builds where release_id = ${k.knowledgeReleases.id})` })
      .from(k.knowledgeAuditEvents).innerJoin(k.knowledgeReleases, eq(k.knowledgeReleases.id, k.knowledgeAuditEvents.targetId))
      .where(and(eq(k.knowledgeAuditEvents.action, 'release.create'), eq(k.knowledgeAuditEvents.actorId, INITIAL_KNOWLEDGE_ACTOR), eq(k.knowledgeAuditEvents.requestId, requestId))).limit(1)
    if (previous && (previous.built || previous.status !== 'draft')) return { state: 'existing' as const, releaseId: previous.releaseId }
    const writeActor = { userId: INITIAL_KNOWLEDGE_ACTOR, requestId }
    const release = await this.publication.create({ ...initialManifest, policy: DEFAULT_KNOWLEDGE_POLICY, embeddingProfileVersionId: profile.versionId, parentId: null }, writeActor)
    if (release.builds.length || release.status !== 'draft') return { state: 'existing' as const, releaseId: release.id }
    await this.publication.build(release.id, { expectedRevision: release.revision, mode: 'incremental' }, writeActor)
    return { state: 'queued' as const, releaseId: release.id }
  }
}
