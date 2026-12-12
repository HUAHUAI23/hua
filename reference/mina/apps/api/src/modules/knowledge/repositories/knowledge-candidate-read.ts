import { eq, sql } from 'drizzle-orm'
import { KnowledgeImportCandidateSchema } from '@mina/contracts/modules/knowledge'
import { knowledgeImportCandidates as candidates, knowledgeEntityVersions as entityVersions, knowledgeRelationVersions as relationVersions, knowledgeCandidateRestructures as restructures } from '../../../db/knowledge-schema'
import type { CheckedKnowledgeCandidate } from '../domain/extraction-candidates'
import type { KnowledgeDb } from './knowledge-db.helpers'

export const candidateIdentities = {
  materializedEntityId: sql<string | null>`(select ${entityVersions.entityId} from ${entityVersions} where ${entityVersions.id} = ${candidates.materializedEntityVersionId})`,
  materializedRelationId: sql<string | null>`(select ${relationVersions.relationId} from ${relationVersions} where ${relationVersions.id} = ${candidates.materializedRelationVersionId})`,
  derivedFromIds: sql<string[]>`coalesce((select ${restructures.sourceCandidateIds} from ${restructures} where ${restructures.id} = ${candidates.createdByRestructureId}), ARRAY[]::text[])`,
  replacedByIds: sql<string[]>`coalesce((select ${restructures.outputCandidateIds} from ${restructures} where ${restructures.id} = ${candidates.supersededByRestructureId}), ARRAY[]::text[])`,
}
export const knowledgeCandidateDto = (row: typeof candidates.$inferSelect, identities: { materializedEntityId: string | null; materializedRelationId: string | null } = { materializedEntityId: null, materializedRelationId: null }) => KnowledgeImportCandidateSchema.parse({ ...row, ...(row.payloadJson as CheckedKnowledgeCandidate), ...identities })
export async function readKnowledgeCandidate(db: KnowledgeDb, id: string) {
  const [result] = await db.select({ row: candidates, ...candidateIdentities }).from(candidates).where(eq(candidates.id, id))
  return result ? knowledgeCandidateDto(result.row, result) : undefined
}
