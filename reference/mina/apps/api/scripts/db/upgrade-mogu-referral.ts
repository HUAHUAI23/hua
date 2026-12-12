import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeMoguReferral } from '../../src/db/upgrade-mogu-referral'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeMoguReferral(client)
  console.log('Mogu invitation codes are ready.')
} finally { await client.end({ timeout: 1 }) }
