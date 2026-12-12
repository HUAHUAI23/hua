import { and, desc, eq, inArray, isNotNull, isNull, ne } from 'drizzle-orm'
import { DEFAULT_KNOWLEDGE_POLICY, type KnowledgeReleaseProposal, type KnowledgeReleaseProposalExclusion } from '@mina/contracts/modules/knowledge'
import * as k from '../../../db/knowledge-schema'
import { reviewState, type KnowledgeDb } from './knowledge-db.helpers'
import { loadReleaseMaterial, readRelease, type ReleaseIssue } from './knowledge-release-material'

// Integrity failures in frozen source text cannot be fixed by leaving an item
// out; they stay visible so an administrator repairs the source instead.
const UNRESOLVABLE = new Set(['source_missing', 'source_hash', 'span_hash', 'base_archived'])
const MAX_ROUNDS = 50

async function usableEmbeddingProfiles(db: KnowledgeDb) {
  return db.select({ profileId: k.knowledgeModelProfiles.id, versionId: k.knowledgeModelProfileVersions.id }).from(k.knowledgeModelProfiles)
    .innerJoin(k.knowledgeModelProfileVersions, eq(k.knowledgeModelProfileVersions.id, k.knowledgeModelProfiles.headVersionId))
    .innerJoin(k.knowledgePlatformBindingVersions, eq(k.knowledgePlatformBindingVersions.id, k.knowledgeModelProfileVersions.encryptedBindingVersionId))
    .innerJoin(k.knowledgePlatformBindings, eq(k.knowledgePlatformBindings.id, k.knowledgePlatformBindingVersions.bindingId))
    .where(and(eq(k.knowledgeModelProfiles.purpose, 'embedding'), isNull(k.knowledgeModelProfiles.retiredAt), isNull(k.knowledgePlatformBindingVersions.revokedAt), isNull(k.knowledgePlatformBindings.retiredAt), isNotNull(k.knowledgeModelProfileVersions.dimensions), eq(k.knowledgeModelProfileVersions.distance, 'cosine')))
    // Same preference as the initial-pack indexer: the most recently configured usable head.
    .orderBy(desc(k.knowledgeModelProfileVersions.createdAt), desc(k.knowledgeModelProfileVersions.id))
}
const changed = (before: Map<string, string>, after: Map<string, string>) => {
  let added = 0, updated = 0, removed = 0
  for (const [id, version] of after) if (!before.has(id)) added++; else if (before.get(id) !== version) updated++
  for (const id of before.keys()) if (!after.has(id)) removed++
  return { added, updated, removed }
}

/**
 * Resolves the largest release the gate accepts: every approved head version of
 * live entries and relations, minus whatever `loadReleaseMaterial` blocks. Each
 * round removes the blocked items and re-validates, because dropping an entry
 * can orphan a strong relation that then blocks its own source entry.
 */
