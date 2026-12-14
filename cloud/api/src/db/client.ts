import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { identitySchema } from './schema.ts'

/** Opens the PostgreSQL pool used by the Cloud API. */
export function createDatabase(databaseUrl: string) {
  const client = postgres(databaseUrl, { max: 10, idle_timeout: 20, connect_timeout: 10 })
  return {
    db: drizzle(client, { schema: identitySchema }),
    close: () => client.end({ timeout: 5 }),
  }
}

export type CloudDatabase = ReturnType<typeof createDatabase>['db']
