/** 云端交易、计费估价、网关状态与错误码的跨模块共享契约（CLD-CLIENT §3.2–§3.5、§8）。 */

import { UUID_V7_PATTERN } from '@hua/ids'
import { z } from 'zod'
import { OrderIdSchema } from './ids.ts'

const MAX_INT64 = '9223372036854775807'
const MIN_INT64 = '-9223372036854775808'

const nonEmptyKey = z.string().trim().min(1).max(200)
const uuidString = z.uuid()
const uuidv7String = z.string().regex(UUID_V7_PATTERN, 'Expected a lowercase UUIDv7')
const unixMs = z.number().int().nonnegative().refine(Number.isSafeInteger, 'Expected a safe integer timestamp')

function fitsUnsignedInt64(value: string): boolean {
  return value.length < 19 || (value.length === 19 && value <= MAX_INT64)
}

function fitsSignedInt64(value: string): boolean {
  return value.startsWith('-')
    ? value.length < 20 || (value.length === 20 && value <= MIN_INT64)
    : fitsUnsignedInt64(value)
}

function parseUtcMs(value: string): number {
  const parsed = Date.parse(value)
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new TypeError('Invalid UTC timestamp')
  }
  return parsed
}

const wireUtcTimestamp = z.iso.datetime().transform(parseUtcMs)

/** 非负十进制 int64 整数字符串（额度、字节数、分价、目录版本）。 */
export const CloudAmountSchema = z.string()
  .regex(/^(0|[1-9][0-9]*)$/, 'Expected an unsigned decimal integer')
  .max(19)
  .refine(fitsUnsignedInt64, 'Unsigned integer exceeds int64')

/** 正十进制 int64 整数字符串（单价、加购容量、充值额度、商品与价格版本）。 */
export const CloudPositiveAmountSchema = z.string()
  .regex(/^[1-9][0-9]*$/, 'Expected a positive decimal integer')
  .max(19)
  .refine(fitsUnsignedInt64, 'Positive integer exceeds int64')

/** 有符号十进制 int64 整数字符串（账本流水变动）。 */
export const CloudSignedDeltaSchema = z.string()
  .regex(/^(0|-?[1-9][0-9]*)$/, 'Expected a signed decimal integer')
  .max(20)
  .refine(fitsSignedInt64, 'Signed integer exceeds int64')

/** 桌面应用内扫码支付支持的渠道。 */
export const PaymentMethodIdSchema = z.enum(['alipay', 'wechat'])
/** 扫码支付渠道类型。 */
export type PaymentMethodId = z.infer<typeof PaymentMethodIdSchema>

/** 订单视图中的支付方式，新版服务端增加的渠道降级为 `unknown`，只影响该条订单。 */
export const OrderMethodIdSchema = z.enum([...PaymentMethodIdSchema.options, 'unknown'])
/** 订单视图中的支付方式。 */
export type OrderMethodId = z.infer<typeof OrderMethodIdSchema>

/** 服务端已定义的订单状态封闭集合。 */
export const KnownOrderStatusSchema = z.enum(['pending', 'cancel_requested', 'paid', 'cancelled', 'closed'])
/** 已知订单状态。 */
export type KnownOrderStatus = z.infer<typeof KnownOrderStatusSchema>

/** 客户端订单状态视图，未知新版状态降级为 `unknown` 并保留查单入口。 */
export const OrderStatusSchema = z.enum(['pending', 'cancel_requested', 'paid', 'cancelled', 'closed', 'unknown'])
/** 客户端订单状态。 */
export type OrderStatus = z.infer<typeof OrderStatusSchema>

/** 服务端已定义的支付状态。 */
export const KnownOrderPaymentStatusSchema = z.enum(['unpaid', 'paid', 'closed'])
/** 客户端支付状态视图，兼容服务端未来扩展状态。 */
export const OrderPaymentStatusSchema = z.enum(['unpaid', 'paid', 'closed', 'unknown'])
/** 客户端订单支付状态。 */
export type OrderPaymentStatus = z.infer<typeof OrderPaymentStatusSchema>

/** 服务端已定义的发放状态。 */
export const KnownOrderGrantStatusSchema = z.enum(['pending', 'granted', 'failed'])
/** 客户端发放状态视图，兼容服务端未来扩展状态。 */
export const OrderGrantStatusSchema = z.enum(['pending', 'granted', 'failed', 'unknown'])
/** 客户端订单发放状态。 */
export type OrderGrantStatus = z.infer<typeof OrderGrantStatusSchema>

