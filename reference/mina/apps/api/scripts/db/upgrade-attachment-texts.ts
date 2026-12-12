import postgres from 'postgres'
import { migrateChatAttachmentTexts, upgradeAttachmentTexts } from '../../src/db/upgrade-attachment-texts'
import { migrateScriptAttachmentTexts } from '../../src/db/upgrade-script-attachment-texts'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'

const flags = process.argv.slice(2)
if (flags.some(flag => !['--backfill-chat', '--restore-chat', '--backfill-script', '--restore-script', '--writers-stopped'].includes(flag))
  || flags.filter(flag => flag !== '--writers-stopped').length > 1) throw new Error('Choose one --backfill-chat/--restore-chat/--backfill-script/--restore-script with --writers-stopped; no flags installs only the table.')
const action = flags.find(flag => flag !== '--writers-stopped')
const direction = action?.startsWith('--restore-') ? 'restore' : action?.startsWith('--backfill-') ? 'separate' : undefined
if (direction && !flags.includes('--writers-stopped')) throw new Error('Stop writers and pass --writers-stopped before changing stored chat attachments.')
const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeAttachmentTexts(client)
  if (direction && action!.endsWith('-script')) console.log(await migrateScriptAttachmentTexts(client, direction, { onProgress: progress => console.log(progress) }))
  else if (direction) console.log(await migrateChatAttachmentTexts(client, direction, { onProgress: progress => console.log(progress) }))
  else console.log('Immutable attachment text table installed. Existing message bodies preserved.')
} catch (error) {
  // Database errors may carry query parameters containing private document text.
  console.error(error instanceof Error ? error.message : 'Attachment migration failed.')
  process.exitCode = 1
} finally { await client.end({ timeout: 1 }) }
