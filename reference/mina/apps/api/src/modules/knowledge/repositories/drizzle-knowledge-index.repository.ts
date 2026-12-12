import { and, count, eq, sql } from 'drizzle-orm'
import { KnowledgeBuildReportSchema } from '@mina/contracts/modules/knowledge'
import type { MinaDbClient, MinaDbTransaction } from '../../../db/client'
import * as k from '../../../db/knowledge-schema'
import { contentFingerprint, textHash } from '../domain/content-fingerprint'
import { knowledgeSearchTokens } from '../domain/search-text'
import { knowledgeError } from '../knowledge-error'
import { newId } from './knowledge-db.helpers'
import { checkpointKnowledgeItem, lockKnowledgeLease } from './drizzle-knowledge-jobs.repository'
import { loadReleaseMaterial, readRelease } from './knowledge-release-material'
import { releaseEmbeddingProfile } from './drizzle-knowledge-publication.repository'
import type { KnowledgeIndexInput, KnowledgeIndexRepository, KnowledgeIndexUnit } from './knowledge-index.repository'
import type { KnowledgeLease } from './knowledge-jobs.repository'

async function lockedBuild(tx: MinaDbTransaction, lease: KnowledgeLease, input: KnowledgeIndexInput) {
  const job = await lockKnowledgeLease(tx, lease)
  if (job.kind !== 'index' || job.targetId !== input.buildId || contentFingerprint(job.inputSnapshot) !== contentFingerprint(input)) throw knowledgeError('KNOWLEDGE_REVISION_CONFLICT', 'The index task does not match its fixed input.')
  const [build] = await tx.select().from(k.knowledgeIndexBuilds).where(eq(k.knowledgeIndexBuilds.id, input.buildId)).for('update')
  const [release] = await tx.select().from(k.knowledgeReleases).where(eq(k.knowledgeReleases.id, input.releaseId)).for('update')
  if (!build || !release || build.releaseId !== input.releaseId || build.manifestHash !== input.manifestHash || build.buildSpecHash !== input.specHash || release.manifestHash !== input.manifestHash || build.embeddingProfileVersionId !== input.profileVersionId) throw knowledgeError('KNOWLEDGE_BUILD_NOT_READY', 'Index inputs no longer match the frozen release.')
  if (release.revokedAt) throw knowledgeError('KNOWLEDGE_RELEASE_REVOKED', 'The release was revoked.')
  return { build, release }
}
export class DrizzleKnowledgeIndexRepository implements KnowledgeIndexRepository {
  constructor(private readonly db: MinaDbClient) {}
  async begin(lease: KnowledgeLease, input: KnowledgeIndexInput) {
    return this.db.transaction(async tx => {
      const { build, release } = await lockedBuild(tx, lease, input), { manifest } = await readRelease(tx, release.id)
      const material = await loadReleaseMaterial(tx, manifest, Boolean(release.firstActivatedAt))
      if (material.issues.length) throw knowledgeError('KNOWLEDGE_BUILD_NOT_READY', material.issues[0]!.message)
      const profile = await releaseEmbeddingProfile(tx, manifest.embeddingProfileVersionId)
      await tx.update(k.knowledgeIndexBuilds).set({ status: 'running' }).where(eq(k.knowledgeIndexBuilds.id, build.id))
      const versions = new Map(material.entities.map(row => [row.version.id, row.version]))
      return { profileVersionId: profile?.id ?? null, dimensions: profile?.dimensions ?? null, units: material.projections.map(projection => {
        const entry = versions.get(projection.entityVersionId)!, searchText = JSON.stringify({ title: entry.title, aliases: entry.aliases, summary: entry.summary, stage: projection.stage, slot: projection.slot, instruction: projection.text })
        return { id: projection.id, entityVersionId: entry.id, stage: projection.stage, slot: projection.slot, searchText, inputHash: textHash(searchText), projectionHash: projection.contentHash }
      }) }
    })
  }
  async cached(input: KnowledgeIndexInput, hash: string) {
    const [build] = await this.db.select().from(k.knowledgeIndexBuilds).where(eq(k.knowledgeIndexBuilds.id, input.buildId))
    if (!build?.embeddingSpaceId) return null
    const [embedding] = await this.db.select().from(k.knowledgeEmbeddings).where(and(eq(k.knowledgeEmbeddings.spaceId, build.embeddingSpaceId), eq(k.knowledgeEmbeddings.inputHash, hash)))
    return embedding?.vector ?? null
  }
  async complete(lease: KnowledgeLease, input: KnowledgeIndexInput, unit: KnowledgeIndexUnit, vector: number[] | null, reused: boolean) {
    await this.db.transaction(async tx => {
      const { build } = await lockedBuild(tx, lease, input)
      const [projection] = await tx.select().from(k.knowledgeProjections).where(eq(k.knowledgeProjections.id, unit.id))
      if (!projection || projection.entityVersionId !== unit.entityVersionId || projection.contentHash !== unit.projectionHash || textHash(unit.searchText) !== unit.inputHash) throw knowledgeError('KNOWLEDGE_BUILD_NOT_READY', 'The fixed projection changed.')
      let embeddingId: string | null = null
      if (build.embeddingSpaceId) {
        const [space] = await tx.select().from(k.knowledgeEmbeddingSpaces).where(eq(k.knowledgeEmbeddingSpaces.id, build.embeddingSpaceId))
        if (!space || !vector || vector.length !== space.dimensions || !vector.every(Number.isFinite) || !vector.some(value => value !== 0)) throw knowledgeError('KNOWLEDGE_EMBEDDING_SPACE_MISMATCH', 'The returned vector does not belong to this embedding space.')
        await tx.insert(k.knowledgeEmbeddings).values({ id: newId('kemb'), spaceId: space.id, dimensions: space.dimensions, inputHash: unit.inputHash, vector }).onConflictDoNothing({ target: [k.knowledgeEmbeddings.spaceId, k.knowledgeEmbeddings.inputHash] })
        embeddingId = (await tx.select().from(k.knowledgeEmbeddings).where(and(eq(k.knowledgeEmbeddings.spaceId, space.id), eq(k.knowledgeEmbeddings.inputHash, unit.inputHash))))[0]!.id
      } else if (vector) throw knowledgeError('KNOWLEDGE_EMBEDDING_SPACE_MISMATCH', 'A lexical build cannot contain unbound vectors.')
      await tx.insert(k.knowledgeSearchUnits).values({ id: newId('ksu'), buildId: build.id, releaseId: build.releaseId, entityVersionId: unit.entityVersionId, projectionId: unit.id, stage: unit.stage, slot: unit.slot, searchText: unit.searchText, tokens: knowledgeSearchTokens(unit.searchText), embeddingId, embeddingSpaceId: build.embeddingSpaceId, contentHash: unit.inputHash }).onConflictDoNothing({ target: [k.knowledgeSearchUnits.buildId, k.knowledgeSearchUnits.projectionId] })
      await checkpointKnowledgeItem(tx, lease, unit.id, `${reused ? 'reused' : vector ? 'embedded' : 'lexical'}:${unit.id}`)
    })
  }
  async finalize(lease: KnowledgeLease, input: KnowledgeIndexInput) {
    await this.db.transaction(async tx => {
      const { build, release } = await lockedBuild(tx, lease, input), { manifest } = await readRelease(tx, release.id)
      const material = await loadReleaseMaterial(tx, manifest, Boolean(release.firstActivatedAt)), units = await tx.select().from(k.knowledgeJobItems).where(eq(k.knowledgeJobItems.jobId, lease.jobId))
      const [indexed] = await tx.select({ total: count() }).from(k.knowledgeSearchUnits).where(eq(k.knowledgeSearchUnits.buildId, build.id))
      const failed = units.filter(item => item.itemKey !== 'finalize' && item.state !== 'succeeded')
      for (const item of failed) material.issues.push({ code: item.errorCode ?? 'index_incomplete', severity: 'blocker', targetId: item.itemKey, message: 'This projection was not indexed successfully.' })
      if (indexed!.total !== material.projections.length) material.issues.push({ code: 'index_count_mismatch', severity: 'blocker', targetId: build.id, message: 'The index projection count does not match the manifest.' })
      const [cost] = await tx.select({ unknown: sql<number>`count(*) filter (where ${k.knowledgePlatformCalls.costEstimate} is null)::int`, usd: sql<string>`coalesce(sum(${k.knowledgePlatformCalls.costEstimate}),0)` }).from(k.knowledgePlatformCalls).where(eq(k.knowledgePlatformCalls.jobId, lease.jobId))
      const success = !material.issues.some(issue => issue.severity === 'blocker')
      if (!build.embeddingSpaceId) material.issues.push({ code: 'lexical_only', severity: 'warning', message: 'This build has a lexical index only. Production requires an explicit lexical-only policy.' })
      material.issues.push({ code: 'media_unverified', severity: 'warning', message: 'Index checks do not establish real generated-media quality.' })
      const report = KnowledgeBuildReportSchema.parse({ manifestHash: build.manifestHash, buildSpecHash: build.buildSpecHash, conclusion: success ? 'warnings' : 'blocked', counts: { entities: material.entities.length, projections: material.projections.length, relations: material.relations.length, embedded: units.filter(item => item.resultRef?.startsWith('embedded:')).length, reused: units.filter(item => item.resultRef?.startsWith('reused:')).length, failed: failed.length }, issues: material.issues, durationMs: Date.now() - build.createdAt.getTime(), costEstimate: cost!.unknown ? null : Number(cost!.usd), suiteHash: contentFingerprint({ suite: 'index-integrity-v1', manifest: build.manifestHash, spec: build.buildSpecHash }), testsPassed: success })
      await tx.update(k.knowledgeIndexBuilds).set({ status: success ? 'succeeded' : 'failed', reportJson: report, reportHash: contentFingerprint(report), counts: report.counts }).where(eq(k.knowledgeIndexBuilds.id, build.id))
      await tx.update(k.knowledgeReleases).set({ status: success ? 'ready' : 'failed', revision: release.revision + 1 }).where(eq(k.knowledgeReleases.id, release.id))
      if (success) await checkpointKnowledgeItem(tx, lease, 'finalize', build.id)
      else await tx.update(k.knowledgeJobItems).set({ state: 'failed', errorCode: 'KNOWLEDGE_BUILD_NOT_READY' }).where(and(eq(k.knowledgeJobItems.jobId, lease.jobId), eq(k.knowledgeJobItems.itemKey, 'finalize')))
    })
  }
}
