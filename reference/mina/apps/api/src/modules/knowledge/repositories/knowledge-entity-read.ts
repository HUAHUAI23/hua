import { asc, inArray } from 'drizzle-orm'
import { KnowledgeEntityContentSchema, type KnowledgeEntityContent } from '@mina/contracts/modules/knowledge'
import { knowledgeEntityVersions as ev, knowledgeProjections as projections, knowledgeEntitySources as sources } from '../../../db/knowledge-schema'
import type { KnowledgeDb } from './knowledge-db.helpers'

export const knowledgeEntityContentFromRows = (row: typeof ev.$inferSelect, projected: typeof projections.$inferSelect[], sourceRows: typeof sources.$inferSelect[]): KnowledgeEntityContent => KnowledgeEntityContentSchema.parse({
  title: row.title, aliases: row.aliases, summary: row.summary, content: row.contentJson, applicability: row.applicabilityJson,
  strength: row.strength, provenanceKind: row.provenanceKind, extractorConfidence: row.extractorConfidence, validation: row.validationMetadata,
  projections: projected.map(p => ({ stage: p.stage, slot: p.slot, text: p.text, when: p.applicabilityJson })), sources: sourceRows.map(s => ({ spanId: s.spanId, role: s.role })),
})
export async function readKnowledgeEntityContents(db: KnowledgeDb, versionIds: string[]) {
  if (!versionIds.length) return new Map<string, KnowledgeEntityContent>()
  const [versions, projected, linked] = await Promise.all([
    db.select().from(ev).where(inArray(ev.id, versionIds)),
    db.select().from(projections).where(inArray(projections.entityVersionId, versionIds)).orderBy(asc(projections.entityVersionId), asc(projections.stage), asc(projections.slot)),
    db.select().from(sources).where(inArray(sources.entityVersionId, versionIds)).orderBy(asc(sources.entityVersionId), asc(sources.spanId), asc(sources.role)),
  ])
  const group = <T extends { entityVersionId: string }>(items: T[]) => { const grouped = new Map<string, T[]>(); for (const item of items) { const values = grouped.get(item.entityVersionId) ?? []; values.push(item); grouped.set(item.entityVersionId, values) }; return grouped }
  const projectionsByVersion = group(projected), sourcesByVersion = group(linked)
  return new Map(versions.map(version => [version.id, knowledgeEntityContentFromRows(version, projectionsByVersion.get(version.id) ?? [], sourcesByVersion.get(version.id) ?? [])]))
}
export async function readKnowledgeEntityContent(db: KnowledgeDb, versionId: string) {
  return (await readKnowledgeEntityContents(db, [versionId])).get(versionId)
}
