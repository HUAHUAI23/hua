import { drizzle } from 'drizzle-orm/postgres-js'

import { apiEnv } from '../config/env'

import { normalizePostgresUrl } from './database-url'

export const createDbClient = (databaseUrl = apiEnv.databaseUrl, max = apiEnv.databasePoolMax) => {
  if (!databaseUrl) {
    throw new Error('MINA_DATABASE_URL is required to create a PostgreSQL client.')
  }

  // Every replica opens up to `max` connections: size it against max_connections.
  return drizzle({ connection: { url: normalizePostgresUrl(databaseUrl), prepare: false, max } })
}

export type MinaDbClient = ReturnType<typeof createDbClient>
export type MinaDbTransaction = Parameters<Parameters<MinaDbClient['transaction']>[0]>[0]
/** Allows an owner to revalidate permission under its lock before a short local mutation. */
export type CommitWrite = <T>(write: (tx: MinaDbTransaction) => Promise<T>) => Promise<T>
