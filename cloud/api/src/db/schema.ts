import { sql } from 'drizzle-orm'
import { check, index, integer, unique, pgSchema, text, timestamp, uuid, varchar } from 'drizzle-orm/pg-core'

const identity = pgSchema('identity')
const status = () => text('status', { enum: ['active', 'disabled'] }).notNull().default('active')
const instant = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })

export const users = identity.table('users', {
  id: uuid('id').primaryKey(),
  email: varchar('email', { length: 320 }).unique(),
  phoneHash: text('phone_hash').unique(),
  phoneEncrypted: text('phone_encrypted'),
  status: status(),
  failedLoginCount: integer('failed_login_count').notNull().default(0),
  lockedUntil: instant('locked_until'),
  displayName: varchar('display_name', { length: 120 }).notNull(),
  avatarUrl: text('avatar_url'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, t => [
  check('users_status_check', sql`${t.status} in ('active', 'disabled')`),
  check('users_failures_check', sql`${t.failedLoginCount} >= 0`),
  check('users_identifier_check', sql`${t.email} is not null or ${t.phoneHash} is not null`),
  check('users_phone_check', sql`(${t.phoneHash} is null) = (${t.phoneEncrypted} is null)`),
])

export const passwordCredentials = identity.table('user_password_credentials', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  passwordHash: text('password_hash').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
})

export const accounts = identity.table('accounts', {
  id: uuid('id').primaryKey(),
  ownerUserId: uuid('owner_user_id').notNull().unique().references(() => users.id, { onDelete: 'cascade' }),
  kind: varchar('kind', { length: 24 }).notNull().default('personal'),
  status: status(),
  membershipTier: varchar('membership_tier', { length: 64 }).notNull().default('free'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, t => [check('accounts_status_check', sql`${t.status} in ('active', 'disabled')`)])

export const devices = identity.table('devices', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  platform: varchar('platform', { length: 16 }).notNull(),
  arch: varchar('arch', { length: 16 }).notNull(),
  clientVersion: varchar('client_version', { length: 64 }).notNull(),
  name: varchar('name', { length: 100 }),
  firstSeenAt: timestamp('first_seen_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'date' }),
}, t => [index('devices_user_id_idx').on(t.userId, t.id).where(sql`${t.revokedAt} is null`)])

export const deviceAuthorizations = identity.table('device_authorizations', {
  id: uuid('id').primaryKey(),
  flow: varchar('flow', { length: 8 }).notNull().default('callback'),
  deviceCodeHash: varchar('device_code_hash', { length: 64 }).notNull().unique(),
  userCode: varchar('user_code', { length: 9 }).notNull().unique(),
  pkceChallenge: varchar('pkce_challenge', { length: 43 }).notNull(),
  deviceId: uuid('device_id').notNull(),
  platform: varchar('platform', { length: 16 }).notNull(),
  clientVersion: varchar('client_version', { length: 64 }).notNull(),
  status: varchar('status', { length: 16 }).notNull().default('pending'),
  expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
  authorizationCodeHash: varchar('authorization_code_hash', { length: 64 }).unique(),
  authorizationCodeExpiresAt: timestamp('authorization_code_expires_at', { withTimezone: true, mode: 'date' }),
  authorizationCodeUsedAt: timestamp('authorization_code_used_at', { withTimezone: true, mode: 'date' }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
})

export const authSessions = identity.table('auth_sessions', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  deviceId: uuid('device_id').notNull().references(() => devices.id, { onDelete: 'cascade' }),
  refreshTokenHash: varchar('refresh_token_hash', { length: 64 }).notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'date' }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, t => [index('auth_sessions_device_idx').on(t.deviceId).where(sql`${t.revokedAt} is null`)])

export const smsChallenges = identity.table('sms_challenges', {
  id: uuid('id').primaryKey(),
  phoneHash: text('phone_hash').notNull(),
  phoneEncrypted: text('phone_encrypted').notNull(),
  purpose: text('purpose', { enum: ['login', 'register'] }).notNull(),
  codeHash: text('code_hash').notNull(),
  attempts: integer('attempts').notNull().default(0),
  expiresAt: instant('expires_at').notNull(),
  consumedAt: instant('consumed_at'),
  createdAt: instant('created_at').notNull().defaultNow(),
}, t => [
  check('sms_purpose_check', sql`${t.purpose} in ('login', 'register')`),
  check('sms_attempts_check', sql`${t.attempts} >= 0`),
  index('sms_challenges_phone_idx').on(t.phoneHash, t.purpose, t.expiresAt),
])

export const authEvents = identity.table('auth_events', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  subjectHash: text('subject_hash').notNull(),
  eventType: text('event_type').notNull(),
  createdAt: instant('created_at').notNull().defaultNow(),
}, t => [index('auth_events_subject_idx').on(t.subjectHash, t.createdAt)])

export const authRateLimits = identity.table('auth_rate_limits', {
  id: uuid('id').primaryKey(),
  subjectHash: text('subject_hash').notNull(),
  purpose: text('purpose').notNull(),
  attempts: integer('attempts').notNull().default(0),
  expiresAt: instant('expires_at').notNull(),
}, t => [
  check('auth_attempts_check', sql`${t.attempts} >= 0`),
  unique('auth_rate_limits_subject_key').on(t.subjectHash, t.purpose),
  index('auth_rate_limits_expiry_idx').on(t.expiresAt),
])

export const registrationIpBlocks = identity.table('registration_ip_blocks', {
  id: uuid('id').primaryKey(),
  ipHash: text('ip_hash').notNull().unique(),
  expiresAt: instant('expires_at').notNull(),
  createdAt: instant('created_at').notNull().defaultNow(),
}, t => [index('registration_ip_blocks_expiry_idx').on(t.expiresAt)])

export const identitySchema = {
  users,
  passwordCredentials,
  accounts,
  devices,
  deviceAuthorizations,
  authSessions,
  smsChallenges,
  authEvents,
  authRateLimits,
  registrationIpBlocks,
}
