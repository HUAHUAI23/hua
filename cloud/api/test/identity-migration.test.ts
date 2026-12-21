import { expect, it } from 'bun:test'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import journal from '../drizzle/meta/_journal.json'
import { accounts, authEvents, authRateLimits, registrationIpBlocks, smsChallenges, users } from '../src/db/schema.ts'
import { hasPostgres, migrationsFolder, upgrade, withDatabase } from './postgres.ts'

it.skipIf(!hasPostgres)('migrates an empty database and enforces unique, complete login identifiers', () => withDatabase(async db => {
  await upgrade(db)
  await upgrade(db)
  const phone = { phoneHash: 'digest', phoneEncrypted: 'ciphertext', displayName: 'Mobile' }
  await db.insert(users).values({ ...phone, id: uuidv7() })
  await expect(db.insert(users).values({ ...phone, id: uuidv7() }).execute()).rejects.toThrow()
  await expect(db.insert(users).values({ id: uuidv7(), displayName: 'Missing' }).execute()).rejects.toThrow()
  await expect(db.insert(users).values({ ...phone, phoneHash: 'other', phoneEncrypted: null, id: uuidv7() }).execute()).rejects.toThrow()
  const expiresAt = new Date()
  await db.insert(smsChallenges).values({
    id: uuidv7(), phoneHash: 'digest', phoneEncrypted: 'ciphertext', purpose: 'login', codeHash: 'code', expiresAt,
  })
  await db.insert(authEvents).values({ id: uuidv7(), subjectHash: 'digest', eventType: 'login' })
  await db.insert(authRateLimits).values({ id: uuidv7(), subjectHash: 'digest', purpose: 'login', expiresAt })
  await db.insert(registrationIpBlocks).values({ id: uuidv7(), ipHash: 'digest', expiresAt })
}))

it.skipIf(!hasPostgres)('upgrades M0 email accounts once and preserves their profile and status on rerun', () => withDatabase(async db => {
  const folder = await mkdtemp(join(tmpdir(), 'hua-identity-'))
  try {
    await mkdir(join(folder, 'meta'))
    await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify({ ...journal, entries: journal.entries.slice(0, 1) }))
    await copyFile(join(migrationsFolder, '0001_identity.sql'), join(folder, '0001_identity.sql'))
    await migrate(db, { migrationsFolder: folder })
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
  const id = uuidv7()
  await db.execute(sql`insert into identity.users (id, email, display_name) values (${id}, 'm0@example.test', 'M0')`)
  await db.execute(sql`insert into identity.accounts (id, owner_user_id) values (${uuidv7()}, ${id})`)
  await upgrade(db)
  expect(await db.select().from(users)).toMatchObject([{ id, email: 'm0@example.test', status: 'active', phoneHash: null }])
  expect(await db.select().from(accounts)).toMatchObject([{ ownerUserId: id, status: 'active', membershipTier: 'free' }])
  const history = () => db.execute(sql`select * from drizzle.__drizzle_migrations order by id`)
  const first = await history()
  await db.update(accounts).set({ status: 'disabled' })
  await upgrade(db)
  expect(await history()).toEqual(first)
  expect(await db.select().from(accounts)).toMatchObject([{ status: 'disabled' }])
}))