/** 会员档位配额视图。 */
export const PlanQuotasViewSchema = z.strictObject({
  monthlyCredits: CloudAmountSchema,
  concurrency: z.number().int().nonnegative(),
  spaceQuotaBytes: CloudAmountSchema,
})
/** 会员档位配额。 */
export type PlanQuotasView = z.infer<typeof PlanQuotasViewSchema>

const planProductBase = z.strictObject({
  productId: nonEmptyKey,
  version: CloudPositiveAmountSchema,
  priceMinor: CloudPositiveAmountSchema,
  currency: z.literal('CNY'),
  methodIds: z.array(PaymentMethodIdSchema).min(1),
})

/** 可售会员、容量包与额度包商品视图。 */
export const PlanViewSchema = z.discriminatedUnion('kind', [
  planProductBase.extend({
    kind: z.literal('membership'),
    periodMonths: z.number().int().positive(),
    tier: nonEmptyKey,
    features: z.array(nonEmptyKey),
    quotas: PlanQuotasViewSchema,
  }),
  planProductBase.extend({
    kind: z.literal('space_addon'),
    periodMonths: z.number().int().positive(),
    spaceQuotaBytes: CloudPositiveAmountSchema,
  }),
  planProductBase.extend({
    kind: z.literal('credit_top_up'),
    credits: CloudPositiveAmountSchema,
  }),
])
/** 可售商品视图。 */
export type PlanView = z.infer<typeof PlanViewSchema>

/** 当前生效的云空间加购项视图（时间为 Unix 毫秒）。 */
export const MembershipAddonViewSchema = z.strictObject({
  productId: nonEmptyKey,
  startsAt: unixMs,
  endsAt: unixMs,
  spaceQuotaBytes: CloudPositiveAmountSchema,
})
/** 生效的云空间加购项。 */
export type MembershipAddonView = z.infer<typeof MembershipAddonViewSchema>

/** 已登录账号的会员周期与加购视图（时间为 Unix 毫秒）。 */
export const MembershipViewSchema = z.strictObject({
  tier: nonEmptyKey,
  startsAt: unixMs.nullable(),
  endsAt: unixMs.nullable(),
  nextGrantAt: unixMs.nullable(),
  addons: z.array(MembershipAddonViewSchema),
})
/** 账号当前会员信息。 */
export type MembershipView = z.infer<typeof MembershipViewSchema>

/** 商品列表分页查询参数。 */
export const PlanQuerySchema = z.strictObject({
  cursor: nonEmptyKey.optional(),
  limit: z.number().int().min(1).max(100).optional(),
})
/** 商品列表分页查询。 */
export type PlanQuery = z.infer<typeof PlanQuerySchema>

/** 会员与可售商品聚合视图；未登录浏览价格时 `membership` 为 null。 */
export const MembershipAndPlansSchema = z.strictObject({
  membership: MembershipViewSchema.nullable(),
  items: z.array(PlanViewSchema),
  nextCursor: nonEmptyKey.nullable(),
  currentTier: nonEmptyKey.nullable(),
  renewableProductIds: z.array(nonEmptyKey),
})
/** 会员与商品报价列表视图。 */
export type MembershipAndPlans = z.infer<typeof MembershipAndPlansSchema>

/** 订单下单时的商品内容快照；新版服务端的未知商品类型降级为 `unknown`，只影响该条订单。 */
export const OrderProductSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('membership'),
    tier: nonEmptyKey,
    periodMonths: z.number().int().positive(),
  }),
  z.strictObject({
    kind: z.literal('space_addon'),
    spaceQuotaBytes: CloudPositiveAmountSchema,
    periodMonths: z.number().int().positive(),
  }),
  z.strictObject({
    kind: z.literal('credit_top_up'),
    credits: CloudPositiveAmountSchema,
  }),
  z.strictObject({
    kind: z.literal('unknown'),
  }),
])
/** 订单下单时的商品内容快照。 */
export type OrderProduct = z.infer<typeof OrderProductSchema>

