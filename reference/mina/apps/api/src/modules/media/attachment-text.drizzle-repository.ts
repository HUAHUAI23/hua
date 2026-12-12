import { and, desc, eq } from 'drizzle-orm'
import type { AttachmentTextRef } from '@mina/contracts/modules/media/document-text'
import type { MinaDbClient } from '../../db/client'
import { attachmentTexts, mediaObjects } from '../../db/schema'
import { attachmentTextNotFound, attachmentTextRecord, verifyAttachmentText, type AttachmentTextRepository, type SaveAttachmentText } from './attachment-text.repository'

/** Immutable body rows are never selected by message history or run heartbeats. */
export class DrizzleAttachmentTextRepository implements AttachmentTextRepository {
  constructor(private readonly db: MinaDbClient) {}

  async save(input: SaveAttachmentText): Promise<AttachmentTextRef> {
    const { reference, document } = attachmentTextRecord(input)
    const [media] = await this.db.select({ id: mediaObjects.id }).from(mediaObjects)
      .where(and(eq(mediaObjects.id, input.mediaObjectId), eq(mediaObjects.accountId, input.accountId))).limit(1)
    if (!media) throw attachmentTextNotFound()
    const [inserted] = await this.db.insert(attachmentTexts).values({ id: reference.id, accountId: input.accountId, mediaObjectId: input.mediaObjectId,
      sourceHash: input.sourceHash ?? null, parserKey: input.parserKey, contentHash: reference.contentHash,
      characters: reference.characters, pages: document.pages ?? null, text: document.text }).onConflictDoNothing({ target: attachmentTexts.id }).returning({ id: attachmentTexts.id })
    if (!inserted) await this.read(input.accountId, input.mediaObjectId, reference)
    return reference
  }

  async find(input: { accountId: string; mediaObjectId: string; sourceHash: string; parserKey: string }): Promise<AttachmentTextRef | undefined> {
    const [row] = await this.db.select({ id: attachmentTexts.id, contentHash: attachmentTexts.contentHash,
      characters: attachmentTexts.characters, pages: attachmentTexts.pages }).from(attachmentTexts).where(and(
      eq(attachmentTexts.accountId, input.accountId), eq(attachmentTexts.mediaObjectId, input.mediaObjectId),
      eq(attachmentTexts.sourceHash, input.sourceHash), eq(attachmentTexts.parserKey, input.parserKey),
    )).orderBy(desc(attachmentTexts.createdAt), desc(attachmentTexts.id)).limit(1)
    return row ? { id: row.id, contentHash: row.contentHash, characters: row.characters, ...(row.pages === null ? {} : { pages: row.pages }) } : undefined
  }

  async read(accountId: string, mediaObjectId: string, reference: AttachmentTextRef, sourceHash?: string) {
    const [row] = await this.db.select({ text: attachmentTexts.text, pages: attachmentTexts.pages }).from(attachmentTexts).where(and(
      eq(attachmentTexts.id, reference.id), eq(attachmentTexts.accountId, accountId), eq(attachmentTexts.mediaObjectId, mediaObjectId),
      sourceHash === undefined ? undefined : eq(attachmentTexts.sourceHash, sourceHash),
    )).limit(1)
    if (!row) throw attachmentTextNotFound()
    return verifyAttachmentText(reference, { text: row.text, ...(row.pages === null ? {} : { pages: row.pages }) })
  }
}
