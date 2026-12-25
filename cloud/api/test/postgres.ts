import { sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { createDatabase, type CloudDatabase } from '../src/db/client.ts'

const adminUrl = process.env.HUA_CLOUD_TEST_DATABASE_URL
export const hasPostgres = Boolean(adminUrl)
export const migrationsFolder = new URL('../drizzle', import.meta.url).pathname

/** Only create and drop a unique child database. Never migrate the configured database. */
export async function withDatabase(run: (db: CloudDatabase, url: string) => Promise<void>) {
  if (!adminUrl) throw new Error('Set HUA_CLOUD_TEST_DATABASE_URL to run PostgreSQL tests')
  const admin = createDatabase(adminUrl)
  const name = 'identity_test_' + crypto.randomUUID().replaceAll('-', '')
  const url = new URL(adminUrl)
  url.pathname = '/' + name
  try {
    await admin.db.execute(sql`create database ${sql.identifier(name)}`)
    try {
      const database = createDatabase(url.href)
      try {
        await run(database.db, url.href)
      } finally {
        await database.close()
      }
    } finally {
      await admin.db.execute(sql`drop database ${sql.identifier(name)}`)
    }
  } finally {
    await admin.close()
  }
}

export async function upgrade(db: CloudDatabase) {
  await migrate(db, { migrationsFolder })
}