/** 脱敏订单视图：省略收款二维码原文，防止支付链接进入日志、RPC 列表或 Session。 */
export const OrderViewSchema = z.strictObject({
  orderId: OrderIdSchema,
  productId: nonEmptyKey,
  productVersion: CloudPositiveAmountSchema,
  product: OrderProductSchema.optional(),
  methodId: OrderMethodIdSchema,
  amountMinor: CloudPositiveAmountSchema,
  currency: z.literal('CNY'),
  status: OrderStatusSchema,
  paymentStatus: OrderPaymentStatusSchema,
  grantStatus: OrderGrantStatusSchema,
  expiresAt: unixMs,
  checkoutAvailable: z.boolean(),
  checkoutExpiresAt: unixMs.nullable(),
})
/** 脱敏订单视图。 */
export type OrderView = z.infer<typeof OrderViewSchema>

/** Host 内存专用的扫码支付载荷，禁止落盘、写日志或进入 Session。 */
export const OrderQrCodeSchema = z.strictObject({
  kind: z.literal('qr'),
  content: z.string().regex(/\S/, 'QR content must not be blank'),
  expiresAt: unixMs,
})
/** 仅驻留内存的收款二维码数据。 */
export type OrderQrCode = z.infer<typeof OrderQrCodeSchema>

/** Host 打开待付订单时的复核结果。 */
export const OrderCheckoutSchema = z.strictObject({
  order: OrderViewSchema,
  qr: OrderQrCodeSchema.nullable(),
})
/** 订单收款复核结果。 */
export type OrderCheckout = z.infer<typeof OrderCheckoutSchema>

/** 用户发起的建单或关单意图，幂等键必须是 UUIDv7。 */
export const OrderIntentSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('create'),
    idempotencyKey: uuidv7String,
    productId: nonEmptyKey,
    productVersion: CloudPositiveAmountSchema,
    currency: z.literal('CNY'),
    expectedAmountMinor: CloudPositiveAmountSchema,
    methodId: PaymentMethodIdSchema,
  }),
  z.strictObject({
    kind: z.literal('cancel'),
    idempotencyKey: uuidv7String,
    orderId: OrderIdSchema,
  }),
])
/** 建单或取消未付单意图。 */
export type OrderIntent = z.infer<typeof OrderIntentSchema>

/** 订单查询条件（按单号或已知状态过滤，支持 cursor 分页）。 */
export const OrderQuerySchema = z.strictObject({
  orderId: OrderIdSchema.optional(),
  status: KnownOrderStatusSchema.optional(),
  cursor: nonEmptyKey.optional(),
  limit: z.number().int().min(1).max(100).optional(),
})
/** 订单列表查询条件。 */
export type OrderQuery = z.infer<typeof OrderQuerySchema>

/** 订单分页结果。 */
export const OrderPageSchema = z.strictObject({
  items: z.array(OrderViewSchema),
  nextCursor: nonEmptyKey.nullable(),
})
/** 订单分页视图。 */
export type OrderPage = z.infer<typeof OrderPageSchema>

/** 云端计费计量维度。 */
export const PricingMetricSchema = z.enum([
  'input_tokens', 'cached_tokens', 'output_tokens', 'images', 'milliseconds', 'calls',
])
/** 云端计费计量单位。 */
export type PricingMetric = z.infer<typeof PricingMetricSchema>

/** 账本流水类型。 */
export const TransactionTypeSchema = z.enum(['grant', 'settle'])
/** 账本流水类型枚举。 */
export type TransactionType = z.infer<typeof TransactionTypeSchema>

/** 账本流水视图中的类型，新版服务端增加的类型降级为 `unknown`，只影响该条流水。 */
export const TransactionViewTypeSchema = z.enum([...TransactionTypeSchema.options, 'unknown'])
/** 账本流水视图中的类型。 */
export type TransactionViewType = z.infer<typeof TransactionViewTypeSchema>

/** 单项计费用量。 */
export const UsageMeasurementSchema = z.strictObject({
  metric: PricingMetricSchema,
  quantity: CloudAmountSchema,
})
/** 计费用量明细项。 */
export type UsageMeasurement = z.infer<typeof UsageMeasurementSchema>

/** 流水分页查询参数（`from` 含起点、`to` 排终点，均为 Unix 毫秒）。 */
export const UsageQuerySchema = z.strictObject({
  from: unixMs.optional(),
  to: unixMs.optional(),
  model: nonEmptyKey.optional(),
  type: TransactionTypeSchema.optional(),
  cursor: nonEmptyKey.optional(),
  limit: z.number().int().min(1).max(100).optional(),
}).refine(query => query.from === undefined || query.to === undefined || query.from < query.to, {
  message: 'Transaction query `from` must be earlier than `to`',
})
/** 流水查询条件。 */
export type UsageQuery = z.infer<typeof UsageQuerySchema>

