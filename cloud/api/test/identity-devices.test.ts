import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { eq } from 'drizzle-orm'
import { PostgresAuthRepository } from '../src/auth/postgres-repository.ts'
import { accounts, authSessions, deviceAuthorizations, devices, passwordCredentials, users } from '../src/db/schema.ts'
import { declineDevice, deviceContract } from './auth-contract.ts'
import { createAuthApp } from './auth-fixture.ts'
import { hasPostgres, upgrade, withDatabase } from './postgres.ts'

it.skipIf(!hasPostgres)('scopes devices to the owner and invalidates every session despite a concurrent refresh', () => withDatabase(async db => {
  await upgrade(db)
  const repo = new PostgresAuthRepository(db)
  const owner = uuidv7()
  const other = uuidv7()
  const target = uuidv7()
  const kept = uuidv7()
  const foreign = uuidv7()
  const now = new Date()
  const expiresAt = new Date(now.getTime() + 60_000)
  await db.insert(users).values([owner, other].map(id => ({ id, displayName: 'User', email: id + '@example.test' })))
  await db.insert(accounts).values([owner, other].map(ownerUserId => ({ id: uuidv7(), ownerUserId })))
  await db.insert(devices).values([target, foreign, kept].map(id => ({
    id, userId: id === foreign ? other : owner, platform: 'linux', arch: 'x64', clientVersion: '1',
  })))
  const session = (deviceId: string) => ({
    id: uuidv7(), deviceId, userId: deviceId === foreign ? other : owner, refreshTokenHash: uuidv7(), expiresAt,
  })
  const rotating = session(target)
  const second = session(target)
  const remaining = session(kept)
  const unrelated = session(foreign)
  await db.insert(authSessions).values([rotating, second, remaining, unrelated])
  const active = (row: typeof rotating) => repo.isSessionActive(row.id, row.userId, row.deviceId, now)
  const ids = [target, kept].sort()
  expect((await repo.listDevices(owner, undefined, 1)).map(row => row.deviceId)).toEqual(ids.slice(0, 1))
  expect((await repo.listDevices(owner, ids[0], 5)).map(row => row.deviceId)).toEqual(ids.slice(1))
  expect(await repo.revokeDevice(owner, foreign, now)).toBe(false)
  expect(await active(rotating)).toBe(true)
  const next = uuidv7()
  const [, revoked] = await Promise.all([
    repo.rotateRefreshToken(rotating.refreshTokenHash, target, next, expiresAt, now),
    repo.revokeDevice(owner, target, now),
  ])
  expect(revoked).toBe(true)
  expect(await repo.revokeDevice(owner, target, expiresAt)).toBe(true)
  expect(await repo.listDevices(owner, undefined, 5)).toMatchObject([{ deviceId: kept }])
  expect(await active(rotating)).toBe(false)
  expect(await active(second)).toBe(false)
  for (const hash of [rotating.refreshTokenHash, next, second.refreshTokenHash]) {
    expect(await repo.findRefreshSession(hash, target, now)).toBeNull()
    expect(await repo.rotateRefreshToken(hash, target, uuidv7(), expiresAt, now)).toBeNull()
  }
  expect(await active(remaining)).toBe(true)
  expect(await active(unrelated)).toBe(true)
  // A later login clears the device flag. It must never restore earlier sessions.
  await db.update(devices).set({ revokedAt: null }).where(eq(devices.id, target))
  expect(await active(rotating)).toBe(false)
  expect(await active(second)).toBe(false)
  expect(await repo.findProfile(owner)).toMatchObject({ userId: owner })
  await db.update(accounts).set({ status: 'disabled' }).where(eq(accounts.ownerUserId, owner))
  await db.update(users).set({ status: 'disabled' }).where(eq(users.id, other))
  expect(await repo.findProfile(owner)).toBeNull()
  expect(await repo.findProfile(other)).toBeNull()
}))

it.skipIf(!hasPostgres)('runs the device HTTP contract with PostgreSQL persistence', () => withDatabase(async db => {
  await upgrade(db)
  const userId = uuidv7()
  await db.insert(users).values({ id: userId, displayName: 'User', email: 'test@example.com' })
  await db.insert(accounts).values({ id: uuidv7(), ownerUserId: userId })
  await db.insert(passwordCredentials).values({ userId, passwordHash: 'test-password-hash' })
  const { app } = createAuthApp(new PostgresAuthRepository(db), new Date())
  await declineDevice(app)
  expect(await db.select().from(deviceAuthorizations)).toMatchObject([{ status: 'expired', userId: null, authorizationCodeHash: null }])
  await deviceContract(app)
}))
