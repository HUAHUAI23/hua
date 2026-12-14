import { pgSchema, text, timestamp, uuid, varchar } from 'drizzle-orm/pg-core'

const identity = pgSchema('identity')

export const users = identity.table('users', {
  id: uuid('id').primaryKey(),
  email: varchar('email', { length: 320 }).notNull().unique(),
  displayName: varchar('display_name', { length: 120 }).notNull(),
  avatarUrl: text('avatar_url'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
})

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
  membershipTier: varchar('membership_tier', { length: 64 }).notNull().default('free'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
})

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
})

export const deviceAuthorizations = identity.table('device_authorizations', {
  id: uuid('id').primaryKey(),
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
})

export const identitySchema = {
  users,
  passwordCredentials,
  accounts,
  devices,
  deviceAuthorizations,
  authSessions,
}
