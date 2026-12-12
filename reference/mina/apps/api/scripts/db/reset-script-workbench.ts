import '../../src/config/load-env'
import postgres from 'postgres'
import { getTableName, isTable } from 'drizzle-orm'
import { getDatabaseUrl, quoteIdentifier } from '../../src/db/admin'
import { normalizePostgresUrl } from '../../src/db/database-url'
import * as workbench from '../../src/db/script-workbench-schema'

if (process.env.NODE_ENV === 'production') throw new Error('Workbench reset is development-only')
const client = postgres(normalizePostgresUrl(getDatabaseUrl()), { max: 1, prepare: false, onnotice: () => {} })
try {
  const rows = await client<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`
  // script_batches belongs to the studio, not this workbench. Include retired
  // workbench tables so reset removes the former validators and fixed plans.
  const current = new Set(Object.values(workbench).filter(isTable).map(getTableName))
  const retired = new Set(['script_continuity', 'script_step_artifacts', 'script_validation_rule_revisions', 'script_validation_rules',
    'script_validation_resolutions', 'script_validation_configs', 'script_validation_runs', 'script_check_feedback',
    'script_review_jobs', 'script_review_feedback'])
  const names = rows.map(row => row.tablename).filter(name => current.has(name) || retired.has(name))
  const external = await client<{ owner: string; target: string }[]>`
    SELECT owner.relname AS owner, target.relname AS target
    FROM pg_constraint c JOIN pg_class owner ON owner.oid = c.conrelid
    JOIN pg_class target ON target.oid = c.confrelid JOIN pg_namespace ns ON ns.oid = target.relnamespace
    WHERE c.contype = 'f' AND ns.nspname = 'public' AND target.relname = ANY(${names}) AND NOT owner.relname = ANY(${names})`
  if (external.length) throw new Error(`Refusing to affect other modules: ${external.map(item => `${item.owner} -> ${item.target}`).join(', ')}`)
  if (!process.argv.includes('--execute')) {
    console.log(`Development reset preview: ${names.join(', ')}`)
  } else {
    // One transaction; RESTRICT rejects unforeseen views/dependencies outside
    // this explicit table group. No CASCADE into other modules.
    await client.begin(async tx => {
      if (names.length) await tx.unsafe(`DROP TABLE ${names.map(name => `public.${quoteIdentifier(name)}`).join(', ')} RESTRICT`)
    })
    console.log(`Reset ${names.length} script-workbench tables; studio and other business tables retained.`)
  }
} finally { await client.end({ timeout: 1 }) }
