import postgres from 'postgres'

import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeWorkspacePromotionImages } from '../../src/db/upgrade-workspace-promotion-images'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  const execute = Bun.argv.includes('--execute')
  const result = await upgradeWorkspacePromotionImages(client, execute)
  if (!result.changed) console.log('Workspace promotion images already use light/dark variants.')
  else if (result.applied) console.log('Workspace promotion images migrated to light/dark variants.')
  else console.log('Dry run: found a legacy workspace promotion image. Re-run with --execute to migrate it.')
} finally { await client.end({ timeout: 1 }) }
