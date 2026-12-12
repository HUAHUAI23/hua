import type { Sql, TransactionSql } from 'postgres'
import { AttachmentTextRefSchema, ExtractedDocumentSchema, type ExtractedDocument } from '@mina/contracts/modules/media/document-text'
import { attachmentTextRecord, verifyAttachmentText } from '../modules/media/attachment-text.repository'

/** Additive schema only. No existing body is removed by installing the table. */
export async function upgradeAttachmentTexts(client: Sql) {
  await client.begin(async tx => {
    await tx`CREATE TABLE IF NOT EXISTS attachment_texts (
      id text PRIMARY KEY,
      account_id text NOT NULL REFERENCES accounts(id),
      media_object_id text NOT NULL REFERENCES media_objects(id),
      source_hash text,
      parser_key text NOT NULL,
      content_hash text NOT NULL,
      characters integer NOT NULL,
      pages integer,
      text text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT attachment_texts_size_check CHECK (characters BETWEEN 1 AND 120000 AND length(text) > 0),
      CONSTRAINT attachment_texts_pages_check CHECK (pages IS NULL OR pages > 0),
      CONSTRAINT attachment_texts_hash_check CHECK (content_hash ~ '^[a-f0-9]{64}$' AND (source_hash IS NULL OR source_hash ~ '^[a-f0-9]{64}$'))
    )`
    await tx`CREATE INDEX IF NOT EXISTS attachment_texts_source_idx ON attachment_texts (account_id, media_object_id, source_hash, parser_key)`
  })
}

interface ChatPartRow { id: string; content: Record<string, unknown>; account_id: string; thread_account_id: string }
export interface AttachmentMigrationProgress { changed: number; batches: number; afterId: string }

/** Run with writers stopped. Each page commits body+reference atomically. A
 * failed page rolls back; completed pages can safely be scanned again. Restore
 * also handles new reference-only messages and deliberately keeps body rows. */
export async function migrateChatAttachmentTexts(client: Sql, direction: 'separate' | 'restore', options: {
  batchSize?: number
  afterId?: string
  onProgress?: (progress: AttachmentMigrationProgress) => void
} = {}): Promise<AttachmentMigrationProgress> {
  const batchSize = options.batchSize ?? 25
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) throw new Error('Attachment migration batch size must be 1..100')
  let afterId = options.afterId ?? '', changed = 0, batches = 0
  const key = direction === 'separate' ? 'extracted' : 'extractedRef'
  while (true) {
    const result = await client.begin(async tx => {
      await tx`SET LOCAL lock_timeout = '5s'`
      await tx`SET LOCAL statement_timeout = '30s'`
      const rows = await tx<ChatPartRow[]>`
        SELECT p.id, p.content, m.account_id, t.account_id AS thread_account_id
        FROM chat_message_parts p JOIN chat_messages m ON m.id = p.message_id
        JOIN chat_threads t ON t.id = m.thread_id
        WHERE p.id > ${afterId} AND p.type = 'file' AND p.content ? ${key}
        ORDER BY p.id LIMIT ${batchSize} FOR UPDATE OF p`
      for (const row of rows) {
        try { await migratePart(tx, row, direction) }
        catch (cause) { throw new Error(`Attachment migration failed at chat part ${row.id}; this page was rolled back.`, { cause }) }
      }
      return { count: rows.length, cursor: rows.at(-1)?.id }
    })
    if (!result.count) break
    changed += result.count
    batches++
    afterId = result.cursor!
    options.onProgress?.({ changed, batches, afterId })
  }
  return { changed, batches, afterId }
}

async function migratePart(tx: TransactionSql, row: ChatPartRow, direction: 'separate' | 'restore') {
  const mediaObjectId = row.content.mediaObjectId
  if (typeof mediaObjectId !== 'string' || row.account_id !== row.thread_account_id || row.content.type !== 'file') throw new Error('Invalid attachment owner or shape')
  const [media] = await tx`SELECT id FROM media_objects WHERE id = ${mediaObjectId} AND account_id = ${row.account_id}`
  if (!media) throw new Error('Attachment source ownership mismatch')
  let document: ExtractedDocument
  let reference = row.content.extractedRef === undefined ? undefined : AttachmentTextRefSchema.parse(row.content.extractedRef)
  if (direction === 'separate') {
    // Reject unexpected legacy properties instead of silently discarding them.
    document = ExtractedDocumentSchema.strict().parse(row.content.extracted)
    if (reference) verifyAttachmentText(reference, document)
    else {
      reference = attachmentTextRecord({ accountId: row.account_id, mediaObjectId, parserKey: 'legacy-chat-inline-v1', document }).reference
      await tx`INSERT INTO attachment_texts (id, account_id, media_object_id, parser_key, content_hash, characters, pages, text)
        VALUES (${reference.id}, ${row.account_id}, ${mediaObjectId}, 'legacy-chat-inline-v1', ${reference.contentHash}, ${reference.characters}, ${reference.pages ?? null}, ${document.text})
        ON CONFLICT (id) DO NOTHING`
    }
  } else if (!reference) throw new Error('Missing attachment reference')
  const [body] = await tx<{ text: string; pages: number | null }[]>`
    SELECT text, pages FROM attachment_texts WHERE id = ${reference!.id} AND account_id = ${row.account_id} AND media_object_id = ${mediaObjectId}`
  if (!body) throw new Error('Missing immutable body')
  document = verifyAttachmentText(reference!, { text: body.text, ...(body.pages === null ? {} : { pages: body.pages }) })
  if (row.content.extracted !== undefined) {
    const inline = ExtractedDocumentSchema.strict().parse(row.content.extracted)
    verifyAttachmentText(reference!, inline)
  }
  const content = { ...row.content }
  if (direction === 'separate') { delete content.extracted; content.extractedRef = reference }
  else { delete content.extractedRef; content.extracted = document }
  // Force a text parameter before the JSON cast: vanilla Postgres.js would
  // serialize an inferred JSONB string again, while Drizzle changes that serializer.
  await tx`UPDATE chat_message_parts SET content = ${JSON.stringify(content)}::text::jsonb WHERE id = ${row.id}`
}
