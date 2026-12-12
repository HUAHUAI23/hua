import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeReferenceVideo } from '../../src/db/upgrade-reference-video'

const url = normalizePostgresUrl(apiEnv.databaseUrl)
const target = new URL(url)
console.log(`Upgrading ${target.hostname}:${target.port}${target.pathname}`)
const client = postgres(url, { max: 1, prepare: false, onnotice: () => {} })
try {
  await upgradeReferenceVideo(client)
  const [state] = await client`SELECT to_regclass('episode_references') IS NOT NULL AS table,
    (SELECT count(*)::int FROM pg_constraint WHERE conrelid = to_regclass('episode_references') AND contype = 'f') AS foreign_keys,
    EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'language_models' AND column_name = 'video') AS language_model_video,
    EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'language_model_preferences' AND column_name = 'video_model') AS preference_video_model,
    EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'ai_model_capabilities' AND column_name = 'video_input') AS capability_video_input`
  console.log(`Reference video structure is ready: ${JSON.stringify(state)}`)
} finally { await client.end({ timeout: 1 }) }
