import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Sql } from 'postgres'
import { inspectKnowledgeDatabase } from './knowledge-capabilities'

/** Drizzle owns the schema; this installs current triggers and singleton defaults. */
export async function syncKnowledgeDatabase(client: Sql) {
  const capabilities = await inspectKnowledgeDatabase(client)
  if (!capabilities.ready) throw new Error(`Knowledge database prerequisites missing: ${capabilities.missing.join(', ')}`)
  const definitions = await readFile(Bun.isStandaloneExecutable
    ? join(import.meta.dir, 'mina-assets/db/knowledge-invariants.sql')
    : new URL('./knowledge-invariants.sql', import.meta.url), 'utf8')
  await client.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(current_schema()), hashtext('mina:knowledge:schema-sync'))`
    await tx`SET LOCAL client_min_messages = warning`
    await tx.unsafe(definitions)
  })
  return capabilities
}
