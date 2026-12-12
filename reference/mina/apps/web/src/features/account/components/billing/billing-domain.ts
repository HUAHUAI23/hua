import type {
  BillingModelSpend,
  BillingTrendRange,
  BillingTransaction,
  BillingTransactionType,
} from '@mina/contracts/modules/billing'
import type { MinaLocale } from '@mina/i18n'
import { formatDateTime, formatNumber } from '@mina/i18n'

import type { WebMessages } from '../../../../lib/i18n-messages'

export const allFilterValue = '__all__'

export const transactionTypes: BillingTransactionType[] = [
  'task_hold',
  'task_capture',
  'task_refund',
  'ai_usage',
  'top_up',
  'admin_adjustment',
  'market_purchase',
  'market_income',
  'market_refund',
  'market_clawback',
  'membership_purchase',
]

export const sourceTypes = ['task', 'ai_call', 'top_up', 'admin_adjustment', 'system', 'market_purchase', 'membership_order', 'voucher'] as const
export const taskKinds = ['image_generation', 'video_generation', 'ai_chat'] as const
export const billingMetrics = ['image', 'duration_second', 'token'] as const

export type BillingFilterState = {
  billingMetric: string
  createdFrom: string
  createdTo: string
  model: string
  provider: string
  sourceType: string
  taskKind: string
  type: string
}

export type BillingFilterKey = keyof BillingFilterState

export const emptyBillingFilters: BillingFilterState = {
  billingMetric: '',
  createdFrom: '',
  createdTo: '',
  model: '',
  provider: '',
  sourceType: '',
  taskKind: '',
  type: '',
}

export function transactionTypeLabel(value: string, m: WebMessages): string {
  switch (value) {
    case 'task_hold':
      return m.account_billing_type_task_hold()
    case 'task_capture':
      return m.account_billing_type_task_capture()
    case 'task_refund':
      return m.account_billing_type_task_refund()
    case 'ai_usage':
      return m.account_billing_type_ai_usage()
    case 'top_up':
      return m.account_billing_type_top_up()
    case 'admin_adjustment':
      return m.account_billing_type_admin_adjustment()
    case 'market_purchase':
      return m.account_billing_type_market_purchase()
    case 'market_income':
      return m.account_billing_type_market_income()
    case 'market_refund':
      return m.account_billing_type_market_refund()
    case 'market_clawback':
      return m.account_billing_type_market_clawback()
    case 'membership_purchase':
      return m.account_billing_type_membership_purchase()
    default:
      return value
  }
}

export function sourceTypeLabel(value: string, m: WebMessages): string {
  switch (value) {
    case 'task':
      return m.account_billing_source_task()
    case 'ai_call':
      return m.account_billing_source_ai_call()
    case 'top_up':
      return m.account_billing_source_top_up()
    case 'admin_adjustment':
      return m.account_billing_source_admin_adjustment()
    case 'system':
      return m.account_billing_source_system()
    case 'market_purchase':
      return m.account_billing_source_market()
    case 'membership_order':
      return m.account_billing_source_membership()
    case 'voucher':
      return m.account_billing_source_voucher()
    default:
      return value
  }
}

export function taskKindLabel(value: string, m: WebMessages): string {
  switch (value) {
    case 'image_generation':
      return m.account_billing_task_kind_image()
    case 'video_generation':
      return m.account_billing_task_kind_video()
    case 'ai_chat':
      return m.account_billing_task_kind_ai_chat()
    default:
      return value
  }
}

export function billingMetricLabel(value: string, m: WebMessages): string {
  switch (value) {
    case 'image':
      return m.account_billing_metric_image()
    case 'duration_second':
      return m.account_billing_metric_duration_second()
    case 'token':
      return m.account_billing_metric_token()
    default:
      return value
  }
}

export function billingStatusLabel(value: string, m: WebMessages): string {
  switch (value) {
    case 'active':
      return m.account_billing_status_active()
    case 'past_due':
      return m.account_billing_status_past_due()
    case 'cancelled':
      return m.account_billing_status_cancelled()
    default:
      return m.account_billing_status_inactive()
  }
}

export function billingTrendRangeLabel(value: BillingTrendRange, m: WebMessages): string {
  switch (value) {
    case '7d':
      return m.account_billing_trend_range_7d()
    case '3mo':
      return m.account_billing_trend_range_3mo()
    default:
      return m.account_billing_trend_range_30d()
  }
}

export function billingTransactionDetailLabel(
  item: Pick<BillingTransaction, 'billingMetric' | 'sourceType' | 'taskKind'>,
  m: WebMessages,
): string {
  if (item.taskKind && item.billingMetric) {
    return m.account_billing_transaction_detail_task_metric({
      metric: billingMetricLabel(item.billingMetric, m),
      task: taskKindLabel(item.taskKind, m),
    })
  }
  if (item.taskKind) {
    return taskKindLabel(item.taskKind, m)
  }
  if (item.billingMetric) {
    return billingMetricLabel(item.billingMetric, m)
  }
  return sourceTypeLabel(item.sourceType, m)
}

export function formatSignedAmount(value: number, locale: MinaLocale): string {
  const formatted = formatNumber(Math.abs(value), locale)
  if (value > 0) {
    return `+${formatted}`
  }
  if (value < 0) {
    return `-${formatted}`
  }
  return formatted
}

export function formatTransactionTime(value: string, locale: MinaLocale): string {
  return formatDateTime(value, locale)
}

export function metadataStringValue(
  metadata: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  const value = metadata?.[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

export function metadataNumberValue(
  metadata: Record<string, unknown> | undefined,
  key: string,
): number | undefined {
  const value = metadata?.[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** The token counts of a language-model charge, in brief; undefined for any other entry. */
export function billingTokensBrief(
  item: Pick<BillingTransaction, 'metadata' | 'type'>,
  locale: MinaLocale,
  m: WebMessages,
): string | undefined {
  if (item.type !== 'ai_usage') return undefined
  const input = metadataNumberValue(item.metadata, 'inputTokens')
  const output = metadataNumberValue(item.metadata, 'outputTokens')
  if (input === undefined && output === undefined) return undefined
  return m.account_billing_tokens_brief({ input: formatNumber(input ?? 0, locale), output: formatNumber(output ?? 0, locale) })
}

/** The providers that spent in the period, for the provider filter; a chosen one stays listed. */
export function billingProviderChoices(models: readonly BillingModelSpend[], selected: string): string[] {
  const providers = models.flatMap((item) => item.provider ? [item.provider] : [])
  return [...new Set(selected ? [...providers, selected] : providers)]
}

/**
 * The models that spent in the period, by name, for the model filter: within the chosen provider
 * when there is one, the same model under two task kinds listed once.
 */
export function billingModelChoices(
  models: readonly BillingModelSpend[],
  provider: string,
  nameOf: (model: string) => string,
  m: WebMessages,
): Array<{ label: string; note?: string; value: string }> {
  const seen = new Set<string>()
  return models.flatMap((item) => {
    if (!item.model || (provider && item.provider !== provider) || seen.has(item.model)) return []
    seen.add(item.model)
    const note = [item.taskKind ? taskKindLabel(item.taskKind, m) : undefined, item.provider].filter(Boolean).join(' · ')
    return [{ label: nameOf(item.model), value: item.model, ...(note ? { note } : {}) }]
  })
}
