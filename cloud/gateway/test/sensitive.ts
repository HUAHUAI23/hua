/** Scan for request content, replies and credentials in everything the services keep or print. */
import { spyOn } from 'bun:test'
import { inspect } from 'node:util'
import { sql } from 'drizzle-orm'
import type { CloudDatabase } from '../../api/src/db/client.ts'

const LEVELS = ['debug', 'error', 'info', 'log', 'trace', 'warn'] as const

/** Collect everything written through `console` until `restore`. */
export function captureLogs() {
  const lines: string[] = []
  const spies = LEVELS.map(level => spyOn(console, level).mockImplementation((...args: unknown[]) => {
    lines.push(args.map(arg => inspect(arg, { depth: null, breakLength: Infinity })).join(' '))
  }))
  return { lines, restore: () => { for (const spy of spies) spy.mockRestore() } }
}

/** Every row of every table, including ledger and event tables that the gateway writes through CLD-API. */
export async function storedText(db: CloudDatabase) {
  const tables = await db.execute<{ schema: string; name: string }>(sql`
    SELECT table_schema AS schema, table_name AS name FROM information_schema.tables
    WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema')`)
  const rows: string[] = []
  for (const { schema, name } of tables) {
    const found = await db.execute<{ row: string }>(sql`
      SELECT row_to_json(t)::text AS row FROM ${sql.identifier(schema)}.${sql.identifier(name)} AS t`)
    rows.push(...found.map(({ row }) => `${schema}.${name} ${row}`))
  }
  return rows
}

/**
 * Find secrets in text, also in the hex form PostgreSQL uses for bytea columns.
 * @returns One entry per leaking surface, naming the secret without repeating it.
 */
export function leaks(secrets: Readonly<Record<string, string>>, surfaces: Readonly<Record<string, readonly string[]>>) {
  return Object.entries(secrets).flatMap(([secret, value]) => {
    if (!value) throw new Error(`Empty secret: ${secret}`)
    const hex = Buffer.from(value).toString('hex')
    return Object.entries(surfaces)
      .filter(([, texts]) => texts.some(text => text.includes(value) || text.includes(hex)))
      .map(([surface]) => `${secret} in ${surface}`)
  })
}
