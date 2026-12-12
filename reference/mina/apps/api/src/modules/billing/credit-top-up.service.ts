/**
 * Buying platform credits with money (docs/design/creative-market §4.3). An order is the payment
 * kernel's `credit_top_up` subject: the settled payment credits the account inside the settling
 * transaction, so the money and the credits commit together.
 */
import {
  CreateCreditTopUpSchema,
  CreditTopUpConfigSchema,
  SaveCreditTopUpConfigSchema,
  type CreateCreditTopUp,
  type CreditTopUpCatalog,
  type CreditTopUpConfig,
  type CreditTopUpConfigView,
  type CreditTopUpOrder,
  type SaveCreditTopUpConfig,
} from '@mina/contracts/modules/billing'
import type { PaymentCloseReason } from '@mina/contracts/modules/payments'
import { and, eq, gt, sql } from 'drizzle-orm'

import type { MinaDbClient, MinaDbTransaction } from '../../db/client'
import { accounts, billingTopUps } from '../../db/schema'
import { HttpError } from '../../lib/http/http-error'
import type { RealtimeBridge } from '../../lib/realtime/realtime-bridge'
import type { AuthActor } from '../accounts/auth-context'
import { assertOperator } from '../accounts/authorization'
import type { PaymentMethodsService } from '../payments/payment-methods.service'
import type { PaymentSubjectHandler } from '../payments/payment-subjects'
import type { StoredPayment } from '../payments/payments.repository'
import type { PaymentsService } from '../payments/payments.service'
import type { StoredSettingRow } from '../system-settings/system-settings.repository'
import { CachedSetting } from '../system-settings/cached-setting'
import { mutateBalanceInTransaction } from './billing.drizzle-repository'

export const CREDIT_TOP_UP_SUBJECT = 'credit_top_up'
export const CREDIT_TOP_UP_SETTING_KEY = 'billing.credit-top-up'
const REUSE_MIN_REMAINING_MS = 60_000
const ORDER_RATE = { limit: 20, windowMinutes: 10 }

type TopUpRow = typeof billingTopUps.$inferSelect

/** One hundred credits a yuan, with a small bonus on the larger packs. Administrators replace these. */
export const defaultCreditTopUpConfig = (): CreditTopUpConfig => ({
  enabled: true,
  packs: [
    { id: 'pack-10', amountMinor: 1_000, credits: 1_000, bonusCredits: 0 },
    { id: 'pack-30', amountMinor: 3_000, credits: 3_000, bonusCredits: 150 },
    { id: 'pack-68', amountMinor: 6_800, credits: 6_800, bonusCredits: 500 },
    { id: 'pack-128', amountMinor: 12_800, credits: 12_800, bonusCredits: 1_280 },
  ],
})

/** Whether an account sees credits and may buy them (creative market §4.1, decision Q1). */
export interface CreditsAccessReader {
  platformAiEnabled(): Promise<boolean>
  marketEnabled(): boolean
}

export interface CreditsAccess {
  /** Credits are shown: platform AI on, the market on, or a balance left to spend on membership. */
  visible: boolean
  /** Credits can be bought: platform AI or the market is on. */
  purchasable: boolean
  balance: number
}

const unavailable = () => new HttpError(404, 'CREDIT_TOP_UP_UNAVAILABLE', {
  fallbackMessage: 'Buying credits is not available right now.',
  messageKey: 'api_error_credit_top_up_unavailable',
})
const packNotFound = () => new HttpError(404, 'CREDIT_TOP_UP_PACK_NOT_FOUND', {
  fallbackMessage: 'This credit pack is no longer on sale.',
  messageKey: 'api_error_credit_top_up_pack_not_found',
})
const orderNotFound = () => new HttpError(404, 'CREDIT_TOP_UP_ORDER_NOT_FOUND', {
  fallbackMessage: 'Order not found.',
  messageKey: 'api_error_credit_top_up_order_not_found',
})
const methodUnavailable = () => new HttpError(409, 'PAYMENT_METHOD_UNAVAILABLE', {
  fallbackMessage: 'This payment method is not available right now.',
  messageKey: 'api_error_payment_method_unavailable',
})
const rateLimited = () => new HttpError(429, 'CREDIT_TOP_UP_RATE_LIMITED', {
  fallbackMessage: 'Too many orders in a short time. Wait a few minutes and try again.',
  messageKey: 'api_error_credit_top_up_rate_limited',
  params: { retryAfterSeconds: ORDER_RATE.windowMinutes * 60 },
})

/** `C` + UTC `yyyyMMddHHmmss` + 6 random digits. */
const newOrderNo = (now: number): string => {
  const stamp = new Date(now).toISOString().replace(/\D/g, '').slice(0, 14)
  return `C${stamp}${Array.from(crypto.getRandomValues(new Uint8Array(6)), byte => String(byte % 10)).join('')}`
}

export class CreditTopUpService implements PaymentSubjectHandler {
  readonly settings: CachedSetting<CreditTopUpConfig>

