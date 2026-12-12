import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeNodeInputDigest } from '../../src/db/upgrade-node-input-digest'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeNodeInputDigest(client)
  console.log('Node input digest column is ready.')
} finally { await client.end({ timeout: 1 }) }
