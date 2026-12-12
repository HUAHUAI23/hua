import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeFreeChat } from '../../src/db/upgrade-free-chat'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeFreeChat(client)
  console.log('Free chat structure is ready.')
} finally { await client.end({ timeout: 1 }) }
