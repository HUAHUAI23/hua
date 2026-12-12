import postgres from 'postgres'
import { normalizePostgresUrl } from '../../db/database-url'
import { minaTableNames } from '../../db/schema-tables'
import { hashSessionToken } from '../../modules/accounts/session-token'
import { createSchemaTables } from './create-schema-tables'

/** Only called with an explicit test URL; owns and drops a uniquely named schema. */
export async function createBinarySmokeDatabase(databaseUrl: string) {
  const schema = `mina_binary_${crypto.randomUUID().replaceAll('-', '')}`
  const url = new URL(normalizePostgresUrl(databaseUrl))
  const admin = postgres(url.toString(), { max: 1, prepare: false, onnotice: () => {} })
  url.searchParams.set('search_path', `${schema},public`)
  const client = postgres(url.toString(), { max: 1, prepare: false, onnotice: () => {} })
  async function close() {
    await client.end({ timeout: 2 })
    try { await admin.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`) }
    finally { await admin.end({ timeout: 2 }) }
  }
  try {
    await admin`CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public`
    await admin.unsafe(`CREATE SCHEMA "${schema}"`)
    await createSchemaTables(client, minaTableNames)
    const token = crypto.randomUUID()
    await client`INSERT INTO users(id, email) VALUES ('binary-user', 'binary-smoke@example.test')`
    await client`INSERT INTO accounts(id, owner_user_id, name, storage_root_prefix)
      VALUES ('binary-account', 'binary-user', 'Binary smoke', 'binary-smoke')`
    await client`INSERT INTO sessions(id, user_id, token_hash, expires_at)
      VALUES ('binary-session', 'binary-user', ${hashSessionToken(token)}, now() + interval '10 minutes')`
    await client`INSERT INTO workflows(id, account_id, name, version)
      VALUES ('binary-workflow', 'binary-account', 'Binary smoke', 1)`
    return { databaseUrl: url.toString(), token, close }
  } catch (error) { await close(); throw error }
}
