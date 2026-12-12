import type { AccountMembership, MembershipAccess, MembershipOrderStatus, MembershipPurchaseOutcome } from '@mina/contracts/modules/growth'
import type { PaymentCurrency } from '@mina/contracts/modules/payments'
import { formatDate, type MinaLocale } from '@mina/i18n'

import type { WebMessages } from '../../../lib/i18n-messages'
import { formatMoney } from '../../payments/domain/money'

/** "1 年", "3 个月", "45 天": how people name a membership length. */
export const formatPlanDuration = (days: number, m: WebMessages): string =>
  days % 365 === 0 ? m.membership_duration_years({ count: days / 365 })
    : days % 30 === 0 ? m.membership_duration_months({ count: days / 30 })
      : m.membership_duration_days({ count: days })

/** "约 ¥1.33/天", so plans of different lengths compare at a glance. */
export const formatPerDay = (priceMinor: number, days: number, currency: PaymentCurrency, locale: MinaLocale, m: WebMessages): string =>
  m.membership_price_per_day({ price: formatMoney(Math.max(1, Math.round(priceMinor / days)), currency, locale) })

/** What paying does, in one sentence: "支付后立即生效，至 11月12日". */
export const formatOutcome = (outcome: MembershipPurchaseOutcome, locale: MinaLocale, m: WebMessages): string => {
  const date = formatDate(outcome.endsAt, locale)
  if (outcome.kind === 'extend') return m.membership_outcome_extend({ date })
  if (outcome.kind === 'switch') return outcome.carriedDays > 0 ? m.membership_outcome_switch_carried({ date, days: outcome.carriedDays }) : m.membership_outcome_switch({ date })
  return m.membership_outcome_start({ date })
}

export const outcomeActionLabel = (outcome: MembershipPurchaseOutcome | undefined, m: WebMessages): string =>
  !outcome ? m.membership_plan_permanent()
    : outcome.kind === 'extend' ? m.membership_plan_renew()
      : outcome.kind === 'switch' ? m.membership_plan_switch() : m.membership_plan_start()

export const accessLabel = (access: MembershipAccess, m: WebMessages): string =>
  ({ member: m.membership_access_member(), trial: m.membership_access_trial(), default: m.membership_access_default(), none: m.membership_access_none() })[access]

export const orderStatusLabel = (status: MembershipOrderStatus, m: WebMessages): string =>
  ({ pending: m.membership_order_pending(), paid: m.membership_order_paid(), cancelled: m.membership_order_cancelled(), expired: m.membership_order_expired() })[status]

/** The status dot beside an order: success for money received, warning while waiting. */
export const orderStatusDotClassName: Record<MembershipOrderStatus, string> = {
  pending: 'bg-warning',
  paid: 'bg-success',
  cancelled: 'bg-foreground-quaternary',
  expired: 'bg-foreground-quaternary',
}

/** Whole days left until `iso`, never below zero. */
export const daysUntil = (iso: string, now: number): number => Math.max(Math.ceil((Date.parse(iso) - now) / 86_400_000), 0)

/** Days left at which a membership starts to say so in the sidebar. */
const EXPIRY_NOTICE_DAYS = 7

export interface MembershipSidebarLine {
  /** The tier, or that there is none. */
  label: string
  /** Days left, while a trial runs or a membership is about to lapse. */
  note?: string
  /** The next step as a short verb: join when there is none, upgrade from the default tier. */
  action?: string
  tone: 'quiet' | 'attention'
}

/** The membership as one sidebar line: just the tier, until something needs the member. */
export const membershipSidebarLine = (membership: AccountMembership, now: number, m: WebMessages): MembershipSidebarLine => {
  if (!membership.tier) return { label: m.membership_pass_none(), action: m.app_sidebar_join(), tone: 'attention' }
  const days = membership.expiresAt ? daysUntil(membership.expiresAt, now) : undefined
  if (membership.access === 'trial' && days !== undefined) return { label: membership.tier.name, note: m.app_sidebar_trial_left({ days }), action: m.app_sidebar_join(), tone: 'attention' }
  if (membership.access === 'default') return { label: membership.tier.name, action: m.app_sidebar_upgrade(), tone: 'quiet' }
  if (days !== undefined && days <= EXPIRY_NOTICE_DAYS) return { label: membership.tier.name, note: m.app_sidebar_days_left({ days }), tone: 'attention' }
  return { label: membership.tier.name, tone: 'quiet' }
}
