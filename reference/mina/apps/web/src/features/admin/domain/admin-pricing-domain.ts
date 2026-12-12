import type {
  AdminPricingModel,
  AdminPricingRule,
  AdminPricingRuleSort,
  PricingRuleState,
} from '@mina/contracts/modules/admin'
import type { PricingSubjectKind } from '@mina/contracts/modules/pricing'
import type { BillingMetric } from '@mina/contracts/modules/tasks'
import { formatNumber, type MinaLocale } from '@mina/i18n'

import type { WebMessages } from '../../../lib/i18n-messages'

/** The three classes an operator thinks in: image, video, language. */
export const pricingKinds: PricingSubjectKind[] = ['image_generation', 'video_generation', 'ai_chat']
export const pricingStates: PricingRuleState[] = ['active', 'scheduled', 'expired']
export const pricingMetrics: BillingMetric[] = ['image', 'duration_second', 'token']
export const pricingSorts: AdminPricingRuleSort[] = [
  'model_asc',
  'price_desc',
  'price_asc',
  'updated_desc',
]

export interface AdminPricingFilterState {
  billingMetric: string
  provider: string
  search: string
  sort: AdminPricingRuleSort
  state: string
  taskKind: string
}

export const emptyAdminPricingFilters: AdminPricingFilterState = {
  billingMetric: '',
  provider: '',
  search: '',
  sort: 'model_asc',
  state: '',
  taskKind: '',
}

export type AdminPricingFilterKey = keyof AdminPricingFilterState

export const pricingKindLabel = (kind: PricingSubjectKind, m: WebMessages): string => {
  switch (kind) {
    case 'video_generation':
      return m.admin_pricing_kind_video()
    case 'ai_chat':
      return m.admin_pricing_kind_chat()
    default:
      return m.admin_pricing_kind_image()
  }
}

export const pricingMetricLabel = (metric: BillingMetric, m: WebMessages): string => {
  switch (metric) {
    case 'duration_second':
      return m.admin_pricing_metric_duration_second()
    case 'token':
      return m.admin_pricing_metric_token()
    default:
      return m.admin_pricing_metric_image()
  }
}

export const pricingStateLabel = (state: PricingRuleState, m: WebMessages): string => {
  switch (state) {
    case 'scheduled':
      return m.admin_pricing_state_scheduled()
    case 'expired':
      return m.admin_pricing_state_expired()
    default:
      return m.admin_pricing_state_active()
  }
}

export const pricingSortLabel = (sort: AdminPricingRuleSort, m: WebMessages): string => {
  switch (sort) {
    case 'price_desc':
      return m.admin_pricing_sort_price_desc()
    case 'price_asc':
      return m.admin_pricing_sort_price_asc()
    case 'updated_desc':
      return m.admin_pricing_sort_updated_desc()
    default:
      return m.admin_pricing_sort_model_asc()
  }
}

/**
 * Tone, not color: a live price is the neutral resting state, a scheduled one
 * is informational, and an ended rule is quiet rather than alarming — nothing
 * is broken about a price that has served its window.
 */
export const pricingStateToneClassName = (state: PricingRuleState): string => {
  switch (state) {
    case 'scheduled':
      return 'border-primary/30 bg-primary/10 text-primary'
    case 'expired':
      return 'border-border bg-surface-container-high text-muted-foreground'
    default:
      return 'border-success/30 bg-success/10 text-success'
  }
}

/** A price is money: it keeps its decimals rather than rounding to an integer. */
export const formatUnitPrice = (value: number, locale: MinaLocale): string =>
  new Intl.NumberFormat(locale, { maximumFractionDigits: 6, minimumFractionDigits: 0 }).format(value)

export const formatModelCount = (value: number, locale: MinaLocale): string =>
  formatNumber(value, locale)

