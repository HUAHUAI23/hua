import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeReferenceRemake } from '../../src/db/upgrade-reference-remake'

const url = normalizePostgresUrl(apiEnv.databaseUrl)
const target = new URL(url)
console.log(`Upgrading ${target.hostname}:${target.port}${target.pathname}`)
const client = postgres(url, { max: 1, prepare: false, onnotice: () => {} })
try {
  await upgradeReferenceRemake(client)
  const column = (table: string, name: string) => client`SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ${table} AND column_name = ${name}) AS present`
  const state = {
    language_model_audio: (await column('language_models', 'audio'))[0]?.present,
    preference_audio_model: (await column('language_model_preferences', 'audio_model'))[0]?.present,
    capability_audio_input: (await column('ai_model_capabilities', 'audio_input'))[0]?.present,
    capability_audio_transport: (await column('ai_model_capabilities', 'audio_transport'))[0]?.present,
  }
  console.log(`Reference remake structure is ready: ${JSON.stringify(state)}`)
} finally { await client.end({ timeout: 1 }) }
