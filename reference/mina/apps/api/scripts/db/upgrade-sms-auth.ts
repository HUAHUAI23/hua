import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeSmsAuth } from '../../src/db/upgrade-sms-auth'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeSmsAuth(client)
  console.log('SMS authentication schema upgraded. Existing users and sessions were preserved.')
} finally {
  await client.end({ timeout: 1 })
}
