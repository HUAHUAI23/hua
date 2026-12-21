import { fileURLToPath } from 'node:url'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { createDatabase, type CloudDatabase } from '../../../api/src/db/client.ts'

/** Keep the migration ledger separate from the Cloud API even in a shared database. */
export function migrateGateway(db: CloudDatabase) {
  return migrate(db, {
    migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)),
    migrationsSchema: 'gateway',
  })
}

if (import.meta.main) {
  const url = process.env.HUA_CLOUD_DATABASE_URL
  if (!url) throw new Error('HUA_CLOUD_DATABASE_URL is required')
  const database = createDatabase(url)
  try {
    await migrateGateway(database.db)
  } finally {
    await database.close()
  }
}
