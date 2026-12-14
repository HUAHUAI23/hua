import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { createDatabase } from './client.ts'

const databaseUrl = process.env.HUA_CLOUD_DATABASE_URL
if (!databaseUrl) throw new Error('HUA_CLOUD_DATABASE_URL is required')

const { db, close } = createDatabase(databaseUrl)
try {
  await migrate(db, { migrationsFolder: new URL('../../drizzle', import.meta.url).pathname })
  console.info('Cloud API migrations are up to date')
} finally {
  await close()
}
