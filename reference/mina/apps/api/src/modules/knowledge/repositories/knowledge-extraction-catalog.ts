import { eq, inArray } from 'drizzle-orm'
import { KnowledgeExtractionCatalogSchema, type KnowledgeStartExtraction } from '@mina/contracts/modules/knowledge'
import { knowledgeEntities as entities, knowledgeEntityVersions as versions, knowledgeBases as bases, knowledgeBaseVersions as baseVersions } from '../../../db/knowledge-schema'
import { contentFingerprint } from '../domain/content-fingerprint'
import { knowledgeError } from '../knowledge-error'
import { conflict, notFound, type KnowledgeDb } from './knowledge-db.helpers'

/** Caller holds the graph lock before any document/base lock. Read only current,
 * explicitly selected heads, then freeze the complete catalog in the job. */
export async function readKnowledgeExtractionCatalog(db: KnowledgeDb, concepts: KnowledgeStartExtraction['concepts'] = []) {
  if (!concepts.length) return []
  const rows = await db.select({ entity: entities, version: versions, base: bases, baseVersion: baseVersions }).from(entities)
    .innerJoin(versions, eq(versions.id, entities.headVersionId)).innerJoin(bases, eq(bases.id, entities.primaryBaseId))
    .innerJoin(baseVersions, eq(baseVersions.id, bases.headVersionId)).where(inArray(entities.id, concepts.map(concept => concept.entityId))).for('share')
  return KnowledgeExtractionCatalogSchema.parse([...concepts].sort((a, b) => a.entityId.localeCompare(b.entityId)).map(selected => {
    const row = rows.find(row => row.entity.id === selected.entityId)
    if (!row) throw notFound()
    if (row.entity.revision !== selected.expectedRevision || row.version.id !== selected.versionId) throw conflict(row.entity.revision)
    if (row.entity.kind !== 'concept') throw knowledgeError('KNOWLEDGE_CONDITION_INVALID', 'The extraction catalog accepts only concepts.')
    if (row.entity.archivedAt || row.entity.mergedIntoId || row.base.archivedAt) throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'The extraction catalog requires active concepts and knowledge bases.')
    return { key: `catalog:${contentFingerprint({ entityVersionId: row.version.id })}`, entityId: row.entity.id, versionId: row.version.id, version: row.version.version, revision: row.entity.revision,
      title: row.version.title, aliases: row.version.aliases, summary: row.version.summary, stages: row.version.applicabilityJson.stages,
      base: { id: row.base.id, versionId: row.baseVersion.id, key: row.base.key, name: row.baseVersion.name },
    }
  }))
}
