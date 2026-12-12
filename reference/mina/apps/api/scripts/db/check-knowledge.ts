import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { inspectKnowledgeDatabase } from '../../src/db/knowledge-capabilities'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  const result = await inspectKnowledgeDatabase(client)
  console.log(JSON.stringify(result, null, 2))
  if (!result.ready) process.exitCode = 1
} finally { await client.end() }
