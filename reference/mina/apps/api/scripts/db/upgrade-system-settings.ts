import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeSystemSettings } from '../../src/db/upgrade-system-settings'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  const modelIds = [...new Set([apiEnv.aiModel, apiEnv.scriptAiMainModel, apiEnv.scriptAiFastModel, apiEnv.scriptAiJudgeModel].filter((value): value is string => Boolean(value)))]
  await upgradeSystemSettings(client, modelIds.map(modelId => ({ provider: 'llm', capability: 'llm', modelId, label: modelId, origin: 'builtin' })))
  console.log('System configuration schema upgraded. Existing data preserved.')
} finally { await client.end({ timeout: 1 }) }
