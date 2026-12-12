import { and,eq,isNull } from 'drizzle-orm'
import type { MinaDbClient } from '../../db/client'
import { accounts, scripts } from '../../db/schema'

/** Acquire before locking any document or proposal rows. Serializing short
 * writes within a script closes the dependency set, including newly created
 * documents, without holding this lock during model calls. */
export async function lockScriptDocumentWrites(db: MinaDbClient, accountId: string, scriptId: string) {
  const [script] = await db.select({ id: scripts.id }).from(scripts).where(and(eq(scripts.accountId, accountId), eq(scripts.id, scriptId), isNull(scripts.deletedAt))).for('update')
  if (!script) throw new Error('SCRIPT_NOT_FOUND')
}

/**
 * The first lock of a short write that runs beside the author's own operations (events, messages,
 * usage of a reply written after delivery). Stage operations and history restores lock the account
 * before the script; taking the account's key-share lock first keeps every writer in that order, so
 * the foreign keys of a late insert cannot reach for the account while holding the script.
 */
export async function lockAccountForScriptWrite(db: MinaDbClient, accountId: string) {
  await db.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, accountId)).for('key share')
}
