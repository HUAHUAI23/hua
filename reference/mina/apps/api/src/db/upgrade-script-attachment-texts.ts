import type { Sql, TransactionSql } from 'postgres'
import { ScriptAttachmentSchema } from '@mina/contracts/modules/screenwriting'
import { attachmentTextRecord, verifyAttachmentText } from '../modules/media/attachment-text.repository'

const targets = {
  messages: { table: 'script_session_messages', field: 'body', parent: 'script_sessions', parentId: 'session_id', filter: "AND r.body->>'type' = 'text'" },
  rounds: { table: 'script_generation_rounds', field: 'record', parent: 'script_stage_runs', parentId: 'stage_run_id', filter: '' },
} as const
type Target = keyof typeof targets
interface Row { id: string; account_id: string; parent_account: string | null; script_account: string | null; attachments: unknown }
export interface ScriptAttachmentMigrationProgress { table: Target; changed: number; batches: number; afterId: string }

/** Stopped writers, one migration process. Project only the attachment array;
 * large target drafts and validation snapshots never cross the migration client. */
export async function migrateScriptAttachmentTexts(client: Sql, direction: 'separate' | 'restore', options: {
  batchSize?: number
  onProgress?: (progress: ScriptAttachmentMigrationProgress) => void
} = {}) {
  const batchSize = options.batchSize ?? 10
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) throw new Error('Attachment migration batch size must be 1..100')
  const key = direction === 'separate' ? 'text' : 'textRef'
  const results: ScriptAttachmentMigrationProgress[] = []
  for (const table of ['messages', 'rounds'] as const) {
    const target = targets[table]
    let afterId = '', changed = 0, batches = 0
    while (true) {
      const page = await client.begin(async tx => {
        await tx`SET LOCAL lock_timeout = '5s'`
        await tx`SET LOCAL statement_timeout = '30s'`
        // Identifiers/fragments are exclusively from the closed constants above.
        // All cursor, JSON key and size values remain query parameters.
        const rows = await tx.unsafe<Row[]>(`SELECT r.id, r.account_id, p.account_id AS parent_account,
          s.account_id AS script_account, r.${target.field}->'attachments' AS attachments
          FROM ${target.table} r LEFT JOIN ${target.parent} p ON p.id = r.${target.parentId}
          LEFT JOIN scripts s ON s.id = p.script_id
          WHERE r.id > $1 ${target.filter} AND r.${target.field} ? 'attachments'
            AND (jsonb_typeof(r.${target.field}->'attachments') <> 'array' OR EXISTS (
              SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r.${target.field}->'attachments') = 'array'
                THEN r.${target.field}->'attachments' ELSE '[]'::jsonb END) item
              WHERE item->>'kind' = 'text' AND item ? $2))
          ORDER BY r.id LIMIT $3 FOR UPDATE OF r`, [afterId, key, batchSize])
        for (const row of rows) {
          try {
            if (row.account_id !== row.parent_account || row.account_id !== row.script_account || !Array.isArray(row.attachments) || row.attachments.length > 6) throw new Error('Invalid script attachment owner or shape')
            const attachments: Record<string, unknown>[] = []
            for (const item of row.attachments) attachments.push(await migrateAttachment(tx, row.account_id, item, direction))
            await tx.unsafe(`UPDATE ${target.table} SET ${target.field} = jsonb_set(${target.field}, '{attachments}', $1::text::jsonb)
              WHERE id = $2 AND account_id = $3`, [JSON.stringify(attachments), row.id, row.account_id])
          } catch (cause) { throw new Error(`Attachment migration failed at script ${table} row ${row.id}; this page was rolled back.`, { cause }) }
        }
        return { count: rows.length, cursor: rows.at(-1)?.id }
      })
      if (!page.count) break
      changed += page.count; batches++; afterId = page.cursor!
      options.onProgress?.({ table, changed, batches, afterId })
    }
    results.push({ table, changed, batches, afterId })
  }
  return results
}

async function migrateAttachment(tx: TransactionSql, accountId: string, value: unknown, direction: 'separate' | 'restore'): Promise<Record<string, unknown>> {
  const item = ScriptAttachmentSchema.parse(value)
  const result = { ...(value as Record<string, unknown>) }
  if (item.kind !== 'text' || (direction === 'separate' ? item.text === undefined : !item.textRef)) return result
  const [media] = await tx`SELECT id FROM media_objects WHERE id = ${item.mediaObjectId} AND account_id = ${accountId}`
  if (!media) throw new Error('Attachment source ownership mismatch')
  const inline = item.text === undefined ? undefined : { text: item.text, ...(item.pages === undefined ? {} : { pages: item.pages }) }
  let reference = item.textRef
  if (!reference) {
    if (!inline) throw new Error('Missing inline text')
    const saved = attachmentTextRecord({ accountId, mediaObjectId: item.mediaObjectId, sourceHash: item.contentHash,
      parserKey: 'legacy-script-inline-v1', document: inline })
    reference = saved.reference
    await tx`INSERT INTO attachment_texts (id, account_id, media_object_id, source_hash, parser_key, content_hash, characters, pages, text)
      VALUES (${reference.id}, ${accountId}, ${item.mediaObjectId}, ${item.contentHash}, 'legacy-script-inline-v1', ${reference.contentHash}, ${reference.characters}, ${reference.pages ?? null}, ${saved.document.text})
      ON CONFLICT (id) DO NOTHING`
  }
  const [body] = await tx<{ text: string; pages: number | null }[]>`SELECT text, pages FROM attachment_texts
    WHERE id = ${reference.id} AND account_id = ${accountId} AND media_object_id = ${item.mediaObjectId} AND source_hash = ${item.contentHash}`
  if (!body) throw new Error('Missing immutable attachment or mismatched source hash')
  const document = verifyAttachmentText(reference, { text: body.text, ...(body.pages === null ? {} : { pages: body.pages }) })
  if (item.pages !== reference.pages) throw new Error('Attachment page metadata mismatch')
  if (inline) verifyAttachmentText(reference, inline)
  if (direction === 'separate') { delete result.text; result.textRef = reference }
  else { delete result.textRef; result.text = document.text }
  return result
}