/** 单条服务端账务流水视图（时间为 Unix 毫秒）。 */
export const TransactionViewSchema = z.strictObject({
  transactionId: uuidString,
  occurredAt: unixMs,
  type: TransactionViewTypeSchema,
  refId: uuidString,
  model: nonEmptyKey.optional(),
  provider: nonEmptyKey.optional(),
  usage: z.array(UsageMeasurementSchema),
  delta: CloudSignedDeltaSchema,
  balanceAfter: CloudAmountSchema,
})
/** 服务端账务流水记录。 */
export type TransactionView = z.infer<typeof TransactionViewSchema>

/** 流水查询分页结果。 */
export const TransactionPageSchema = z.strictObject({
  items: z.array(TransactionViewSchema),
  nextCursor: nonEmptyKey.nullable(),
})
/** 流水分页视图。 */
export type TransactionPage = z.infer<typeof TransactionPageSchema>

/**
 * 影响单价的生成参数及取值，例如 `{ resolution: '1080p' }`，数字与布尔值写成字符串。
 * 只传参数取值，不传提示词或价格档，由服务端按价格规则选价。
 */
export const PriceSpecSchema = z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/), z.string().min(1).max(64))
  .refine(spec => Object.keys(spec).length > 0 && Object.keys(spec).length <= 8, {
    message: 'Price specification must have one to eight parameters',
  })
/** 影响单价的生成参数及取值。 */
export type PriceSpec = z.infer<typeof PriceSpecSchema>

/** 云端额度作为费用币种时的代码。额度与人民币没有固定换算，不能当作 ISO 币种格式化。 */
export const CLOUD_CREDIT_CURRENCY = 'HUA_CREDIT'

/** 云端媒体免费询价请求。 */
export const CloudPriceEstimateRequestSchema = z.strictObject({
  model: nonEmptyKey,
  taskKind: z.enum(['llm', 'image', 'video']),
  usage: z.array(UsageMeasurementSchema).min(1),
  spec: PriceSpecSchema.optional(),
})
/** 云端媒体询价请求。 */
export type CloudPriceEstimateRequest = z.infer<typeof CloudPriceEstimateRequestSchema>

/** 云端询价分项明细。 */
export const CloudPriceEstimateItemSchema = UsageMeasurementSchema.extend({
  amount: CloudAmountSchema,
})
/** 云端询价分项。 */
export type CloudPriceEstimateItem = z.infer<typeof CloudPriceEstimateItemSchema>

/** 云端询价结果（含价格版本与 Unix 毫秒截止时间）。`spec` 是决定单价的参数，所有规格同价时省略。 */
export const CloudPriceEstimateSchema = z.strictObject({
  items: z.array(CloudPriceEstimateItemSchema).min(1),
  total: CloudAmountSchema,
  priceVersion: CloudPositiveAmountSchema,
  expiresAt: unixMs,
  spec: PriceSpecSchema.optional(),
})
/** 云端询价视图。 */
export type CloudPriceEstimate = z.infer<typeof CloudPriceEstimateSchema>

/** AI 网关发布的稳定错误码集合（`cloud/openapi/gateway.json`）。 */
export const HUA_GW_ERROR_CODES = [
  'HUA_GW_INVALID_REQUEST',
  'HUA_GW_AUTH_REQUIRED',
  'HUA_GW_INSUFFICIENT_CREDITS',
  'HUA_GW_NOT_ENTITLED',
  'HUA_GW_NOT_FOUND',
  'HUA_GW_KEY_CONFLICT',
  'HUA_GW_STREAM_NOT_REPLAYABLE',
  'HUA_GW_EXPIRED',
  'HUA_GW_INPUT_TOO_LARGE',
  'HUA_GW_RATE_LIMITED',
  'HUA_GW_UPSTREAM_REJECTED',
  'HUA_GW_DELIVERY_FAILED',
  'HUA_GW_ADMISSION_UNAVAILABLE',
  'HUA_GW_PRICE_UNAVAILABLE',
  'HUA_GW_NO_CHANNEL',
  'HUA_GW_OUTCOME_UNKNOWN',
] as const

/** 网关错误码 schema。 */
export const GatewayErrorCodeSchema = z.enum(HUA_GW_ERROR_CODES)
/** 网关错误码。 */
export type GatewayErrorCode = z.infer<typeof GatewayErrorCodeSchema>

