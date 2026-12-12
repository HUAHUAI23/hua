import { z } from 'zod'

import { IsoDateTimeSchema } from '../tasks/task.schemas'

/**
 * Payments, independent of what is bought (docs/design/payments). A payment method is one
 * configured way to collect money; a payment is one attempt to collect one amount through it.
 * Amounts are integer minor units (fen for CNY) with an ISO 4217 currency, never floats.
 */
export const PaymentProviderSchema = z.enum(['alipay', 'wechat_pay', 'stripe', 'bank_transfer'])
/** Providers with a working gateway; the rest are reserved names. */
export const IMPLEMENTED_PAYMENT_PROVIDERS = ['alipay', 'wechat_pay'] as const satisfies readonly PaymentProvider[]
export const PaymentEnvironmentSchema = z.enum(['production', 'sandbox'])
export const PaymentCurrencySchema = z.enum(['CNY'])

/**
 * `creating`: the row exists, the provider has not answered yet. `pending`: the payer can pay.
 * `succeeded`, `failed` and `refunded` are final; `closed` can still become `succeeded` when a
 * late payment arrives, because money that reached the merchant is always honoured.
 */
export const PaymentStatusSchema = z.enum(['creating', 'pending', 'succeeded', 'closed', 'failed', 'refunded'])
export const OPEN_PAYMENT_STATUSES = ['creating', 'pending'] as const satisfies readonly PaymentStatus[]
export const PaymentCloseReasonSchema = z.enum(['expired', 'cancelled', 'superseded', 'provider'])

/** How the payer pays, without naming a provider: scan a code today; a redirect or bank details later. */
export const PaymentCheckoutSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('qr'), content: z.string().min(1).max(2048) }),
])

export const PAYMENT_QR_MINUTES = { min: 1, max: 120, default: 15 } as const
export const PAYMENT_METHOD_NAME_MAX_LENGTH = 40

/** An optional text field where a cleared input (`''`) means "not set". */
const optionalText = <T extends z.ZodType<string>>(schema: T) => z.union([z.literal('').transform(() => undefined), schema]).optional()

