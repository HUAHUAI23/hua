import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeAgentProtocol } from '../../src/db/upgrade-agent-protocol'

const url = normalizePostgresUrl(apiEnv.databaseUrl)
const target = new URL(url)
console.log(`Upgrading ${target.hostname}:${target.port}${target.pathname}`)
const client = postgres(url, { max: 1, prepare: false, onnotice: () => {} })
try {
  await upgradeAgentProtocol(client)
  const column = (table: string, name: string) => client`SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ${table} AND column_name = ${name}) AS present`
  const state = {
    capability_tool_calling_at: (await column('ai_model_capabilities', 'tool_calling_at'))[0]?.present,
    capability_video_input_at: (await column('ai_model_capabilities', 'video_input_at'))[0]?.present,
    capability_audio_input_at: (await column('ai_model_capabilities', 'audio_input_at'))[0]?.present,
    protocol_stats: (await client`SELECT to_regclass('ai_route_protocol_stats') IS NOT NULL AS present`)[0]?.present,
  }
  console.log(`Agent protocol structure is ready: ${JSON.stringify(state)}`)
} finally { await client.end({ timeout: 1 }) }
