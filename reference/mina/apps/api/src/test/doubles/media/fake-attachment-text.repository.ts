import { attachmentTextNotFound, attachmentTextRecord, verifyAttachmentText, type AttachmentTextRepository, type SaveAttachmentText } from '../../../modules/media/attachment-text.repository'
import type { AttachmentTextRef } from '@mina/contracts/modules/media/document-text'
import type { MediaObjectRepository } from '../../../modules/media/media-object.repository'

export class FakeAttachmentTextRepository implements AttachmentTextRepository {
  readonly rows = new Map<string, SaveAttachmentText>()
  constructor(private readonly media: Pick<MediaObjectRepository, 'findById'>) {}
  async save(input: SaveAttachmentText) {
    if (!await this.media.findById(input.accountId, input.mediaObjectId)) throw attachmentTextNotFound()
    const { reference, document } = attachmentTextRecord(input)
    if (!this.rows.has(reference.id)) this.rows.set(reference.id, structuredClone({ ...input, document }))
    else await this.read(input.accountId, input.mediaObjectId, reference)
    return reference
  }
  async find(input: { accountId: string; mediaObjectId: string; sourceHash: string; parserKey: string }) {
    const row = [...this.rows.values()].reverse().find(row => row.accountId === input.accountId && row.mediaObjectId === input.mediaObjectId && row.sourceHash === input.sourceHash && row.parserKey === input.parserKey)
    return row ? attachmentTextRecord(row).reference : undefined
  }
  async read(accountId: string, mediaObjectId: string, reference: AttachmentTextRef, sourceHash?: string) {
    const row = this.rows.get(reference.id)
    if (!row || row.accountId !== accountId || row.mediaObjectId !== mediaObjectId || (sourceHash !== undefined && row.sourceHash !== sourceHash)) throw attachmentTextNotFound()
    return verifyAttachmentText(reference, structuredClone(row.document))
  }
}