/** 网关对话调用状态（`ChatCall.status`）。 */
export const GatewayCallStatusSchema = z.enum([
  'held', 'submitting', 'streaming', 'interrupted', 'reconciling', 'succeeded', 'failed',
])
/** 网关对话调用状态。 */
export type GatewayCallStatus = z.infer<typeof GatewayCallStatusSchema>

/** 网关媒体任务状态（`MediaTask.status`）。 */
export const GatewayMediaTaskStatusSchema = z.enum([
  'held', 'submitting', 'running', 'transferring', 'reconciling', 'succeeded', 'failed', 'cancelled',
])
/** 网关媒体任务状态。 */
export type GatewayMediaTaskStatus = z.infer<typeof GatewayMediaTaskStatusSchema>

/** 网关冻结、实扣与释放账务快照（`ChatCall.billing` / `MediaTask.billing`）。 */
export const GatewayBillingSnapshotSchema = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('held'),
    heldAmount: CloudAmountSchema,
    priceVersion: CloudPositiveAmountSchema,
    chargedAmount: z.null(),
    usage: z.null(),
  }),
  z.strictObject({
    state: z.literal('settled'),
    heldAmount: CloudAmountSchema,
    priceVersion: CloudPositiveAmountSchema,
    chargedAmount: CloudAmountSchema,
    usage: z.union([
      z.strictObject({
        inputTokens: CloudAmountSchema,
        cachedTokens: CloudAmountSchema,
        outputTokens: CloudAmountSchema,
      }),
      z.strictObject({ images: CloudAmountSchema }),
      z.strictObject({ milliseconds: CloudAmountSchema }),
    ]),
  }),
  z.strictObject({
    state: z.literal('released'),
    heldAmount: CloudAmountSchema,
    priceVersion: CloudPositiveAmountSchema,
    chargedAmount: z.literal('0'),
    usage: z.null(),
  }),
])
/** 网关调用账务状态快照。 */
export type GatewayBillingSnapshot = z.infer<typeof GatewayBillingSnapshotSchema>

/** 云端 API 与网关共用的结构化错误响应载荷（禁止向用户直接渲染 `message`）。 */
export const CloudErrorPayloadSchema = z.object({
  code: z.string().regex(/^[A-Z][A-Z0-9_]{1,99}$/, 'Expected an uppercase machine error code'),
  retryable: z.boolean().default(false),
  details: z.object({
    id: uuidv7String.optional(),
    status: z.string().min(1).max(64).optional(),
  }).optional(),
})
/** 云端结构化错误载荷。 */
export type CloudErrorPayload = z.infer<typeof CloudErrorPayloadSchema>

/** 任务卡展示阶段（CLD-CLIENT §7：区分排队、生成中、取消待确认、核账中、下载中与终态）。 */
export const CloudTaskDisplayPhaseSchema = z.enum([
  'queued',
  'running',
  'cancel_pending',
  'reconciling',
  'downloading',
  'succeeded',
  'failed',
  'cancelled',
  'unknown',
])
/** 任务卡展示阶段。 */
export type CloudTaskDisplayPhase = z.infer<typeof CloudTaskDisplayPhaseSchema>

const wirePlanProduct = z.object({
  product_id: nonEmptyKey,
  version: CloudPositiveAmountSchema,
  price_minor: CloudPositiveAmountSchema,
  currency: z.literal('CNY'),
  method_ids: z.array(PaymentMethodIdSchema).min(1),
})

const wirePlanSchema = z.discriminatedUnion('kind', [
  wirePlanProduct.extend({
    kind: z.literal('membership'),
    period_months: z.number().int().positive(),
    tier: nonEmptyKey,
    features: z.array(nonEmptyKey),
    quotas: z.object({
      monthly_credits: CloudAmountSchema,
      concurrency: z.number().int().nonnegative(),
      space_quota_bytes: CloudAmountSchema,
    }),
  }),
  wirePlanProduct.extend({
    kind: z.literal('space_addon'),
    period_months: z.number().int().positive(),
    space_quota_bytes: CloudPositiveAmountSchema,
  }),
  wirePlanProduct.extend({
    kind: z.literal('credit_top_up'),
    credits: CloudPositiveAmountSchema,
  }),
])

