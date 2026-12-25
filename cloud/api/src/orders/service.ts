import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { topUpOrders } from '../billing/top-ups.ts'
import { summarizeOrderProduct, type commerceSchemas, type Order, type orderQuery, type Plan } from '../contracts/commerce.ts'
import type { CloudDatabase } from '../db/client.ts'
import { encodeCursor, parseCursor } from '../db/cursor.ts'
import { admitMembershipOrder, membershipOrders } from '../growth/orders.ts'
import { productForOrder } from '../growth/products.ts'
import { executeOnce, OpsError } from '../ops/commands.ts'
import { PaymentCheckouts, type PaymentSubject, type PaymentView } from '../payments/checkout.ts'
import type { PaymentMethods } from '../payments/methods.ts'
import type { PaymentSettlement } from '../payments/settlement.ts'
import { utc, type StoredOrder } from './store.ts'
import { stores } from './subjects.ts'

const DEFAULT_TTL_MS = 15 * 60_000
const subjects = { membership: 'membership_order', space_addon: 'membership_order', credit_top_up: 'credit_top_up' } as const
/** Shown in the payer's app. */
const descriptions = { membership: 'Hua 会员', space_addon: 'Hua 云空间容量包', credit_top_up: 'Hua 额度充值' }

function view(order: StoredOrder, payment: PaymentView | undefined): Order {
  if (!payment) throw new Error('Missing order payment')
  const expires_at = new Date(order.expiresAt).toISOString()
  return {
    order_id: order.id, product_id: order.product.product_id, product_version: order.product.version,
    product: summarizeOrderProduct(order.product),
    method_id: payment.provider, amount_minor: order.amountMinor, currency: order.product.currency,
    status: order.status, payment_status: payment.status, grant_status: order.grantStatus, expires_at,
    ...(order.status === 'pending' && payment.content && {
      checkout: { kind: 'qr' as const, content: payment.content, expires_at },
    }),
  }
}

type CreateOrder = z.infer<typeof commerceSchemas.CreateOrder>

/** Creates, cancels and reads orders. `PaymentSettlement` decides whether they are paid or closed. */
export class Orders {
  readonly #db: CloudDatabase
  readonly #methods: Pick<PaymentMethods, 'current' | 'open'>
  readonly #payments: PaymentCheckouts
  readonly #ttlMs: number

  constructor(
    db: CloudDatabase, methods: Pick<PaymentMethods, 'current' | 'open'>, settlement: Pick<PaymentSettlement, 'apply'>,
    { ttlMs = DEFAULT_TTL_MS } = {},
  ) {
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) throw new RangeError('ttlMs must be a positive safe integer')
    this.#db = db
    this.#methods = methods
    this.#payments = new PaymentCheckouts(
      db, methods, (tx, subject, id) => stores[subject].close(tx, id), (id, trade) => settlement.apply(id, trade, 'request'),
    )
    this.#ttlMs = ttlMs
  }

  /**
   * Repeating the key returns the original order and continues a creation that was interrupted.
   * Returns only the order ID while the provider's answer is unknown.
   */
  async create(accountId: string, key: string | undefined, request: CreateOrder): Promise<Order | { order_id: string }> {
    let attempt: Awaited<ReturnType<PaymentCheckouts['insert']>> | undefined
    const id = await this.#db.transaction(tx => executeOnce(
      tx, { subjectId: accountId, operation: 'createOrder', key, request }, async digests => {
        const product: Plan = await productForOrder(tx, request.product_id, request.product_version)
        if (!product.method_ids.includes(request.method_id)) throw new OpsError('HUA_API_BAD_REQUEST', 'method_id')
        const methodId = await this.#methods.current(tx, request.method_id)
        if (product.kind === 'membership') await admitMembershipOrder(tx, accountId, product)
        const [clock] = await tx.execute<{ expires: string }>(sql`
          SELECT ${utc(sql`(clock_timestamp() + ${this.#ttlMs} * interval '1 millisecond')`)} AS expires`)
        if (!clock) throw new Error('Missing database clock')

        const orderId = uuidv7()
        const subject: PaymentSubject = subjects[product.kind]
        await stores[subject].insert(tx, { id: orderId, accountId, product, digests, expiresAt: clock.expires })
        attempt = await this.#payments.insert(tx, {
          accountId, subject, subjectId: orderId, methodId, provider: request.method_id,
          amountMinor: product.price_minor, currency: product.currency,
          description: descriptions[product.kind], expiresAt: clock.expires,
        })
        return orderId
      }))
    if (attempt) await this.#payments.start(attempt)
    else await this.#payments.resume(id)

    const { order, payment } = await this.#read(accountId, id)
    return order.status === 'pending' && payment?.creating ? { order_id: id } : view(order, payment)
  }

  /**
   * Requests closure of an unpaid order and returns its current state. A payment that arrives before
   * the provider confirms the closure still wins. A paid or closed order is returned unchanged.
   */
  async cancel(accountId: string, key: string | undefined, orderId: string): Promise<Order> {
    const order_id = orderId.toLowerCase()
    await this.#db.transaction(tx => executeOnce(
      tx, { subjectId: accountId, operation: 'cancelOrder', key, request: { order_id } }, async () => {
        const store = await membershipOrders.find(tx, accountId, order_id) ? membershipOrders
          : await topUpOrders.find(tx, accountId, order_id) ? topUpOrders : undefined
        if (!store) throw new OpsError('HUA_ORDER_NOT_FOUND')
        if (await this.#payments.requestClose(tx, order_id)) await store.requestCancel(tx, order_id)
        return order_id
      }))
    return this.get(accountId, order_id)
  }

  /** Unknown and foreign orders are indistinguishable to the caller. Never contacts the provider. */
  async get(accountId: string, id: string): Promise<Order> {
    const { order, payment } = await this.#read(accountId, id)
    return view(order, payment)
  }

  async list(accountId: string, query: z.infer<typeof orderQuery>): Promise<z.infer<typeof commerceSchemas.Orders>> {
    const limit = Math.min(Number(query.limit ?? 20), 100)
    const page = { after: query.cursor ? parseCursor(query.cursor) : undefined, status: query.status, limit: limit + 1 }
    return this.#snapshot(async tx => {
      const rows = [
        ...await membershipOrders.list(tx, accountId, page),
        ...await topUpOrders.list(tx, accountId, page),
      ].sort((a, b) => a.createdAt === b.createdAt ? (a.id < b.id ? 1 : -1) : a.createdAt < b.createdAt ? 1 : -1)
      const orders = rows.slice(0, limit)
      const payments = await this.#payments.forOrders(tx, orders.map(order => order.id))
      const last = orders.at(-1)
      return {
        items: orders.map(order => view(order, payments.get(order.id))),
        next_cursor: rows.length > limit && last ? encodeCursor(last.createdAt, last.id) : null,
      }
    })
  }

  #read(accountId: string, id: string) {
    return this.#snapshot(async tx => {
      const order = await membershipOrders.find(tx, accountId, id) ?? await topUpOrders.find(tx, accountId, id)
      if (!order) throw new OpsError('HUA_ORDER_NOT_FOUND')
      return { order, payment: (await this.#payments.forOrders(tx, [order.id])).get(order.id) }
    })
  }

  /** One snapshot for order and payment, so a concurrent settlement never shows half of its result. */
  #snapshot<T>(read: (tx: Pick<CloudDatabase, 'execute'>) => Promise<T>) {
    return this.#db.transaction(read, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  }
}
