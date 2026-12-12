import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { finalizeMethodOrchestration, prepareMethodOrchestration } from '../../src/db/upgrade-method-orchestration'

// docs/design/script-method-orchestration: `--prepare` before the new image starts (safe for both images),
// `--finalize` once it serves (drops legacy module columns, removes unused built-in modules).
// `--finalize` alone only reports; add `--apply` to write.
const phase = process.argv.includes('--finalize') ? 'finalize' : process.argv.includes('--prepare') ? 'prepare' : undefined
if (!phase) throw new Error('Choose --prepare or --finalize.')
const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false, onnotice: () => {} })
try {
  if (phase === 'prepare') {
    await prepareMethodOrchestration(client)
    console.log('Method orchestration prepared: new columns present, legacy module columns optional.')
  } else {
    const apply = process.argv.includes('--apply')
    const report = await finalizeMethodOrchestration(client, { dryRun: !apply })
    console.log(`${apply ? 'Finalized' : 'Dry run'}: legacy columns ${report.droppedColumns.join(', ') || 'none'}; unused built-in modules ${report.unusedBuiltinModules}.`)
  }
} finally { await client.end({ timeout: 1 }) }
