import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeScriptReferenceIndexes } from '../../src/db/upgrade-script-reference-indexes'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeScriptReferenceIndexes(client, message => console.log(message))
  console.log('Script reference indexes are ready.')
} finally { await client.end({ timeout: 1 }) }
