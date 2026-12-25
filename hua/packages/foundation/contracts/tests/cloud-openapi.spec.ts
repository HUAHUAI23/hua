/**
 * 云端 OpenAPI 与 `@hua/contracts` 解码器、枚举的一致性。JSON 用静态 import 引入，
 * 只改服务端契约的 PR 也会被 `vitest --changed` 选中本文件。
 */
import { uuidv7 } from '@hua/ids'
import { describe, expect, it } from 'vitest'
import cloud from '../../../../../cloud/openapi/cloud.json' with { type: 'json' }
import gateway from '../../../../../cloud/openapi/gateway.json' with { type: 'json' }
import {
  CloudErrorPayloadSchema,
  GatewayBillingSnapshotSchema,
  GatewayCallStatusSchema,
  GatewayMediaTaskStatusSchema,
  HUA_GW_ERROR_CODES,
  KnownOrderGrantStatusSchema,
  KnownOrderPaymentStatusSchema,
  KnownOrderStatusSchema,
  parseCloudPriceEstimateFromWire,
  parseMembershipAndPlansFromWire,
  parseOrderCheckoutFromWire,
  parseOrderPageFromWire,
  parseOrderViewFromWire,
  parseProcessingOrderFromWire,
  parseTransactionPageFromWire,
  PaymentMethodIdSchema,
  PlanViewSchema,
  PricingMetricSchema,
  TransactionTypeSchema,
} from '../src/index.ts'

interface Schema {
  /** 样例生成只支持单一类型，联合类型会在 `sample` 中报错。 */
  readonly type?: string | readonly string[]
  readonly properties?: Readonly<Record<string, Schema>>
  readonly required?: readonly string[]
  readonly additionalProperties?: boolean | Schema
  readonly minProperties?: number
  readonly items?: Schema
  readonly enum?: readonly string[]
  readonly const?: unknown
  readonly format?: string
  readonly pattern?: string
  readonly anyOf?: readonly Schema[]
  readonly oneOf?: readonly Schema[]
}

const api: Readonly<Record<string, Schema>> = cloud.components.schemas
const gw: Readonly<Record<string, Schema>> = gateway.components.schemas

/** 按路径取子 schema：`[]` 取数组元素，数字段选 `oneOf`/`anyOf` 分支。路径失效时报错。 */
function at(root: Readonly<Record<string, Schema>>, path: string): Schema {
  const [name = '', ...rest] = path.split('.')
  let node = root[name]
  for (const segment of rest) {
    node = segment === '[]' ? node?.items
      : /^[0-9]+$/.test(segment) ? (node?.oneOf ?? node?.anyOf)?.[Number(segment)]
        : node?.properties?.[segment]
  }
  if (!node) throw new Error(`OpenAPI 中没有 ${path}`)
  return node
}

/** 生成符合 schema 的样例。`full` 含全部可选字段，否则只含必填字段。 */
function sample(schema: Schema, full: boolean): unknown {
  if (schema.const !== undefined) return schema.const
  if (schema.enum) return schema.enum[0]
  const branch = schema.anyOf?.[0] ?? schema.oneOf?.[0]
  if (branch) return sample(branch, full)
  switch (schema.type) {
    case 'object':
      if (schema.minProperties && typeof schema.additionalProperties === 'object') return { resolution: sample(schema.additionalProperties, full) }
      return Object.fromEntries(Object.entries(schema.properties ?? {})
        .filter(([key]) => full || schema.required?.includes(key))
        .map(([key, value]) => [key, sample(value, full)]))
    case 'array':
      if (!schema.items) throw new Error('数组缺少 items')
      return [sample(schema.items, full)]
    case 'null': return null
    case 'integer': return 1
    case 'boolean': return true
    case 'string':
      if (schema.format === 'date-time') return '2027-01-01T00:00:00.000Z'
      if (schema.format === 'uuid' || schema.pattern?.startsWith('^[0-9a-f]{8}-')) return uuidv7()
      if (schema.pattern?.startsWith('^HUA_')) return 'HUA_SAMPLE_CODE'
      return '1'
    default: throw new Error(`样例生成不支持 ${JSON.stringify(schema)}`)
  }
}

const planVariants = at(api, 'Plans.items.[]').oneOf ?? []
const billingVariants = at(gw, 'ChatCall.billing').oneOf ?? []

const enumCases: [string, Schema, readonly string[]][] = [
  ['订单状态', at(api, 'Order.status'), KnownOrderStatusSchema.options],
  ['订单列表中的订单状态', at(api, 'Orders.items.[].status'), KnownOrderStatusSchema.options],
  ['支付状态', at(api, 'Order.payment_status'), KnownOrderPaymentStatusSchema.options],
  ['发放状态', at(api, 'Order.grant_status'), KnownOrderGrantStatusSchema.options],
  ['订单支付方式', at(api, 'Order.method_id'), PaymentMethodIdSchema.options],
  ['建单支付方式', at(api, 'CreateOrder.method_id'), PaymentMethodIdSchema.options],
  ...planVariants.map((_, index): [string, Schema, readonly string[]] => [
    `商品 ${index} 支付方式`, at(api, `Plans.items.[].${index}.method_ids.[]`), PaymentMethodIdSchema.options,
  ]),
  ['流水类型', at(api, 'BillingTransactions.items.[].type'), TransactionTypeSchema.options],
  ['流水计量项', at(api, 'BillingTransactions.items.[].usage.[].metric'), PricingMetricSchema.options],
  ['询价请求计量项', at(api, 'EstimateRequest.usage.[].metric'), PricingMetricSchema.options],
  ['询价结果计量项', at(api, 'Estimate.items.[].metric'), PricingMetricSchema.options],
  ['网关错误码', at(gw, 'GatewayError.code'), HUA_GW_ERROR_CODES],
  ['对话调用错误码', at(gw, 'ChatCall.error_code'), HUA_GW_ERROR_CODES],
  ['媒体任务错误码', at(gw, 'MediaTask.error_code'), HUA_GW_ERROR_CODES],
  ['对话调用状态', at(gw, 'ChatCall.status'), GatewayCallStatusSchema.options],
  ['媒体任务状态', at(gw, 'MediaTask.status'), GatewayMediaTaskStatusSchema.options],
]

