/** 账号页组件共用的翻译函数类型，以及档位、订单状态、支付方式与错误的名称。 */
import type { OrderMethodId, OrderPhase, PricingMetric, TransactionViewType } from '@hua/entitlement/types'
import type { AccountLocaleKey } from './locales.ts'

/** Translate one key of the account dictionary. */
export type AccountTranslate = (key: AccountLocaleKey, params?: Record<string, string>) => string

const TIER_KEYS = new Map<string, AccountLocaleKey>([
  ['free', 'tierFree'], ['pro', 'tierPro'], ['studio', 'tierStudio'],
])

/**
 * 档位名称只用于展示；未收录的档位显示服务端原值。
 * @param tier - 服务端档位键。
 * @param t - 账号页翻译函数。
 * @returns 展示名称。
 */
export function tierName(tier: string, t: AccountTranslate): string {
  const key = TIER_KEYS.get(tier)
  return key ? t(key) : tier
}

const PHASE_KEYS: Record<OrderPhase, AccountLocaleKey> = {
  awaiting: 'orderAwaiting', confirming: 'orderConfirming', granted: 'orderGranted', failed: 'orderFailed',
  cancelled: 'orderCancelled', closed: 'orderClosed', unknown: 'orderUnknown',
}

/**
 * @param phase - 归纳后的订单状态。
 * @param t - 账号页翻译函数。
 * @returns 状态名称。
 */
export function phaseName(phase: OrderPhase, t: AccountTranslate): string { return t(PHASE_KEYS[phase]) }

const METHOD_KEYS: Record<OrderMethodId, AccountLocaleKey> = {
  alipay: 'methodAlipay', wechat: 'methodWechat', unknown: 'methodUnknown',
}

/**
 * @param method - 订单或商品的支付方式。
 * @param t - 账号页翻译函数。
 * @returns 支付方式名称。
 */
export function methodName(method: OrderMethodId, t: AccountTranslate): string { return t(METHOD_KEYS[method]) }

const METRIC_KEYS: Record<PricingMetric, AccountLocaleKey> = {
  input_tokens: 'metricInput', cached_tokens: 'metricCached', output_tokens: 'metricOutput',
  images: 'metricImages', milliseconds: 'metricMilliseconds', calls: 'metricCalls',
}

/**
 * @param metric - 计费用量的单位。
 * @param t - 账号页翻译函数。
 * @returns 用量名称。
 */
export function metricName(metric: PricingMetric, t: AccountTranslate): string { return t(METRIC_KEYS[metric]) }

const TRANSACTION_TYPE_KEYS: Record<TransactionViewType, AccountLocaleKey> = {
  grant: 'typeGrant', settle: 'typeSettle', unknown: 'typeUnknown',
}

/**
 * @param type - 账本流水类型；不认识的类型显示为未知类型。
 * @param t - 账号页翻译函数。
 * @returns 流水类型名称。
 */
export function transactionTypeName(type: TransactionViewType, t: AccountTranslate): string { return t(TRANSACTION_TYPE_KEYS[type]) }

const ERROR_KEYS = new Map<string, AccountLocaleKey>([
  ['HUA_PRICING_CHANGED', 'priceChanged'],
  ['HUA_ORDER_PENDING', 'orderPending'],
  ['HUA_ORDER_TIER_CONFLICT', 'tierConflict'],
  ['HUA_PAYMENT_UNAVAILABLE', 'paymentUnavailable'],
  ['HUA_ACCOUNT_NOT_SIGNED_IN', 'entitlementSignedOut'],
  ['HUA_ACCOUNT_UNAVAILABLE', 'requestUnanswered'],
])

/**
 * 按错误码给出说明，不显示服务端或系统的原始文本。
 * @param error - Host 命令抛出的错误。
 * @param t - 账号页翻译函数。
 * @returns 本地化说明。
 */
export function errorText(error: unknown, t: AccountTranslate): string {
  const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : ''
  return t(ERROR_KEYS.get(code) ?? 'requestFailed')
}
