import type { CommunityValidity } from '@mina/contracts/modules/community'

const DAY_MS = 86_400_000
/** From this many days left, the administrator is told to replace the code. */
export const EXPIRY_WARNING_DAYS = 2

/** The same rule the server applies: validity counts from when the original was replaced. */
export const validUntil = (validity: CommunityValidity, imageUpdatedAt: string | null): string | null => {
  if (!imageUpdatedAt || validity.kind === 'forever') return null
  if (validity.kind === 'until') return validity.at
  return new Date(Date.parse(imageUpdatedAt) + validity.days * DAY_MS).toISOString()
}

export type ValidityStanding =
  | { state: 'none' }
  | { state: 'forever' }
  | { state: 'valid' | 'expiring'; until: string; daysLeft: number }
  | { state: 'expired'; until: string }

export const validityStanding = (validity: CommunityValidity, imageUpdatedAt: string | null, now: number): ValidityStanding => {
  if (!imageUpdatedAt) return { state: 'none' }
  const until = validUntil(validity, imageUpdatedAt)
  if (!until) return { state: 'forever' }
  const left = Date.parse(until) - now
  if (left <= 0) return { state: 'expired', until }
  const daysLeft = Math.ceil(left / DAY_MS)
  return { state: daysLeft <= EXPIRY_WARNING_DAYS ? 'expiring' : 'valid', until, daysLeft }
}

/** The ready-made choices: a WeChat group code lasts seven days. */
export const VALIDITY_PRESETS = [7, 30] as const