export async function proposeKnowledgeRelease(db: KnowledgeDb): Promise<Omit<KnowledgeReleaseProposal, 'serverRuntimeEnabled'>> {
  const [pointer] = await db.select().from(k.knowledgeActiveRelease)
  const active = pointer?.releaseId ? await readRelease(db, pointer.releaseId) : null
  const [heads, relationHeads, bases, profiles] = await Promise.all([
    db.select({ id: k.knowledgeEntities.id, versionId: k.knowledgeEntityVersions.id, baseId: k.knowledgeEntities.primaryBaseId, title: k.knowledgeEntityVersions.title, review: reviewState(k.knowledgeEntityVersions.id) }).from(k.knowledgeEntities)
      .innerJoin(k.knowledgeEntityVersions, eq(k.knowledgeEntityVersions.id, k.knowledgeEntities.headVersionId)).innerJoin(k.knowledgeBases, eq(k.knowledgeBases.id, k.knowledgeEntities.primaryBaseId))
      .where(and(isNull(k.knowledgeEntities.archivedAt), isNull(k.knowledgeEntities.mergedIntoId), isNull(k.knowledgeBases.archivedAt))),
    db.select({ id: k.knowledgeRelations.id, versionId: k.knowledgeRelationVersions.id, type: k.knowledgeRelations.type, fromVersionId: k.knowledgeRelationVersions.fromVersionId, toVersionId: k.knowledgeRelationVersions.toVersionId, review: reviewState(k.knowledgeRelationVersions.id, 'relation') }).from(k.knowledgeRelations)
      .innerJoin(k.knowledgeRelationVersions, eq(k.knowledgeRelationVersions.id, k.knowledgeRelations.headVersionId))
      .where(and(isNull(k.knowledgeRelations.archivedAt), ne(k.knowledgeRelations.type, 'supersedes'))),
    db.select({ id: k.knowledgeBases.id, versionId: k.knowledgeBases.headVersionId }).from(k.knowledgeBases).where(isNull(k.knowledgeBases.archivedAt)),
    usableEmbeddingProfiles(db),
  ])
  const baseHeads = new Map(bases.filter(row => row.versionId).map(row => [row.id, row.versionId!]))
  const approved = heads.filter(row => row.review === 'approved' && baseHeads.has(row.baseId)), titles = new Map(heads.map(row => [row.versionId, row.title]))
  const entities = new Map(approved.map(row => [row.versionId, row]))
  const candidates = relationHeads.filter(row => row.review === 'approved'), dropped = new Set<string>(), excluded: KnowledgeReleaseProposalExclusion[] = []
  const relationTitle = (row: { fromVersionId: string; toVersionId: string; type: string }) => `${titles.get(row.fromVersionId) ?? row.fromVersionId} → ${titles.get(row.toVersionId) ?? row.toVersionId} (${row.type})`
  const dropEntity = (versionId: string, code: string) => {
    const row = entities.get(versionId)
    if (!row) return false
    entities.delete(versionId); excluded.push({ kind: 'entity', id: row.id, versionId, title: row.title, code })
    return true
  }
  const current = () => candidates.filter(row => !dropped.has(row.versionId) && entities.has(row.fromVersionId) && entities.has(row.toVersionId))
  const validate = async (relations: typeof candidates) => entities.size ? (await loadReleaseMaterial(db, { baseVersionIds: [...new Set([...entities.values()].map(row => baseHeads.get(row.baseId)!))], entityVersionIds: [...entities.keys()], relationVersionIds: relations.map(row => row.versionId), policyVersionId: 'proposal', embeddingProfileVersionId: null }, false, true)).issues : []
  for (let round = 0; round < MAX_ROUNDS && entities.size; round++) {
    const relations = current(), issues = await validate(relations)
    const fixable = issues.filter(issue => !UNRESOLVABLE.has(issue.code))
    if (!fixable.length) break
    const byVersion = new Map(relations.map(row => [row.versionId, row])), byIdentity = new Map(relations.map(row => [row.id, row]))
    const missing = fixable.filter(issue => issue.code === 'strong_relation_missing').map(issue => issue.targetId!)
    const strong = missing.length ? await db.select({ versionId: k.knowledgeRelationVersions.id, type: k.knowledgeRelations.type, fromVersionId: k.knowledgeRelationVersions.fromVersionId, toVersionId: k.knowledgeRelationVersions.toVersionId }).from(k.knowledgeRelationVersions).innerJoin(k.knowledgeRelations, eq(k.knowledgeRelations.id, k.knowledgeRelationVersions.relationId)).where(inArray(k.knowledgeRelationVersions.id, missing)) : []
    let progressed = false
    for (const issue of fixable) {
      const target = issue.targetId ?? ''
      if (issue.code === 'strong_relation_missing') {
        const edge = strong.find(row => row.versionId === target)
        // The gate names the relation; the entry that depends on it is what must go.
        const source = edge && (entities.has(edge.fromVersionId) ? edge.fromVersionId : edge.type === 'conflicts_with' ? edge.toVersionId : undefined)
        if (source) progressed = dropEntity(source, issue.code) || progressed
        continue
      }
      if (entities.has(target)) { progressed = dropEntity(target, issue.code) || progressed; continue }
      const edge = byVersion.get(target) ?? byIdentity.get(target)
      if (edge && !dropped.has(edge.versionId)) { dropped.add(edge.versionId); excluded.push({ kind: 'relation', id: edge.id, versionId: edge.versionId, title: relationTitle(edge), code: issue.code }); progressed = true }
    }
    if (!progressed) break
  }
  // Whatever the final manifest still fails on is reported, never silently kept.
  const relations = current(), unresolved: ReleaseIssue[] = await validate(relations)
  const kept = [...entities.values()], baseVersionIds = [...new Set(kept.map(row => baseHeads.get(row.baseId)!))].sort()
  const activeProfile = active?.manifest.embeddingProfileVersionId ?? null
  const activeProfileId = activeProfile ? (await db.select({ profileId: k.knowledgeModelProfileVersions.profileId }).from(k.knowledgeModelProfileVersions).where(eq(k.knowledgeModelProfileVersions.id, activeProfile)))[0]?.profileId : undefined
  // Keep the live semantic space (at its latest usable version) before falling back to any usable profile.
  const embeddingProfileVersionId = (profiles.find(row => row.profileId === activeProfileId) ?? profiles[0])?.versionId ?? null
  const draft = { baseVersionIds, entityVersionIds: kept.map(row => row.versionId).sort(), relationVersionIds: relations.map(row => row.versionId).sort(), embeddingProfileVersionId, policy: active?.policy ?? DEFAULT_KNOWLEDGE_POLICY, parentId: active?.release.id ?? null }
  const [liveEntities, liveRelations] = active ? await Promise.all([
    db.select().from(k.knowledgeReleaseEntities).where(eq(k.knowledgeReleaseEntities.releaseId, active.release.id)),
    db.select().from(k.knowledgeReleaseRelations).where(eq(k.knowledgeReleaseRelations.releaseId, active.release.id)),
  ]) : [[], []]
  const entityChanges = changed(new Map(liveEntities.map(row => [row.entityId, row.entityVersionId])), new Map(kept.map(row => [row.id, row.versionId])))
  const relationChanges = changed(new Map(liveRelations.map(row => [row.relationId, row.relationVersionId])), new Map(relations.map(row => [row.id, row.versionId])))
  const liveBases = [...(active?.manifest.baseVersionIds ?? [])].sort()
  const changes = { ...entityChanges, relations: relationChanges.added + relationChanges.updated + relationChanges.removed, basesChanged: liveBases.join() !== baseVersionIds.join(), embeddingChanged: Boolean(active) && activeProfile !== embeddingProfileVersionId }
  const upToDate = Boolean(active) && !changes.added && !changes.updated && !changes.removed && !changes.relations && !changes.basesChanged && !changes.embeddingChanged
  return { draft, changes, upToDate, pendingReview: heads.length - approved.length, excluded, unresolved }
}
