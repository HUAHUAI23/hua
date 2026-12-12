import type { AdminUserBlockFilter, AdminUserSort, AdminUserSummary } from '@mina/contracts/modules/admin'
import type { MinaLocale } from '@mina/i18n'

import type { WebMessages } from '../../../lib/i18n-messages'

export const blockFilters: AdminUserBlockFilter[] = ['in_force', 'temporary', 'permanent', 'expired']

/** Presets an operator reaches for, plus the explicit permanent choice. */
export const blockDurations = [24, 72, 24 * 7, 24 * 30] as const
export type BlockDurationHours = (typeof blockDurations)[number]

export const blockFilterLabel = (filter: AdminUserBlockFilter, m: WebMessages): string => {
  switch (filter) {
    case 'temporary':
      return m.admin_blacklist_filter_temporary()
    case 'permanent':
      return m.admin_blacklist_filter_permanent()
    case 'expired':
      return m.admin_blacklist_filter_expired()
    default:
      return m.admin_blacklist_filter_in_force()
  }
}

export const blockDurationLabel = (hours: BlockDurationHours, m: WebMessages): string => {
  switch (hours) {
    case 72:
      return m.admin_block_duration_72h()
    case 24 * 7:
      return m.admin_block_duration_7d()
    case 24 * 30:
      return m.admin_block_duration_30d()
    default:
      return m.admin_block_duration_24h()
  }
}

/** The list is read by when a ban lifts, so that is the default order. */
export const blacklistSort: AdminUserSort = 'block_expiry_asc'

export const isPermanentBlock = (user: AdminUserSummary): boolean =>
  user.status === 'blocked' && !user.blockedUntil

export const isLapsedBlock = (user: AdminUserSummary, at = Date.now()): boolean =>
  Boolean(user.blockedUntil) && Date.parse(user.blockedUntil as string) <= at

/**
 * How long is left, in the reader's own words. `Intl.RelativeTimeFormat` gives
 * "in 23 hours" / "23 小时后" without a table of plural strings per locale, and
 * the unit is chosen so the number stays small enough to read at a glance.
 */
export const formatTimeUntil = (iso: string, locale: MinaLocale, at = Date.now()): string => {
  const deltaMs = Date.parse(iso) - at
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  const minutes = Math.round(deltaMs / 60_000)

  if (Math.abs(minutes) < 60) {
    return format.format(minutes, 'minute')
  }
  const hours = Math.round(deltaMs / 3_600_000)
  if (Math.abs(hours) < 48) {
    return format.format(hours, 'hour')
  }
  return format.format(Math.round(deltaMs / 86_400_000), 'day')
}

/**
 * What the blacklist row says under "lifts". A permanent ban never does; a
 * lapsed one is already over and waiting on the release sweep, which is worth
 * saying plainly rather than showing as a negative countdown.
 */
export const blockReleaseLabel = (
  user: AdminUserSummary,
  locale: MinaLocale,
  m: WebMessages,
  at = Date.now(),
): string => {
  if (!user.blockedUntil) {
    return m.admin_blacklist_remaining_permanent()
  }
  if (isLapsedBlock(user, at)) {
    return m.admin_blacklist_remaining_expired()
  }
  return formatTimeUntil(user.blockedUntil, locale, at)
}