/** What an Alipay merchant application needs besides its keys. */
export const AlipayMethodConfigSchema = z.object({
  /** The open-platform application id (16 digits). */
  appId: z.string().trim().regex(/^\d{8,32}$/),
  /** The merchant's Alipay account id (2088…). When set, notifications for any other seller are refused. */
  sellerId: optionalText(z.string().trim().regex(/^2088\d{12}$/)),
  /** Where Alipay posts payment results. Empty: no notifications; results arrive by querying. */
  notifyUrl: optionalText(z.url().max(500).refine(value => /^https?:\/\//i.test(value))),
  qrExpiresMinutes: z.number().int().min(PAYMENT_QR_MINUTES.min).max(PAYMENT_QR_MINUTES.max).default(PAYMENT_QR_MINUTES.default),
})

/** Write-only. On an update an omitted key keeps the saved one. */
export const AlipayMethodSecretInputSchema = z.object({
  privateKey: optionalText(z.string().trim().min(64).max(8192)),
  alipayPublicKey: optionalText(z.string().trim().min(64).max(4096)),
})

/** What a standard WeChat Pay Native merchant needs besides its keys. */
export const WechatPayMethodConfigSchema = z.object({
  /** An appid bound to the merchant number. */
  appId: z.string().trim().regex(/^wx[A-Za-z0-9]{6,30}$/),
  /** The WeChat Pay merchant number. */
  mchId: z.string().trim().regex(/^\d{8,32}$/),
  /** WeChat's HTTPS callback URL. */
  notifyUrl: z.url().max(255).refine(value => {
    try {
      const url = new URL(value)
      return url.protocol === 'https:' && !url.search && !url.hash && !url.username && !url.password
    } catch { return false }
  }),
  qrExpiresMinutes: z.number().int().min(PAYMENT_QR_MINUTES.min).max(PAYMENT_QR_MINUTES.max).default(PAYMENT_QR_MINUTES.default),
})

/** Write-only WeChat credentials. API v3 uses the API v3 key to decrypt callbacks. */
export const WechatPayKeyIdSchema = z.string().trim().regex(/^(?:PUB_KEY_ID_\d+|[A-Fa-f0-9]{16,64})$/)
export const WechatPayMethodSecretInputSchema = z.object({
  merchantPrivateKey: optionalText(z.string().trim().min(64).max(8192)),
  merchantCertificateSerialNumber: optionalText(z.string().trim().regex(/^[A-Fa-f0-9]{16,64}$/)),
  apiV3Key: optionalText(z.string().trim().regex(/^[\x21-\x7e]{32}$/)),
  platformPublicKey: optionalText(z.string().trim().min(64).max(32768)),
  platformKeyId: optionalText(WechatPayKeyIdSchema),
})

const methodBase = {
  name: z.string().trim().min(1).max(PAYMENT_METHOD_NAME_MAX_LENGTH),
  environment: PaymentEnvironmentSchema,
}
export const SavePaymentMethodSchema = z.discriminatedUnion('provider', [
  z.object({ provider: z.literal('alipay'), ...methodBase, config: AlipayMethodConfigSchema, secret: AlipayMethodSecretInputSchema.default({}) }),
  z.object({ provider: z.literal('wechat_pay'), ...methodBase, environment: z.literal('production'), config: WechatPayMethodConfigSchema, secret: WechatPayMethodSecretInputSchema.default({}) }),
])
export const UpdatePaymentMethodSchema = z.object({
  method: SavePaymentMethodSchema,
  expectedRevision: z.number().int().positive(),
})
export const SetPaymentMethodEnabledSchema = z.object({ enabled: z.boolean(), expectedRevision: z.number().int().positive() })
export const PaymentMethodParamsSchema = z.object({ methodId: z.string().min(1) })

export const PaymentMethodStatusSchema = z.enum(['untested', 'ok', 'failing'])

const paymentMethodViewBase = {
  id: z.string().min(1),
  name: z.string().min(1),
  enabled: z.boolean(),
  environment: PaymentEnvironmentSchema,
  /** A recognisable fragment of the saved key, never enough to use it. */
  keyPreview: z.string().optional(),
  status: PaymentMethodStatusSchema,
  lastErrorCode: z.string().optional(),
  checkedAt: IsoDateTimeSchema.optional(),
  /** Path under the API origin that receives this provider's notifications. */
  notifyPath: z.string().min(1),
  position: z.number().int().nonnegative(),
  revision: z.number().int().positive(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
}
/** Provider and config are coupled so parsing never strips WeChat's merchant number. */
export const PaymentMethodViewSchema = z.discriminatedUnion('provider', [
  z.object({ ...paymentMethodViewBase, provider: z.literal('alipay'), config: AlipayMethodConfigSchema,
    secrets: z.object({ privateKey: z.boolean(), alipayPublicKey: z.boolean() }) }),
  z.object({ ...paymentMethodViewBase, provider: z.literal('wechat_pay'), environment: z.literal('production'), config: WechatPayMethodConfigSchema,
    secrets: z.object({ merchantPrivateKey: z.boolean(), merchantCertificateSerialNumber: z.boolean(), apiV3Key: z.boolean(), platformPublicKey: z.boolean(), platformKeyId: z.boolean() }) }),
])
export const PaymentMethodListResponseSchema = z.object({
  items: z.array(PaymentMethodViewSchema),
  /** False when the platform keyring is missing: secrets cannot be stored. */
  secretsAvailable: z.boolean(),
})
export const PaymentMethodResponseSchema = z.object({ item: PaymentMethodViewSchema })
export const TestPaymentMethodResponseSchema = z.object({
  ok: z.boolean(),
  errorCode: z.string().optional(),
  /** Provider text for an administrator; never shown to payers. */
  detail: z.string().optional(),
  item: PaymentMethodViewSchema,
})

/** What a payer sees at checkout. */
export const PublicPaymentMethodSchema = z.object({
  id: z.string().min(1),
  provider: PaymentProviderSchema,
  name: z.string().min(1),
})

/** One step in a payment's journal. */
export const PaymentEventKindSchema = z.enum(['created', 'create_failed', 'notified', 'queried', 'withdrawn', 'succeeded', 'closed', 'refunded', 'amount_mismatch', 'error'])
export const PaymentEventSourceSchema = z.enum(['request', 'notify', 'sync', 'scheduler', 'admin'])
export const PaymentEventSchema = z.object({
  id: z.string().min(1),
  kind: PaymentEventKindSchema,
  source: PaymentEventSourceSchema,
  /** The provider's word for the trade state, when it gave one. */
  providerState: z.string().optional(),
  errorCode: z.string().optional(),
  createdAt: IsoDateTimeSchema,
})

/** A payment as an administrator reads it. */
export const AdminPaymentSchema = z.object({
  id: z.string().min(1),
  tradeNo: z.string().min(1),
  provider: PaymentProviderSchema,
  methodId: z.string().min(1),
  methodName: z.string().min(1),
  status: PaymentStatusSchema,
  closeReason: PaymentCloseReasonSchema.optional(),
  amountMinor: z.number().int().nonnegative(),
  currency: PaymentCurrencySchema,
  providerTradeId: z.string().optional(),
  payer: z.string().optional(),
  expiresAt: IsoDateTimeSchema,
  paidAt: IsoDateTimeSchema.optional(),
  closedAt: IsoDateTimeSchema.optional(),
  lastErrorCode: z.string().optional(),
  createdAt: IsoDateTimeSchema,
})
export const AdminPaymentDetailSchema = AdminPaymentSchema.extend({ events: z.array(PaymentEventSchema) })
export const AdminPaymentResponseSchema = z.object({ item: AdminPaymentDetailSchema })
export const PaymentParamsSchema = z.object({ paymentId: z.string().min(1) })

export type PaymentProvider = z.infer<typeof PaymentProviderSchema>
export type PaymentEnvironment = z.infer<typeof PaymentEnvironmentSchema>
export type PaymentCurrency = z.infer<typeof PaymentCurrencySchema>
export type PaymentStatus = z.infer<typeof PaymentStatusSchema>
export type PaymentCloseReason = z.infer<typeof PaymentCloseReasonSchema>
export type PaymentCheckout = z.infer<typeof PaymentCheckoutSchema>
export type AlipayMethodConfig = z.infer<typeof AlipayMethodConfigSchema>
export type AlipayMethodSecretInput = z.infer<typeof AlipayMethodSecretInputSchema>
export type WechatPayMethodConfig = z.infer<typeof WechatPayMethodConfigSchema>
export type WechatPayMethodSecretInput = z.infer<typeof WechatPayMethodSecretInputSchema>
export type SavePaymentMethod = z.input<typeof SavePaymentMethodSchema>
export type ParsedPaymentMethod = z.infer<typeof SavePaymentMethodSchema>
export type UpdatePaymentMethod = z.input<typeof UpdatePaymentMethodSchema>
export type SetPaymentMethodEnabled = z.infer<typeof SetPaymentMethodEnabledSchema>
export type PaymentMethodStatus = z.infer<typeof PaymentMethodStatusSchema>
export type PaymentMethodView = z.infer<typeof PaymentMethodViewSchema>
export type PaymentMethodListResponse = z.infer<typeof PaymentMethodListResponseSchema>
export type PaymentMethodResponse = z.infer<typeof PaymentMethodResponseSchema>
export type TestPaymentMethodResponse = z.infer<typeof TestPaymentMethodResponseSchema>
export type PublicPaymentMethod = z.infer<typeof PublicPaymentMethodSchema>
export type PaymentEventKind = z.infer<typeof PaymentEventKindSchema>
export type PaymentEventSource = z.infer<typeof PaymentEventSourceSchema>
export type PaymentEvent = z.infer<typeof PaymentEventSchema>
export type AdminPayment = z.infer<typeof AdminPaymentSchema>
export type AdminPaymentDetail = z.infer<typeof AdminPaymentDetailSchema>
export type AdminPaymentResponse = z.infer<typeof AdminPaymentResponseSchema>

/** `12345` fen → `"123.45"`, the form providers expect. Integer arithmetic only. */
export const formatMinorAmount = (amountMinor: number): string => {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) throw new Error('Amount must be a non-negative integer.')
  return `${Math.floor(amountMinor / 100)}.${String(amountMinor % 100).padStart(2, '0')}`
}

/** `"123.45"` → `12345`; undefined for anything that is not a plain two-decimal amount. */
export const parseMinorAmount = (text: string): number | undefined => {
  const match = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(text.trim())
  if (!match) return undefined
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
}
