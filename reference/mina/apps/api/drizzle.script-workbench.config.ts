import './src/config/load-env'
import { defineConfig } from 'drizzle-kit'
import { getTableName, isTable } from 'drizzle-orm'
import { DEFAULT_DATABASE_URL } from './src/config/defaults'
import { normalizePostgresUrl } from './src/db/database-url'
import * as schema from './src/db/script-workbench-schema'
export default defineConfig({
  dialect: 'postgresql', schema: './src/db/script-workbench-schema.ts', schemaFilter: ['public'],
  tablesFilter: Object.values(schema).filter(isTable).map(getTableName),
  dbCredentials: { url: normalizePostgresUrl(process.env.MINA_DATABASE_URL ?? DEFAULT_DATABASE_URL) },
  strict: false, verbose: false,
})
