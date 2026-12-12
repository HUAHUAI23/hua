import { inArray } from 'drizzle-orm'
import type { KnowledgeEntityContent } from '@mina/contracts/modules/knowledge'
import { knowledgeEntityVersions as versions, knowledgeEntitySources as sources, knowledgeProjections as projections, knowledgeSourceSpans as spans } from '../../../db/knowledge-schema'
import { contentFingerprint } from '../domain/content-fingerprint'
import { knowledgeError } from '../knowledge-error'
import { newId, type KnowledgeDb } from './knowledge-db.helpers'

/** Composed by content edits and candidate acceptance in their owning transaction. */
export async function insertKnowledgeEntityVersion(db: KnowledgeDb, entityId: string, version: number, content: KnowledgeEntityContent, id = newId('kev')) {
  const ids = [...new Set(content.sources.map(source => source.spanId))]
  if (ids.length && (await db.select({ id: spans.id }).from(spans).where(inArray(spans.id, ids))).length !== ids.length) throw knowledgeError('KNOWLEDGE_SOURCE_SPAN_INVALID', 'A source span no longer exists.')
  const hash = contentFingerprint(content)
  await db.insert(versions).values({ id, entityId, version, contentHash: hash, title: content.title, aliases: content.aliases, summary: content.summary,
    contentJson: content.content, applicabilityJson: content.applicability, strength: content.strength, provenanceKind: content.provenanceKind, extractorConfidence: content.extractorConfidence, validationMetadata: content.validation })
  if (content.projections.length) await db.insert(projections).values(content.projections.map(projection => ({ id: newId('kp'), entityVersionId: id, stage: projection.stage, slot: projection.slot, text: projection.text,
    applicabilityJson: projection.when, contentHash: contentFingerprint(projection), tokenEstimate: Math.max(1, Math.ceil(new TextEncoder().encode(projection.text).length / 2)) })))
  if (content.sources.length) await db.insert(sources).values(content.sources.map(source => ({ entityVersionId: id, spanId: source.spanId, role: source.role })))
  return { id, hash }
}