  constructor(
    private readonly db: MinaDbClient,
    private readonly payments: PaymentsService,
    private readonly methods: PaymentMethodsService,
    private readonly access: CreditsAccessReader,
    options: { bridge?: Pick<RealtimeBridge, 'publish' | 'subscribe'>; now?: () => number } = {},
  ) {
    this.settings = new CachedSetting(db, CREDIT_TOP_UP_SETTING_KEY, CreditTopUpConfigSchema, defaultCreditTopUpConfig,
      options.bridge ? { bridge: options.bridge } : {})
    this.#now = options.now ?? Date.now
  }

  readonly #now: () => number

  applyRows(rows: readonly StoredSettingRow[]): void { this.settings.applyRows(rows) }

  async creditsAccess(accountId: string): Promise<CreditsAccess> {
    const [row] = await this.db.select({ balance: accounts.creditBalance }).from(accounts).where(eq(accounts.id, accountId))
    const balance = Number(row?.balance ?? 0)
    const purchasable = this.access.marketEnabled() || await this.access.platformAiEnabled()
    return { visible: purchasable || balance > 0, purchasable, balance }
  }

  async catalog(accountId: string): Promise<CreditTopUpCatalog> {
    const [access, methods] = await Promise.all([this.creditsAccess(accountId), this.methods.checkoutMethods()])
    const config = this.settings.current()
    return { enabled: config.enabled && access.purchasable, packs: config.packs, methods, balance: access.balance }
  }

