import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeLlmCallPayloads } from '../../src/db/upgrade-llm-call-payloads'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try { await upgradeLlmCallPayloads(client, { compactLegacy: process.argv.includes('--compact-legacy') }); console.log('LLM call payloads split.') }
finally { await client.end({ timeout: 1 }) }