const wirePlanKinds: ReadonlySet<string> = new Set(wirePlanSchema.options.map(option => option.shape.kind.value))
const wirePlanKindSchema = z.object({ kind: z.string().min(1) })
const wirePlanMethodsSchema = z.object({ method_ids: z.array(z.string().min(1)).min(1) })

/** 新版服务端的商品类型或支付方式不能让整页商品失败。已知类型的字段错误仍然报错。 */
function decodeWirePlan(item: unknown): z.infer<typeof wirePlanSchema> | null {
  if (!wirePlanKinds.has(wirePlanKindSchema.parse(item).kind)) return null
  const methods = wirePlanMethodsSchema.safeParse(item)
  if (!methods.success) return wirePlanSchema.parse(item)
  const known = methods.data.method_ids.filter(id => PaymentMethodIdSchema.safeParse(id).success)
  if (known.length === 0) return null
  return wirePlanSchema.parse({ ...(item as Record<string, unknown>), method_ids: known })
}

const wirePlansPageSchema = z.object({
  items: z.array(z.unknown()),
  next_cursor: nonEmptyKey.nullable(),
  current_tier: nonEmptyKey.optional(),
  renewable_product_ids: z.array(nonEmptyKey).optional(),
})

const wireMembershipSchema = z.object({
  tier: nonEmptyKey,
  starts_at: wireUtcTimestamp.nullable(),
  ends_at: wireUtcTimestamp.nullable(),
  next_grant_at: wireUtcTimestamp.nullable(),
  addons: z.array(z.object({
    product_id: nonEmptyKey,
    starts_at: wireUtcTimestamp,
    ends_at: wireUtcTimestamp,
    space_quota_bytes: CloudPositiveAmountSchema,
  })),
})

const wireOrderProductSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('membership'), tier: nonEmptyKey, period_months: z.number().int().positive() }),
  z.object({ kind: z.literal('space_addon'), space_quota_bytes: CloudPositiveAmountSchema, period_months: z.number().int().positive() }),
  z.object({ kind: z.literal('credit_top_up'), credits: CloudPositiveAmountSchema }),
])
const wireOrderProductKinds: ReadonlySet<string> = new Set(wireOrderProductSchema.options.map(option => option.shape.kind.value))
const wireOrderProductKindSchema = z.object({ kind: z.string().min(1) })

/** 新版服务端的商品类型只降级该条订单；已知类型的字段错误仍然报错。 */
function decodeWireOrderProduct(raw: unknown): OrderProduct {
  if (!wireOrderProductKinds.has(wireOrderProductKindSchema.parse(raw).kind)) return { kind: 'unknown' }
  const parsed = wireOrderProductSchema.parse(raw)
  switch (parsed.kind) {
    case 'membership':
      return { kind: 'membership', tier: parsed.tier, periodMonths: parsed.period_months }
    case 'space_addon':
      return { kind: 'space_addon', spaceQuotaBytes: parsed.space_quota_bytes, periodMonths: parsed.period_months }
    case 'credit_top_up':
      return { kind: 'credit_top_up', credits: parsed.credits }
  }
}

const wireOrderSchema = z.object({
  order_id: OrderIdSchema,
  product_id: nonEmptyKey,
  product_version: CloudPositiveAmountSchema,
  product: z.unknown().transform(decodeWireOrderProduct).optional(),
  method_id: z.string().min(1),
  amount_minor: CloudPositiveAmountSchema,
  currency: z.literal('CNY'),
  status: z.string().min(1),
  payment_status: z.string().min(1),
  grant_status: z.string().min(1),
  expires_at: wireUtcTimestamp,
  checkout: z.union([
    z.object({ kind: z.literal('qr'), content: z.string().regex(/\S/), expires_at: wireUtcTimestamp }),
    // 新渠道可能使用其他收款形式，本版本无法展示，按没有收款信息处理。
    z.object({ kind: z.string().min(1).refine(kind => kind !== 'qr') }).transform(() => undefined),
  ]).optional(),
})

const wireOrderPageSchema = z.object({
  items: z.array(z.unknown()),
  next_cursor: nonEmptyKey.nullable(),
})

const wireProcessingOrderSchema = z.object({ order_id: OrderIdSchema })

const wireTransactionPageSchema = z.object({
  items: z.array(z.object({
    transaction_id: uuidString,
    occurred_at: wireUtcTimestamp,
    type: z.string().min(1),
    ref_id: uuidString,
    model: nonEmptyKey.optional(),
    provider: nonEmptyKey.optional(),
    usage: z.array(UsageMeasurementSchema),
    delta: CloudSignedDeltaSchema,
    balance_after: CloudAmountSchema,
  })),
  next_cursor: nonEmptyKey.nullable(),
})

