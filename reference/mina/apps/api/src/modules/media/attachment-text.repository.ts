import { createHash } from 'node:crypto'
import { AttachmentTextRefSchema, ExtractedDocumentSchema, type AttachmentTextRef, type ExtractedDocument } from '@mina/contracts/modules/media/document-text'
import { HttpError } from '../../lib/http/http-error'

export interface SaveAttachmentText {
  accountId: string
  mediaObjectId: string
  sourceHash?: string
  parserKey: string
  document: ExtractedDocument
}

export interface AttachmentTextRepository {
  save(input: SaveAttachmentText): Promise<AttachmentTextRef>
  find(input: { accountId: string; mediaObjectId: string; sourceHash: string; parserKey: string }): Promise<AttachmentTextRef | undefined>
  read(accountId: string, mediaObjectId: string, reference: AttachmentTextRef, sourceHash?: string): Promise<ExtractedDocument>
}

export const attachmentTextHash = (text: string | Uint8Array): string => createHash('sha256').update(text).digest('hex')

export function attachmentTextRecord(input: SaveAttachmentText) {
  const document = ExtractedDocumentSchema.parse(input.document)
  const contentHash = attachmentTextHash(document.text)
  const identity = attachmentTextHash(JSON.stringify([input.accountId, input.mediaObjectId,
    input.sourceHash ?? null, input.parserKey, contentHash, document.pages ?? null]))
  const reference = AttachmentTextRefSchema.parse({ id: `attachment_text_${identity}`, contentHash,
    characters: document.text.length, ...(document.pages ? { pages: document.pages } : {}) })
  return { reference, document }
}

export function verifyAttachmentText(reference: AttachmentTextRef, document: ExtractedDocument): ExtractedDocument {
  if (document.text.length !== reference.characters || attachmentTextHash(document.text) !== reference.contentHash
    || document.pages !== reference.pages) throw new HttpError(409, 'ATTACHMENT_TEXT_CORRUPT', { fallbackMessage: 'The saved attachment text failed its integrity check.' })
  return document
}

export const attachmentTextNotFound = () => new HttpError(404, 'ATTACHMENT_TEXT_NOT_FOUND', { fallbackMessage: 'The saved attachment text is unavailable.' })
