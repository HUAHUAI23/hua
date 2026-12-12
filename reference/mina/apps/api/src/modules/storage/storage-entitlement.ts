/**
 * How much storage an account may hold, and where that number comes from. One resolution, used by
 * the upload guard, the storage pages and the overage sweep alike, so the three never disagree:
 *
 *   an administrator's ceiling on the account
 *   → the tier the account is on (its live membership, otherwise the default tier)
 *   → the platform default
 *
 * A tier without its own storage space gives the platform default, not the default tier's.
 */
import type { AccountStorageOverview } from '@mina/contracts/modules/accounts'
import type { StorageQuotaSource } from '@mina/contracts/modules/storage'
import { and, eq, gt, isNull, or } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'

import type { MinaDbClient } from '../../db/client'
import { accounts, membershipTiers } from '../../db/schema'

/** What an account holds when nothing else says otherwise. */
export const PLATFORM_STORAGE_QUOTA_BYTES = 1024 ** 3
export const PLATFORM_STORAGE_PLAN_NAME = 'Free'

interface TierStorage { name: string; storageQuotaBytes: number | null }

export interface StorageEntitlementFacts {
  /** An administrator's ceiling on this account; null when it has none. */
  overrideBytes: number | null
  /** The tier of a live membership; null when the account has none (or it lapsed). */
  memberTier: TierStorage | null
  /** When that membership ends; null when it is permanent or there is none. */
  memberEndsAt: Date | null
  defaultTier: TierStorage | null
  overQuotaSince: Date | null
}

export type StorageEntitlement = Omit<AccountStorageOverview, 'usedBytes'>

export interface PlatformStorageDefault { quotaBytes: number; planName: string }

const PLATFORM_DEFAULT: PlatformStorageDefault = { quotaBytes: PLATFORM_STORAGE_QUOTA_BYTES, planName: PLATFORM_STORAGE_PLAN_NAME }

export const resolveStorageEntitlement = (facts: StorageEntitlementFacts, platform: PlatformStorageDefault = PLATFORM_DEFAULT): StorageEntitlement => {
  const tier = facts.memberTier ?? facts.defaultTier
  const fromTier = tier?.storageQuotaBytes ?? null
  const quotaBytes = facts.overrideBytes ?? fromTier ?? platform.quotaBytes
  const quotaSource: StorageQuotaSource = facts.overrideBytes !== null ? 'account' : fromTier !== null ? 'tier' : 'platform'
  // What the account drops to once a membership with an end date ends, said only when it is less.
  const fallbackBytes = facts.overrideBytes ?? facts.defaultTier?.storageQuotaBytes ?? platform.quotaBytes
  const fallback = facts.memberTier && facts.memberEndsAt && fallbackBytes < quotaBytes
    ? { quotaBytes: fallbackBytes, at: facts.memberEndsAt.toISOString() }
    : undefined
  return {
    planName: tier?.name ?? platform.planName,
    quotaBytes,
    quotaSource,
    baseQuotaBytes: fallbackBytes,
    ...(fallback ? { fallback } : {}),
    ...(facts.overQuotaSince ? { overQuotaSince: facts.overQuotaSince.toISOString() } : {}),
  }
}

export type StorageEntitlementReader = (accountId: string) => Promise<StorageEntitlementFacts | undefined>

const memberTiers = alias(membershipTiers, 'member_tier')
const defaultTiers = alias(membershipTiers, 'default_tier')

/** The facts above in one read: the account, the tier of its live membership, and the default tier. */
export const createDrizzleStorageEntitlementReader = (db: MinaDbClient): StorageEntitlementReader => async (accountId) => {
  const [row] = await db.select({
    overrideBytes: accounts.storageQuotaBytes,
    memberEndsAt: accounts.membershipExpiresAt,
    overQuotaSince: accounts.storageOverQuotaSince,
    memberName: memberTiers.name,
    memberBytes: memberTiers.storageQuotaBytes,
    defaultName: defaultTiers.name,
    defaultBytes: defaultTiers.storageQuotaBytes,
  }).from(accounts)
    .leftJoin(memberTiers, and(eq(memberTiers.id, accounts.membershipTierId),
      or(isNull(accounts.membershipExpiresAt), gt(accounts.membershipExpiresAt, new Date()))))
    .leftJoin(defaultTiers, eq(defaultTiers.isDefault, true))
    .where(eq(accounts.id, accountId))
    .limit(1)
  if (!row) return undefined
  const bytes = (value: number | string | null) => value === null ? null : Number(value)
  return {
    overrideBytes: bytes(row.overrideBytes),
    memberTier: row.memberName === null ? null : { name: row.memberName, storageQuotaBytes: bytes(row.memberBytes) },
    memberEndsAt: row.memberName === null ? null : row.memberEndsAt,
    defaultTier: row.defaultName === null ? null : { name: row.defaultName, storageQuotaBytes: bytes(row.defaultBytes) },
    overQuotaSince: row.overQuotaSince,
  }
}
