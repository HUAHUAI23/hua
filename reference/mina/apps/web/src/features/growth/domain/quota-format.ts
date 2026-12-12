import type { MembershipTierLimits, QuotaKind, QuotaReward } from '@mina/contracts/modules/growth'
import { formatNumber, type MinaLocale } from '@mina/i18n'
import { Film, Image, Sparkles, type LucideIcon } from 'lucide-react'

import type { WebMessages } from '../../../lib/i18n-messages'

export const QUOTA_KINDS: readonly QuotaKind[] = ['image', 'video', 'token']

export const quotaKindIcon: Record<QuotaKind, LucideIcon> = { image: Image, video: Film, token: Sparkles }

export const quotaKindLabel = (kind: QuotaKind, m: WebMessages): string =>
  ({ image: m.growth_kind_image(), video: m.growth_kind_video(), token: m.growth_kind_token() })[kind]

const compactFormatters = new Map<MinaLocale, Intl.NumberFormat>()
/** "5亿" / "500M": the way people say token budgets, in either language. */
export const formatCompact = (value: number, locale: MinaLocale): string => {
  let formatter = compactFormatters.get(locale)
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 })
    compactFormatters.set(locale, formatter)
  }
  return formatter.format(value)
}

/** Task counts are exact; token amounts read compact. */
export const formatQuotaAmount = (kind: QuotaKind, value: number, locale: MinaLocale): string =>
  kind === 'token' ? formatCompact(value, locale) : formatNumber(value, locale)

export const formatLimit = (kind: QuotaKind, limit: number | null, locale: MinaLocale, m: WebMessages): string =>
  limit === null ? m.growth_unlimited() : formatQuotaAmount(kind, limit, locale)

/** Whole days read as days, everything else as hours: "5 小时", "1 天", "7 天". */
export const formatWindow = (hours: number, m: WebMessages): string =>
  hours % 24 === 0 ? m.growth_window_days({ days: hours / 24 }) : m.growth_window_hours({ hours })

/** "100 张图片 · 50 段视频 · 5 亿 Token", leaving out kinds with nothing in them. */
export const formatReward = (reward: QuotaReward, locale: MinaLocale, m: WebMessages): string => {
  const parts = [
    reward.image ? m.growth_amount_image({ count: formatNumber(reward.image, locale) }) : undefined,
    reward.video ? m.growth_amount_video({ count: formatNumber(reward.video, locale) }) : undefined,
    reward.token ? m.growth_amount_token({ count: formatCompact(reward.token, locale) }) : undefined,
  ].filter(Boolean)
  return parts.length ? parts.join(' · ') : m.growth_reward_none()
}

/** "2 小时 14 分" until `target`; minutes are the finest grain anyone needs here. */
export const formatRemaining = (target: string, now: number, m: WebMessages): string => {
  const minutes = Math.max(Math.ceil((Date.parse(target) - now) / 60_000), 0)
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours >= 48) return m.growth_remaining_days({ days: Math.round(hours / 24) })
  if (hours > 0) return rest ? m.growth_remaining_hours_minutes({ hours, minutes: rest }) : m.growth_remaining_hours({ hours })
  return m.growth_remaining_minutes({ minutes: Math.max(rest, 1) })
}

/** The same meter language as storage: calm until it is nearly gone. */
export { usageToneClassName as meterToneClassName } from '../../storage/domain/storage-domain'

/** "每 5 小时：100 张图片 · 50 段视频 · 5 亿 Token": a whole tier in one sentence. */
export const tierSentence = (tier: MembershipTierLimits, locale: MinaLocale, m: WebMessages): string =>
  m.growth_tier_sentence({
    window: formatWindow(tier.windowHours, m),
    images: formatLimit('image', tier.imageLimit, locale, m),
    videos: formatLimit('video', tier.videoLimit, locale, m),
    tokens: formatLimit('token', tier.tokenLimit, locale, m),
  })
