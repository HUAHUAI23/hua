// Literal imports let Bun include every supported command in the executable.
// Keep existing CLI validation and operational flags; do not run upgrades on boot.
const commands: Record<string, () => Promise<unknown>> = {
  'db:upgrade:sms-auth': () => import('../../apps/api/scripts/db/upgrade-sms-auth'),
  'db:upgrade:auth-control': () => import('../../apps/api/scripts/db/upgrade-auth-control'),
  'db:upgrade:mogu-referral': () => import('../../apps/api/scripts/db/upgrade-mogu-referral'),
  'db:upgrade:system-settings': () => import('../../apps/api/scripts/db/upgrade-system-settings'),
  'db:upgrade:studio-workbench': () => import('../../apps/api/scripts/db/upgrade-studio-workbench'),
  'db:upgrade:asset-production': () => import('../../apps/api/scripts/db/upgrade-asset-production'),
  'db:upgrade-script-draft-history': () => import('../../apps/api/scripts/db/upgrade-script-draft-history'),
  'db:upgrade:ai-reliability': () => import('../../apps/api/scripts/db/upgrade-ai-reliability'),
  'db:upgrade:script-step-ownership': () => import('../../apps/api/scripts/db/upgrade-script-step-ownership'),
  'db:upgrade:script-split-plans': () => import('../../apps/api/scripts/db/upgrade-script-split-plans'),
  'db:upgrade:task-execution': () => import('../../apps/api/scripts/db/upgrade-task-execution'),
  'db:upgrade:task-provider-receipts': () => import('../../apps/api/scripts/db/upgrade-task-provider-receipts'),
  'db:upgrade:attachment-texts': () => import('../../apps/api/scripts/db/upgrade-attachment-texts'),
  'db:archive:legacy-script-execution': () => import('../../apps/api/scripts/db/archive-legacy-script-execution'),
  'db:check:knowledge': () => import('../../apps/api/scripts/db/check-knowledge'),
  'db:sync:knowledge': () => import('../../apps/api/scripts/db/sync-knowledge'),
  'db:seed:knowledge': () => import('../../apps/api/scripts/db/seed-knowledge'),
  'db:seed:prompt-pack': () => import('../../apps/api/src/db/seed-prompt-pack'),
}

export async function migrate(): Promise<void> {
  const command = process.argv[3]
  if (!command || command === '--help') {
    console.log(`Usage: mina-server migrate <command> [flags]\n${Object.keys(commands).sort().join('\n')}\n\nUse the release schema migration process for initial schema creation; development db:push/reset/drop are not included.`)
    return
  }
  const run = Object.hasOwn(commands, command) ? commands[command] : undefined
  if (!run) throw new Error(`Unsupported migration command: ${command}`)
  await import('../../apps/api/src/config/load-env')
  if (!process.env.MINA_DATABASE_URL && !(command === 'db:seed:knowledge' && process.argv.includes('--dry-run'))) {
    throw new Error('Set MINA_DATABASE_URL explicitly before running a migration.')
  }
  process.argv.splice(2, 2)
  await run()
}
