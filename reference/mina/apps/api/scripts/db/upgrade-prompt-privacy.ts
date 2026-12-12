import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradePromptPrivacy } from '../../src/db/upgrade-prompt-privacy'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradePromptPrivacy(client)
  console.log('Prompt package identity and historical trace privacy upgraded.')
} finally {
  await client.end({ timeout: 1 })
}
