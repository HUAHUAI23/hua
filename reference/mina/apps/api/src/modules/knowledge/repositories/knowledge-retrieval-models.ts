import { and, desc, eq, inArray, isNull } from 'drizzle-orm'
import * as k from '../../../db/knowledge-schema'
import type { KnowledgeDb } from './knowledge-db.helpers'

export interface KnowledgeRetrievalProfiles {
  planningProfileVersionId: string | null
  rerankingProfileVersionId: string | null
}

/** Pin once at run/evaluation creation, never resolve mutable heads mid-task. */
export async function latestKnowledgeRetrievalProfiles(db: KnowledgeDb): Promise<KnowledgeRetrievalProfiles> {
  const rows = await db.select({ purpose: k.knowledgeModelProfiles.purpose, id: k.knowledgeModelProfileVersions.id })
    .from(k.knowledgeModelProfiles)
    .innerJoin(k.knowledgeModelProfileVersions, eq(k.knowledgeModelProfileVersions.id, k.knowledgeModelProfiles.headVersionId))
    .innerJoin(k.knowledgePlatformBindingVersions, eq(k.knowledgePlatformBindingVersions.id, k.knowledgeModelProfileVersions.encryptedBindingVersionId))
    .innerJoin(k.knowledgePlatformBindings, eq(k.knowledgePlatformBindings.id, k.knowledgePlatformBindingVersions.bindingId))
    .where(and(inArray(k.knowledgeModelProfiles.purpose, ['planning', 'reranking']), isNull(k.knowledgeModelProfiles.retiredAt), isNull(k.knowledgePlatformBindings.retiredAt), isNull(k.knowledgePlatformBindingVersions.revokedAt)))
    .orderBy(desc(k.knowledgeModelProfileVersions.createdAt), desc(k.knowledgeModelProfileVersions.id))
  return { planningProfileVersionId: rows.find(row => row.purpose === 'planning')?.id ?? null, rerankingProfileVersionId: rows.find(row => row.purpose === 'reranking')?.id ?? null }
}