const wireEstimateSchema = z.object({
  items: z.array(CloudPriceEstimateItemSchema).min(1),
  total: CloudAmountSchema,
  price_version: CloudPositiveAmountSchema,
  expires_at: wireUtcTimestamp,
  spec: PriceSpecSchema.optional(),
})

function normalizeOrderMethod(raw: string): OrderMethodId {
  const parsed = PaymentMethodIdSchema.safeParse(raw)
  return parsed.success ? parsed.data : 'unknown'
}

function normalizeOrderStatus(raw: string): OrderStatus {
  const parsed = KnownOrderStatusSchema.safeParse(raw)
  return parsed.success ? parsed.data : 'unknown'
}

function normalizePaymentStatus(raw: string): OrderPaymentStatus {
  const parsed = KnownOrderPaymentStatusSchema.safeParse(raw)
  return parsed.success ? parsed.data : 'unknown'
}

function normalizeGrantStatus(raw: string): OrderGrantStatus {
  const parsed = KnownOrderGrantStatusSchema.safeParse(raw)
  return parsed.success ? parsed.data : 'unknown'
}

function normalizeTransactionType(raw: string): TransactionViewType {
  const parsed = TransactionTypeSchema.safeParse(raw)
  return parsed.success ? parsed.data : 'unknown'
}

/**
 * 将 `cloud.json` 的订单响应解码为不含二维码原文的脱敏 {@link OrderView}。
 * @param payload - 服务端 `/v1/orders` 返回的原始 JSON。
 * @returns 脱敏后的订单视图；不认识的支付方式和状态降级为 `unknown`。
 */
export function parseOrderViewFromWire(payload: unknown): OrderView {
  const parsed = wireOrderSchema.parse(payload)
  return {
    orderId: parsed.order_id,
    productId: parsed.product_id,
    productVersion: parsed.product_version,
    ...(parsed.product === undefined ? {} : { product: parsed.product }),
    methodId: normalizeOrderMethod(parsed.method_id),
    amountMinor: parsed.amount_minor,
    currency: parsed.currency,
    status: normalizeOrderStatus(parsed.status),
    paymentStatus: normalizePaymentStatus(parsed.payment_status),
    grantStatus: normalizeGrantStatus(parsed.grant_status),
    expiresAt: parsed.expires_at,
    checkoutAvailable: parsed.checkout !== undefined,
    checkoutExpiresAt: parsed.checkout?.expires_at ?? null,
  }
}

/**
 * 将 `GET /v1/orders` 响应解码为脱敏订单页。
 * @param payload - 服务端订单列表原始 JSON。
 * @returns 不含二维码原文的 {@link OrderPage}。
 */
export function parseOrderPageFromWire(payload: unknown): OrderPage {
  const parsed = wireOrderPageSchema.parse(payload)
  return { items: parsed.items.map(parseOrderViewFromWire), nextCursor: parsed.next_cursor }
}

/**
 * 解码建单或关单返回的 202 回执（`ProcessingOrder`）。
 * @param payload - 服务端原始 JSON。
 * @returns 仍在处理中的订单号，结果按订单号查询。
 */
export function parseProcessingOrderFromWire(payload: unknown): OrderView['orderId'] {
  return wireProcessingOrderSchema.parse(payload).order_id
}

/**
 * 将 `cloud.json` 的待付订单解码为仅驻留 Host 内存的扫码支付复核对象。
 * @param payload - 服务端 `/v1/orders/{id}` 返回的原始 JSON。
 * @param now - 当前 Unix 毫秒时间，已过期的二维码不会返回可扫内容。
 * @returns 含脱敏订单视图与可选内存二维码的 {@link OrderCheckout}。
 */
export function parseOrderCheckoutFromWire(payload: unknown, now: number): OrderCheckout {
  const parsed = wireOrderSchema.parse(payload)
  const order = parseOrderViewFromWire(payload)
  const qr = parsed.checkout && order.methodId !== 'unknown' && order.status === 'pending' && order.paymentStatus === 'unpaid'
    && parsed.checkout.expires_at > now && order.expiresAt > now
    ? { kind: 'qr' as const, content: parsed.checkout.content, expiresAt: parsed.checkout.expires_at }
    : null
  return { order, qr }
}

