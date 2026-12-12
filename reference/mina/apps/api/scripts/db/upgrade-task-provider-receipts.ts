import postgres from 'postgres'
import { upgradeTaskProviderReceipts } from '../../src/db/upgrade-task-provider-receipts'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeTaskProviderReceipts(client)
  console.log('Task provider receipts added. Existing tasks preserved.')
} finally { await client.end({ timeout: 1 }) }