const orderFields = 'order_id product_id product_version product method_id amount_minor currency status payment_status grant_status expires_at checkout'
const orderProductVariants = at(api, 'Order.product').oneOf ?? []

/** 客户端已处理的字段。服务端增删字段时同步解码器，再改这里。 */
const fields: [string, string][] = [
  ['Order', orderFields],
  ['Orders.items.[]', orderFields],
  ['Order.product.0', 'kind tier period_months'],
  ['Order.product.1', 'kind space_quota_bytes period_months'],
  ['Order.product.2', 'kind credits'],
  ['Order.checkout', 'kind content expires_at'],
  ['Orders', 'items next_cursor'],
  ['ProcessingOrder', 'order_id'],
  ['CreateOrder', 'product_id product_version method_id'],
  ['Membership', 'tier starts_at ends_at next_grant_at addons'],
  ['Membership.addons.[]', 'product_id starts_at ends_at space_quota_bytes'],
  ['Plans', 'items next_cursor current_tier renewable_product_ids'],
  ['Plans.items.[].0', 'product_id version price_minor currency method_ids kind period_months tier features quotas'],
  ['Plans.items.[].0.quotas', 'monthly_credits concurrency space_quota_bytes'],
  ['Plans.items.[].1', 'product_id version price_minor currency method_ids kind period_months space_quota_bytes'],
  ['Plans.items.[].2', 'product_id version price_minor currency method_ids kind credits'],
  ['BillingTransactions', 'items next_cursor'],
  ['BillingTransactions.items.[]', 'transaction_id occurred_at type ref_id model provider usage delta balance_after'],
  ['BillingTransactions.items.[].usage.[]', 'metric quantity'],
  ['EstimateRequest', 'model task_kind usage spec'],
  ['Estimate', 'items total price_version expires_at spec'],
  ['Estimate.items.[]', 'metric quantity amount'],
]

const words = (text: string) => text.split(' ').sort()

describe('cloud OpenAPI consistency', () => {
  it.each(enumCases)('%s 与服务端枚举一致', (_label, schema, known) => {
    expect([...schema.enum ?? []].sort()).toEqual([...known].sort())
  })

  it('商品类型与服务端一致', () => {
    expect(planVariants.map(variant => variant.properties?.kind?.const).sort())
      .toEqual(PlanViewSchema.options.map(option => option.shape.kind.value).sort())
    expect(orderProductVariants.map(variant => variant.properties?.kind?.const).sort())
      .toEqual(PlanViewSchema.options.map(option => option.shape.kind.value).sort())
  })

  it.each(fields)('%s 的字段与客户端一致', (path, known) => {
    expect(Object.keys(at(api, path).properties ?? {}).sort()).toEqual(words(known))
  })

  it.each([['全部字段', true], ['仅必填字段', false]])('解码器接受%s的响应', (_label, full) => {
    const order = sample(at(api, 'Order'), full) as Record<string, unknown>
    expect(parseOrderViewFromWire(order).status).not.toBe('unknown')
    if (full) {
      for (const variant of orderProductVariants) {
        const product = parseOrderViewFromWire({ ...order, product: sample(variant, full) }).product
        expect(product).toBeDefined()
        expect(product?.kind).not.toBe('unknown')
      }
    }
    expect(() => parseOrderCheckoutFromWire(order, 0)).not.toThrow()
    expect(parseOrderPageFromWire(sample(at(api, 'Orders'), full)).items).toHaveLength(1)
    expect(() => parseProcessingOrderFromWire(sample(at(api, 'ProcessingOrder'), full))).not.toThrow()
    const membership = sample(at(api, 'Membership'), full)
    const page = sample(at(api, 'Plans'), full) as Record<string, unknown>
    const items = planVariants.map(variant => sample(variant, full))
    expect(parseMembershipAndPlansFromWire({ ...page, items }, membership).items).toHaveLength(planVariants.length)
    expect(parseTransactionPageFromWire(sample(at(api, 'BillingTransactions'), full)).items).toHaveLength(1)
    expect(() => parseCloudPriceEstimateFromWire(sample(at(api, 'Estimate'), full))).not.toThrow()
    expect(() => CloudErrorPayloadSchema.parse(sample(at(api, 'ApiError'), full))).not.toThrow()
    expect(() => CloudErrorPayloadSchema.parse(sample(at(gw, 'GatewayError'), full))).not.toThrow()
  })

  it('网关账务快照覆盖服务端的每种状态和用量', () => {
    const camel = (value: unknown): unknown => typeof value !== 'object' || value === null ? value
      : Object.fromEntries(Object.entries(value).map(([key, entry]) => [
        key.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase()), camel(entry),
      ]))
    expect(billingVariants.map(variant => variant.properties?.state?.const).sort())
      .toEqual(GatewayBillingSnapshotSchema.options.map(option => option.shape.state.value).sort())
    for (const variant of billingVariants) {
      const usage = variant.properties?.usage
      for (const choice of usage?.anyOf ?? [usage ?? {}]) {
        const wire = { ...sample(variant, true) as object, usage: sample(choice, true) }
        expect(() => GatewayBillingSnapshotSchema.parse(camel(wire))).not.toThrow()
      }
    }
  })
})
