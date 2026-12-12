import type { KnowledgeSourceMetadataSchema } from '@mina/contracts/modules/knowledge'
import type { MinaDbClient, MinaDbTransaction } from '../../../db/client'
import { knowledgeDocumentVersions as dv, knowledgeSourceSpans as spans } from '../../../db/knowledge-schema'
import { textHash } from '../domain/content-fingerprint'
import type { KnowledgeSourceSegment } from '../domain/segment-source'
import { newId } from './knowledge-db.helpers'

type Db = MinaDbClient | MinaDbTransaction
export async function insertKnowledgeDocumentVersion(db: Db, id: string, version: number, input: { title: string; text: string; sourceMetadata: ReturnType<typeof KnowledgeSourceMetadataSchema.parse> }, stored: { objectKey: string; originalHash: string }, parsed?: { parserVersion: string; segments: KnowledgeSourceSegment[] }) {
  const versionId = newId('kdv')
  await db.insert(dv).values({ id: versionId, documentId: id, version, title: input.title, ...stored, extractedText: input.text, textHash: textHash(input.text), parserVersion: parsed?.parserVersion ?? 'manual-text-v1', sourceMetadata: input.sourceMetadata })
  if (parsed) {
    if (parsed.segments.length) await db.insert(spans).values(parsed.segments.map(segment => ({ ...segment, id: newId('ks'), documentVersionId: versionId })))
    return versionId
  }
  // Paragraph offsets are Unicode code points, including original separators.
  const points = Array.from(input.text)
  let start = 0, ordinal = 0
  const pending: (typeof spans.$inferInsert)[] = []
  for (let end = 0; end <= points.length; end++) {
    if (end !== points.length && !(points[end] === '\n' && points[end + 1] === '\n')) continue
    if (end > start && points.slice(start, end).join('').trim()) {
      const quote = points.slice(start, end).join('')
      pending.push({ id: newId('ks'), documentVersionId: versionId, ordinal: ordinal++, headingPath: [], charStart: start, charEnd: end, pageStart: null, pageEnd: null, quote, quoteHash: textHash(quote) })
    }
    start = end + 1
  }
  if (pending.length) await db.insert(spans).values(pending)
  return versionId
}
