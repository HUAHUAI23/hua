import { readFileSync, writeFileSync } from 'node:fs'
import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeShotBindings } from '../../src/db/upgrade-shot-bindings'

// --dry-run: report only. --choices=<file>: {workflowId: {"documentId:shotId": nodeId}} for shots with
// several legacy videos. --report=<file>: write the full report as JSON.
const arg = (name: string) => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3)
const dryRun = process.argv.includes('--dry-run')
const choicesFile = arg('choices')
const reportFile = arg('report')
const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  const reports = await upgradeShotBindings(client, { dryRun, ...(choicesFile ? { choices: JSON.parse(readFileSync(choicesFile, 'utf8')) } : {}) })
  if (reportFile) writeFileSync(reportFile, `${JSON.stringify(reports, null, 2)}\n`)
  const total = (pick: (report: (typeof reports)[number]) => number) => reports.reduce((sum, report) => sum + pick(report), 0)
  console.log(`${dryRun ? '[dry run] ' : ''}canvases ${reports.length}, origins ${total(r => r.origins)}, bindings ${total(r => r.bindings.length)}, unresolved shots ${total(r => r.conflicts.length)}`)
  for (const report of reports) for (const conflict of report.conflicts) {
    console.log(`  unresolved ${report.workflowId} ${conflict.key}: ${conflict.candidates.map(c => `${c.id}${c.hasMedia ? ' [media]' : ''}${c.hasTask ? ' [task]' : ''}`).join(', ')}`)
  }
} finally { await client.end({ timeout: 1 }) }
