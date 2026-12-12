/**
 * Grants the administrator role to an existing user, by username, email or id.
 *
 * This is the deployment's way in: `/api/admin/users/:id/role` requires an
 * administrator, so the first one cannot be promoted through the product.
 * Every later change belongs in the admin user management screen.
 *
 *   bun scripts/db/promote-admin.ts <username|email|userId> [--demote]
 */
import { eq, or } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { users } from '../../src/db/schema'

const args = process.argv.slice(2)
const demote = args.includes('--demote')
const identifier = args.find((arg) => !arg.startsWith('--'))

if (!identifier) {
  console.error('Usage: bun scripts/db/promote-admin.ts <username|email|userId> [--demote]')
  process.exit(1)
}

const role = demote ? 'user' : 'admin'
const needle = identifier.trim().toLowerCase()
const pg = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
const db = drizzle({ client: pg })

try {
  const [updated] = await db
    .update(users)
    .set({ role, updatedAt: new Date() })
    .where(or(eq(users.username, needle), eq(users.email, needle), eq(users.id, identifier.trim())))
    .returning({ email: users.email, id: users.id, role: users.role, username: users.username })

  if (!updated) {
    console.error(`No user matched "${identifier}".`)
    process.exit(1)
  }

  console.log(`${updated.username ?? updated.email} (${updated.id}) is now "${updated.role}".`)
  if (!demote) {
    console.log('Existing sessions keep their old privileges until sign-in; ask them to sign in again.')
  }
} finally {
  await pg.end({ timeout: 1 })
}