  async createOrder(actor: AuthActor, raw: CreateCreditTopUp): Promise<CreditTopUpOrder> {
    const input = CreateCreditTopUpSchema.parse(raw)
    const config = this.settings.current()
    if (!config.enabled || !(await this.creditsAccess(actor.accountId)).purchasable) throw unavailable()
    const pack = config.packs.find(item => item.id === input.packId)
    if (!pack) throw packNotFound()
    const method = (await this.methods.checkoutMethods()).some(item => item.id === input.methodId) ? await this.methods.find(input.methodId) : undefined
    if (!method) throw methodUnavailable()

    const opened = await this.db.transaction(async tx => {
      // Serializes this account's checkouts: one pending order at a time.
      await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, actor.accountId)).for('update')
      const [existing] = await tx.select().from(billingTopUps)
        .where(and(eq(billingTopUps.accountId, actor.accountId), eq(billingTopUps.status, 'pending'), sql`${billingTopUps.paymentId} is not null`)).for('update')
      if (existing) {
        const [payment] = await this.payments.findBySubjects(CREDIT_TOP_UP_SUBJECT, [existing.id])
        const reusable = existing.packId === pack.id && payment?.methodId === method.id && !payment.closeRequestedAt
          && payment.status === 'pending' && Date.parse(payment.expiresAt) - this.#now() > REUSE_MIN_REMAINING_MS
        if (reusable) return { order: existing, payment: undefined }
        await tx.update(billingTopUps).set({ status: 'cancelled', failedAt: new Date(), updatedAt: new Date() }).where(eq(billingTopUps.id, existing.id))
        await this.payments.requestClose(tx, { subjectType: CREDIT_TOP_UP_SUBJECT, subjectId: existing.id }, 'superseded')
      }
      const [recent] = await tx.select({ count: sql<number>`count(*)::int` }).from(billingTopUps)
        .where(and(eq(billingTopUps.accountId, actor.accountId), gt(billingTopUps.createdAt, sql`now() - ${ORDER_RATE.windowMinutes} * interval '1 minute'`)))
      if ((recent?.count ?? 0) >= ORDER_RATE.limit) throw rateLimited()
      const id = `topup_${crypto.randomUUID()}`
      await tx.insert(billingTopUps).values({
        id,
        orderNo: newOrderNo(this.#now()),
        accountId: actor.accountId,
        userId: actor.userId,
        provider: method.provider === 'alipay' || method.provider === 'wechat_pay' ? method.provider : 'manual',
        status: 'pending',
        creditAmount: String(pack.credits + pack.bonusCredits),
        bonusCredits: String(pack.bonusCredits),
        paymentAmount: String(pack.amountMinor / 100),
        paymentCurrency: 'CNY',
        idempotencyKey: id,
        packId: pack.id,
      })
      const payment = await this.payments.insert(tx, {
        accountId: actor.accountId,
        subjectType: CREDIT_TOP_UP_SUBJECT,
        subjectId: id,
        method,
        amountMinor: pack.amountMinor,
        currency: 'CNY',
        description: `积分充值 · ${pack.credits + pack.bonusCredits}`,
      })
      const [linked] = await tx.update(billingTopUps).set({ paymentId: payment.id, expiresAt: new Date(payment.expiresAt) })
        .where(eq(billingTopUps.id, id)).returning()
      return { order: linked!, payment }
    })
    // The provider is called after the commit: no row lock is held across the network.
    if (opened.payment) await this.payments.start(opened.payment)
    return this.#view(await this.#require(actor.accountId, opened.order.id))
  }

  async order(accountId: string, orderId: string, sync: boolean): Promise<CreditTopUpOrder> {
    const order = await this.#require(accountId, orderId)
    if (sync && order.status === 'pending' && order.paymentId) {
      await this.payments.sync(order.paymentId)
      return this.#view(await this.#require(accountId, orderId))
    }
    return this.#view(order)
  }

  async cancelOrder(accountId: string, orderId: string): Promise<CreditTopUpOrder> {
    await this.db.transaction(async tx => {
      const [order] = await tx.update(billingTopUps).set({ status: 'cancelled', failedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(billingTopUps.id, orderId), eq(billingTopUps.accountId, accountId), eq(billingTopUps.status, 'pending'))).returning()
      if (order) await this.payments.requestClose(tx, { subjectType: CREDIT_TOP_UP_SUBJECT, subjectId: order.id }, 'cancelled')
    })
    return this.#view(await this.#require(accountId, orderId))
  }

  async configView(actor: AuthActor): Promise<CreditTopUpConfigView> {
    assertOperator(actor)
    return this.settings.view()
  }

  async saveConfig(actor: AuthActor, raw: SaveCreditTopUpConfig): Promise<CreditTopUpConfigView> {
    assertOperator(actor)
    const input = SaveCreditTopUpConfigSchema.parse(raw)
    return this.settings.save(actor.userId, input.config, input.expectedRevision, 'credit_top_up.update')
  }

  // Payment subject

  async paid(tx: MinaDbTransaction, payment: StoredPayment): Promise<void> {
    const [order] = await tx.select().from(billingTopUps).where(eq(billingTopUps.id, payment.subjectId)).for('update')
    if (!order || order.status === 'succeeded') return
    const timestamp = payment.paidAt ?? new Date(this.#now()).toISOString()
    // A late payment of a superseded or expired order is still honoured: the money arrived.
    await mutateBalanceInTransaction(tx, {
      id: `btx_${crypto.randomUUID()}`,
      accountId: order.accountId,
      amount: Number(order.creditAmount),
      currency: 'credit',
      description: `积分充值 ${order.orderNo ?? order.id}`,
      idempotencyKey: `top_up:${order.id}`,
      sourceType: 'top_up',
      sourceId: order.id,
      type: 'top_up',
      externalProvider: order.provider,
      externalReference: payment.tradeNo,
      metadata: { orderNo: order.orderNo, packId: order.packId, bonusCredits: Number(order.bonusCredits) },
      timestamp,
    })
    await tx.update(billingTopUps).set({
      status: 'succeeded', paymentId: payment.id, externalOrderId: payment.tradeNo,
      externalPaymentId: payment.providerTradeId ?? null, completedAt: new Date(timestamp), failedAt: null, updatedAt: new Date(),
    }).where(eq(billingTopUps.id, order.id))
  }

  async closed(tx: MinaDbTransaction, payment: StoredPayment, reason: PaymentCloseReason | 'refunded' | 'failed'): Promise<void> {
    const status = reason === 'expired' ? 'expired' : reason === 'failed' ? 'failed' : 'cancelled'
    await tx.update(billingTopUps).set({ status, failedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(billingTopUps.id, payment.subjectId), eq(billingTopUps.status, 'pending')))
  }

  async #require(accountId: string, orderId: string): Promise<TopUpRow> {
    const [order] = await this.db.select().from(billingTopUps).where(and(eq(billingTopUps.id, orderId), eq(billingTopUps.accountId, accountId)))
    if (!order) throw orderNotFound()
    return order
  }

  async #view(order: TopUpRow): Promise<CreditTopUpOrder> {
    const payments = await this.payments.findBySubjects(CREDIT_TOP_UP_SUBJECT, [order.id])
    const payment = payments.find(item => item.id === order.paymentId) ?? payments[0]
    const methodName = payment ? (await this.methods.find(payment.methodId))?.name ?? payment.provider : undefined
    const bonus = Number(order.bonusCredits)
    return {
      id: order.id,
      orderNo: order.orderNo ?? order.id,
      ...(order.packId ? { packId: order.packId } : {}),
      amountMinor: Math.round(Number(order.paymentAmount) * 100),
      credits: Number(order.creditAmount) - bonus,
      bonusCredits: bonus,
      status: order.status,
      createdAt: order.createdAt.toISOString(),
      ...(order.expiresAt ? { expiresAt: order.expiresAt.toISOString() } : {}),
      ...(order.completedAt ? { completedAt: order.completedAt.toISOString() } : {}),
      ...(payment && methodName ? { payment: {
        id: payment.id,
        tradeNo: payment.tradeNo,
        status: payment.status,
        provider: payment.provider,
        methodName,
        ...(payment.checkout && order.status === 'pending' && payment.status === 'pending' && !payment.closeRequestedAt ? { checkout: payment.checkout } : {}),
      } } : {}),
    }
  }
}
