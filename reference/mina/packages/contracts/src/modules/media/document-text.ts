import { z } from 'zod'

export const DOCUMENT_MAX_BYTES = 8 * 1024 * 1024
export const DOCUMENT_MAX_TEXT = 120_000
export const DOCUMENT_TOTAL_TEXT = 200_000
export const DOCUMENT_ACCEPT = '.pdf,.doc,.docx,.txt,.md,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown'

export const isTextDocument = (name: string, mimeType = ''): boolean =>
  /\.(pdf|docx?|txt|md)$/i.test(name) || mimeType.startsWith('text/') || [
    'application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/json',
  ].includes(mimeType)

export const ExtractedDocumentSchema = z.object({
  text: z.string().min(1).max(DOCUMENT_MAX_TEXT),
  pages: z.number().int().positive().optional(),
})
export type ExtractedDocument = z.infer<typeof ExtractedDocumentSchema>

/** Immutable extraction identity; characters are UTF-16 units, like JS length. */
export const AttachmentTextRefSchema = z.object({
  id: z.string().min(1),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  characters: z.number().int().positive().max(DOCUMENT_MAX_TEXT),
  pages: z.number().int().positive().optional(),
})
export type AttachmentTextRef = z.infer<typeof AttachmentTextRefSchema>

/** Bump this version if extraction rules change; existing references stay immutable. */
export const documentTextParserKey = (name: string, mimeType: string): string => {
  const extension = name.toLowerCase().split('.').pop()
  const format = extension === 'pdf' || mimeType === 'application/pdf' ? 'pdf'
    : extension === 'doc' || extension === 'docx' || mimeType === 'application/msword'
      || mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ? 'word' : 'text'
  return `document-text-v1:${format}`
}