const qualityNames = (m: WebMessages): Record<string, string> => ({
  auto: m.workflow_canvas_option_auto(),
  low: m.workflow_canvas_quality_low(),
  medium: m.workflow_canvas_quality_medium(),
  high: m.workflow_canvas_quality_high(),
  xhigh: m.workflow_canvas_quality_xhigh(),
  max: m.workflow_canvas_quality_max(),
})

/** The tiers a language model's tokens are priced in; a rule without a tier prices both alike. */
export const LLM_TOKEN_TIERS = ['input', 'output'] as const

/**
 * A tier key is stored as `size:2K`, `resolution:1080p` or `quality:high`, or `input` / `output`
 * for language-model tokens. The
 * metric column says "per image" for both sizes and qualities, so the label
 * names its dimension too, in the canvas's own words: "质量 · 高", "尺寸 · 2K".
 * An unknown dimension keeps its raw key, which is still exact.
 */
export const tierValueLabel = (pricingKey: string | undefined, m: WebMessages, taskKind?: string): string => {
  if (!pricingKey) return taskKind === 'ai_chat' ? m.admin_pricing_tier_tokens_both() : m.admin_pricing_tier_all()
  // Language-model tokens are priced as input and output.
  if (pricingKey === 'input') return m.admin_pricing_tier_input()
  if (pricingKey === 'output') return m.admin_pricing_tier_output()
  const separator = pricingKey.indexOf(':')
  if (separator < 0) return pricingKey
  const dimension = pricingKey.slice(0, separator)
  const raw = pricingKey.slice(separator + 1)
  const value = dimension === 'quality' ? qualityNames(m)[raw] ?? raw
    : raw === 'auto' ? m.workflow_canvas_option_auto()
      : raw === 'custom' ? m.admin_pricing_tier_custom_size()
        : raw
  if (dimension === 'quality') return m.admin_pricing_tier_quality({ value })
  if (dimension === 'size') return m.admin_pricing_tier_size({ value })
  if (dimension === 'resolution') return m.admin_pricing_tier_resolution({ value })
  return pricingKey
}

export const modelIdentity = (input: { model: string; provider: string; taskKind: string }): string =>
  `${input.taskKind}:${input.provider}:${input.model}`

/** The provider names actually in use, so the filter offers real choices only. */
export const providerOptions = (
  models: readonly AdminPricingModel[],
  rules: readonly AdminPricingRule[],
): string[] =>
  [...new Set([...models.map((model) => model.provider), ...rules.map((rule) => rule.provider)])].sort()

/**
 * A plain-language echo of what the operator just typed. A unit price alone is
 * hard to sanity-check — "0.001 per token" means nothing until it is shown as
 * the cost of a thousand tokens.
 */
export const priceEcho = (
  input: { billingMetric: BillingMetric; locale: MinaLocale; m: WebMessages; unitPrice: number },
): string => {
  const price = formatUnitPrice(input.unitPrice, input.locale)
  switch (input.billingMetric) {
    case 'duration_second':
      return input.m.admin_pricing_echo_duration_second({
        price,
        total: formatUnitPrice(input.unitPrice * 5, input.locale),
      })
    case 'token':
      return input.m.admin_pricing_echo_token({
        price,
        total: formatUnitPrice(input.unitPrice * 1000, input.locale),
      })
    default:
      return input.m.admin_pricing_echo_image({ price })
  }
}

/** `2026-09-14T08:30:00.000Z` -> the `datetime-local` value for that instant. */
export const toLocalInputValue = (iso: string | undefined): string => {
  if (!iso) {
    return ''
  }
  const parsed = new Date(iso)
  if (!Number.isFinite(parsed.getTime())) {
    return ''
  }
  const offsetMs = parsed.getTimezoneOffset() * 60_000
  return new Date(parsed.getTime() - offsetMs).toISOString().slice(0, 16)
}

export const fromLocalInputValue = (value: string): string | undefined => {
  if (!value) {
    return undefined
  }
  const parsed = new Date(value)
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : undefined
}