/**
 * 解码 `GET /v1/membership` 响应。
 * @param payload - 服务端原始 JSON。
 * @returns 时间为 Unix 毫秒的会员周期与加购视图。
 */
export function parseMembershipFromWire(payload: unknown): MembershipView {
  const raw = wireMembershipSchema.parse(payload)
  return {
    tier: raw.tier,
    startsAt: raw.starts_at,
    endsAt: raw.ends_at,
    nextGrantAt: raw.next_grant_at,
    addons: raw.addons.map(addon => ({
      productId: addon.product_id,
      startsAt: addon.starts_at,
      endsAt: addon.ends_at,
      spaceQuotaBytes: addon.space_quota_bytes,
    })),
  }
}

/**
 * 将 `/v1/membership`（可选）与 `/v1/membership/plans` 响应合并为 {@link MembershipAndPlans}。
 * 不认识的商品类型整项跳过；不认识的支付方式从该商品中去掉，没有可用支付方式的商品整项跳过。
 * @param plansPayload - `/v1/membership/plans` 原始 JSON。
 * @param membershipPayload - 已登录时的 `/v1/membership` 原始 JSON；未登录传 `null`。
 * @returns 转换时间戳与字段命名后的会员与商品视图。
 */
export function parseMembershipAndPlansFromWire(plansPayload: unknown, membershipPayload: unknown = null): MembershipAndPlans {
  const plans = wirePlansPageSchema.parse(plansPayload)
  const membership = membershipPayload === null ? null : parseMembershipFromWire(membershipPayload)
  const items = plans.items.map(decodeWirePlan).filter(item => item !== null)
  const listed = new Set(items.map(item => item.product_id))
  return {
    membership,
    items: items.map((item): PlanView => {
      const base = {
        productId: item.product_id,
        version: item.version,
        priceMinor: item.price_minor,
        currency: item.currency,
        methodIds: item.method_ids,
      }
      switch (item.kind) {
        case 'membership':
          return {
            ...base,
            kind: 'membership',
            periodMonths: item.period_months,
            tier: item.tier,
            features: item.features,
            quotas: {
              monthlyCredits: item.quotas.monthly_credits,
              concurrency: item.quotas.concurrency,
              spaceQuotaBytes: item.quotas.space_quota_bytes,
            },
          }
        case 'space_addon':
          return {
            ...base,
            kind: 'space_addon',
            periodMonths: item.period_months,
            spaceQuotaBytes: item.space_quota_bytes,
          }
        case 'credit_top_up':
          return {
            ...base,
            kind: 'credit_top_up',
            credits: item.credits,
          }
      }
    }),
    nextCursor: plans.next_cursor,
    currentTier: plans.current_tier ?? membership?.tier ?? null,
    renewableProductIds: (plans.renewable_product_ids ?? []).filter(id => listed.has(id)),
  }
}

/**
 * 将 `/v1/billing/transactions` 响应解码为 {@link TransactionPage}。
 * @param payload - 服务端账务流水响应 JSON。
 * @returns Unix 毫秒时间戳与保留十进制精度的流水页；不认识的流水类型降级为 `unknown`。
 */
export function parseTransactionPageFromWire(payload: unknown): TransactionPage {
  const parsed = wireTransactionPageSchema.parse(payload)
  return {
    items: parsed.items.map(item => ({
      transactionId: item.transaction_id,
      occurredAt: item.occurred_at,
      type: normalizeTransactionType(item.type),
      refId: item.ref_id,
      ...(item.model === undefined ? {} : { model: item.model }),
      ...(item.provider === undefined ? {} : { provider: item.provider }),
      usage: item.usage,
      delta: item.delta,
      balanceAfter: item.balance_after,
    })),
    nextCursor: parsed.next_cursor,
  }
}

/**
 * 将 `/v1/pricing/estimate` 响应解码为 {@link CloudPriceEstimate}。
 * @param payload - 服务端询价响应 JSON。
 * @returns 转换截止时间后的报价视图。
 */
export function parseCloudPriceEstimateFromWire(payload: unknown): CloudPriceEstimate {
  const parsed = wireEstimateSchema.parse(payload)
  return {
    items: parsed.items,
    total: parsed.total,
    priceVersion: parsed.price_version,
    expiresAt: parsed.expires_at,
    ...(parsed.spec && { spec: parsed.spec }),
  }
}
