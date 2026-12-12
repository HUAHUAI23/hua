/**
 * Selling memberships (docs/design/payments): the catalogue a member chooses from, checkout,
 * orders, trials, and fulfilment. Orders are the payment kernel's `membership_order` subject: a
 * settled payment hands its order here inside the settling transaction.
 */
import {
  AdminMembershipOrderListQuerySchema,
  CreateMembershipOrderSchema,
  MembershipOrderListQuerySchema,
  type AccountMembershipCatalog,
  type AdminMembershipOrder,
  type AdminMembershipOrderListQuery,
  type AdminMembershipOrderListResponse,
  type CreateMembershipOrder,
  type MembershipOrder,
  type MembershipOrderListQuery,
  type MembershipOrderListResponse,
} from '@mina/contracts/modules/growth'
import type { PaymentCloseReason } from '@mina/contracts/modules/payments'
import { and, asc, desc, eq, gt, ilike, inArray, lt, or, sql, type SQL } from 'drizzle-orm'

import type { MinaDbClient, MinaDbTransaction } from '../../db/client'
import { payments as paymentRows, paymentMethods, membershipOrders, membershipPeriods, membershipPlans, membershipTiers, users } from '../../db/schema'
import { HttpError } from '../../lib/http/http-error'
import { appLogger, type AppLogger } from '../../lib/logger/logger'
import type { AuthActor } from '../accounts/auth-context'
import { assertOperator } from '../accounts/authorization'
import type { PaymentMethodsService } from '../payments/payment-methods.service'
import type { PaymentSubjectHandler } from '../payments/payment-subjects'
import type { StoredPayment } from '../payments/payments.repository'
import type { PaymentsService } from '../payments/payments.service'
import type { GrowthSettingsService } from './growth-settings.service'
import { isActive, planPurchase } from './membership-entitlement'
import { grantPeriod, lockMembership, readMembership } from './membership-periods'
import { PLATFORM_STORAGE_QUOTA_BYTES } from '../storage/storage-entitlement'
import { InsufficientCreditsError } from '../billing/billing.repository'
import { mutateBalanceInTransaction } from '../billing/billing.drizzle-repository'
import type { CreditsAccess } from '../billing/credit-top-up.service'

export const MEMBERSHIP_ORDER_SUBJECT = 'membership_order'
const DAY_MS = 86_400_000
/** An open order is handed back to a repeated checkout while its code has at least this long left. */
const REUSE_MIN_REMAINING_MS = 60_000
/** A checkout still asking the provider for its code is handed back rather than replaced. */
const REUSE_CREATING_MS = 30_000
/** Each new order asks the provider for a code: bound how many one account can open. */
const ORDER_RATE = { limit: 20, windowMinutes: 10 }
/** Serializes switching growth on (exclusive) with sign-ups granting trials (shared). */
const TRIAL_START_LOCK = 0x6d696e61_7472

type OrderRow = typeof membershipOrders.$inferSelect

const unavailable = () => new HttpError(404, 'GROWTH_DISABLED', { fallbackMessage: 'Membership is not available.', messageKey: 'api_error_not_found' })
const planNotFound = () => new HttpError(404, 'MEMBERSHIP_PLAN_NOT_FOUND', {
  fallbackMessage: 'This membership plan is no longer on sale.',
  messageKey: 'api_error_membership_plan_not_found',
})
const orderNotFound = () => new HttpError(404, 'MEMBERSHIP_ORDER_NOT_FOUND', {
  fallbackMessage: 'Order not found.',
  messageKey: 'api_error_membership_order_not_found',
})
const methodUnavailable = () => new HttpError(409, 'PAYMENT_METHOD_UNAVAILABLE', {
  fallbackMessage: 'This payment method is not available right now.',
  messageKey: 'api_error_payment_method_unavailable',
})
const rateLimited = () => new HttpError(429, 'MEMBERSHIP_ORDER_RATE_LIMITED', {
  fallbackMessage: 'Too many orders in a short time. Wait a few minutes and try again.',
  messageKey: 'api_error_membership_order_rate_limited',
  params: { retryAfterSeconds: ORDER_RATE.windowMinutes * 60 },
})
const creditsUnavailable = () => new HttpError(409, 'MEMBERSHIP_CREDITS_UNAVAILABLE', {
  fallbackMessage: 'This plan cannot be bought with credits.',
  messageKey: 'api_error_membership_credits_unavailable',
})
const insufficientCredits = () => new HttpError(402, 'CREDITS_INSUFFICIENT', {
  fallbackMessage: 'Not enough credits. Top up and try again.',
  messageKey: 'api_error_credits_insufficient',
})
const permanent = () => new HttpError(409, 'MEMBERSHIP_PLAN_PERMANENT', {
  fallbackMessage: 'Your membership of this tier is permanent; there is nothing to buy.',
  messageKey: 'api_error_membership_plan_permanent',
})

/** `M` + UTC `yyyyMMddHHmmss` + 6 random digits: what a buyer reads to support. */
const newOrderNo = (now: number): string => {
  const stamp = new Date(now).toISOString().replace(/\D/g, '').slice(0, 14)
  return `M${stamp}${Array.from(crypto.getRandomValues(new Uint8Array(6)), byte => String(byte % 10)).join('')}`
}

const encodeCursor = (row: { createdAt: Date; id: string }) => Buffer.from(JSON.stringify([row.createdAt.toISOString(), row.id])).toString('base64url')
const decodeCursor = (cursor: string | undefined): { createdAt: Date; id: string } | undefined => {
  if (!cursor) return undefined
  try {
    const [createdAt, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as [string, string]
    const date = new Date(createdAt)
    return Number.isNaN(date.getTime()) || typeof id !== 'string' ? undefined : { createdAt: date, id }
  } catch {
    return undefined
  }
}
const before = (cursor: { createdAt: Date; id: string } | undefined): SQL | undefined => cursor
  ? or(lt(membershipOrders.createdAt, cursor.createdAt), and(eq(membershipOrders.createdAt, cursor.createdAt), lt(membershipOrders.id, cursor.id)))
  : undefined

/** An order whose number or tier name contains `q`; `%` and `_` in it match only themselves. */
const matching = (q: string | undefined): SQL | undefined => {
  if (!q) return undefined
  const pattern = `%${q.replace(/[\\%_]/g, match => `\\${match}`)}%`
  return or(ilike(membershipOrders.orderNo, pattern), ilike(membershipOrders.tierName, pattern))
}

export class MembershipCommerceService implements PaymentSubjectHandler {
  constructor(
    private readonly db: MinaDbClient,
    private readonly payments: PaymentsService,
    private readonly methods: PaymentMethodsService,
    private readonly settings: GrowthSettingsService,
    private readonly options: {
      ensureDefaultTier: () => Promise<void>
      /** Drops a replica's cached "out of allowance" mark once the membership changed. */
      forget: (accountId: string) => void
      logger?: Pick<AppLogger, 'info' | 'warn' | 'error'>
      now?: () => number
      /** What a tier without its own storage space gives. */
      platformStorageQuotaBytes?: number
      /** Whether the account sees credits; credit payment is offered only then. */
      creditsAccess?: (accountId: string) => Promise<CreditsAccess>
    },
  ) {}

  /** The tiers on sale, what buying each plan would do, and how one can pay. */
  async catalog(accountId: string): Promise<AccountMembershipCatalog> {
    this.#assertOpen()
    const [rows, methods, state, credits] = await Promise.all([
      this.db.select({ tier: membershipTiers, plan: membershipPlans }).from(membershipPlans)
        .innerJoin(membershipTiers, eq(membershipTiers.id, membershipPlans.tierId))
        .where(eq(membershipPlans.enabled, true))
        .orderBy(asc(membershipTiers.rank), asc(membershipTiers.createdAt), asc(membershipPlans.durationDays)),
      this.methods.checkoutMethods(),
      readMembership(this.db, accountId),
      this.options.creditsAccess?.(accountId),
    ])
    const now = new Date(this.#now())
    const current = state && isActive(state.current, now) ? state.current.tierId : null
    const tiers = new Map<string, AccountMembershipCatalog['tiers'][number]>()
    for (const { tier, plan } of rows) {
      const entry = tiers.get(tier.id) ?? {
        id: tier.id,
        name: tier.name,
        ...(tier.description ? { description: tier.description } : {}),
        highlights: tier.highlights,
        limits: { windowHours: tier.windowHours, imageLimit: tier.imageLimit, videoLimit: tier.videoLimit, tokenLimit: tier.tokenLimit },
        storageQuotaBytes: tier.storageQuotaBytes === null ? this.options.platformStorageQuotaBytes ?? PLATFORM_STORAGE_QUOTA_BYTES : Number(tier.storageQuotaBytes),
        current: tier.id === current,
        plans: [],
      }
      const outcome = state ? planPurchase(now, state.current, state.periods, { tierId: tier.id, durationDays: plan.durationDays, priceMinor: plan.priceMinor }) : undefined
      entry.plans.push({
        id: plan.id,
        durationDays: plan.durationDays,
        priceMinor: plan.priceMinor,
        listPriceMinor: plan.listPriceMinor,
        currency: plan.currency,
        creditPrice: plan.creditPrice === null ? null : Number(plan.creditPrice),
        ...(outcome ? { outcome: {
          kind: outcome.kind,
          startsAt: outcome.startsAt.toISOString(),
          endsAt: outcome.endsAt.toISOString(),
          carriedDays: outcome.carriedDays,
        } } : {}),
      })
      tiers.set(tier.id, entry)
    }
    return { tiers: [...tiers.values()], methods, ...(credits ? { credits: { enabled: credits.visible, balance: credits.balance } } : {}) }
  }

  /**
   * Opens an order and its payment code. One pending order per account: a repeated checkout of
   * the same plan and method gets the open order back; anything else supersedes it.
   */
  async createOrder(actor: AuthActor, raw: CreateMembershipOrder): Promise<MembershipOrder> {
    this.#assertOpen()
    const input = CreateMembershipOrderSchema.parse(raw)
    const [planRow] = await this.db.select({ plan: membershipPlans, tier: membershipTiers }).from(membershipPlans)
      .innerJoin(membershipTiers, eq(membershipTiers.id, membershipPlans.tierId))
      .where(and(eq(membershipPlans.id, input.planId), eq(membershipPlans.enabled, true)))
    if (!planRow) throw planNotFound()
    if (input.payWith === 'credits') return this.#payWithCredits(actor, planRow)
    const methodId = input.methodId ?? ''
    const method = (await this.methods.checkoutMethods()).some(item => item.id === methodId) ? await this.methods.find(methodId) : undefined
    if (!method) throw methodUnavailable()
    const { plan, tier } = planRow

    const opened = await this.db.transaction(async tx => {
      const state = await lockMembership(tx, actor.accountId)
      if (!state) throw orderNotFound()
      const [existing] = await tx.select().from(membershipOrders)
        .where(and(eq(membershipOrders.accountId, actor.accountId), eq(membershipOrders.status, 'pending'))).for('update')
      if (existing) {
        const [payment] = existing.paymentId ? await this.payments.findBySubjects(MEMBERSHIP_ORDER_SUBJECT, [existing.id]) : []
        const now = this.#now()
        // A code being withdrawn (a failed start, a cancel) is never handed back.
        const reusable = existing.planId === plan.id && payment?.methodId === method.id && !payment.closeRequestedAt && (
          (payment.status === 'pending' && Date.parse(payment.expiresAt) - now > REUSE_MIN_REMAINING_MS)
          || (payment.status === 'creating' && now - Date.parse(payment.createdAt) < REUSE_CREATING_MS))
        if (reusable) return { order: existing, payment: undefined }
        await tx.update(membershipOrders).set({ status: 'cancelled', closedAt: new Date(), updatedAt: new Date() }).where(eq(membershipOrders.id, existing.id))
        await this.payments.requestClose(tx, { subjectType: MEMBERSHIP_ORDER_SUBJECT, subjectId: existing.id }, 'superseded')
      }
      if (!planPurchase(new Date(this.#now()), state.current, state.periods, { tierId: tier.id, durationDays: plan.durationDays, priceMinor: plan.priceMinor })) throw permanent()
      const [recent] = await tx.select({ count: sql<number>`count(*)::int` }).from(membershipOrders)
        .where(and(eq(membershipOrders.accountId, actor.accountId), gt(membershipOrders.createdAt, sql`now() - ${ORDER_RATE.windowMinutes} * interval '1 minute'`)))
      if ((recent?.count ?? 0) >= ORDER_RATE.limit) throw rateLimited()
      const id = `mord_${crypto.randomUUID()}`
      const [order] = await tx.insert(membershipOrders).values({
        id,
        orderNo: newOrderNo(this.#now()),
        accountId: actor.accountId,
        userId: actor.userId,
        planId: plan.id,
        tierId: tier.id,
        tierName: tier.name,
        durationDays: plan.durationDays,
        amountMinor: plan.priceMinor,
        currency: plan.currency,
        status: 'pending',
        expiresAt: new Date(this.#now()),
      }).returning()
      const payment = await this.payments.insert(tx, {
        accountId: actor.accountId,
        subjectType: MEMBERSHIP_ORDER_SUBJECT,
        subjectId: id,
        method,
        amountMinor: plan.priceMinor,
        currency: plan.currency,
        description: `会员 · ${tier.name} · ${plan.durationDays} 天`,
      })
      const [linked] = await tx.update(membershipOrders).set({ paymentId: payment.id, expiresAt: new Date(payment.expiresAt) })
        .where(eq(membershipOrders.id, order!.id)).returning()
      return { order: linked!, payment }
    })
    // The provider is called after the commit: no row lock is held across the network.
    if (opened.payment) await this.payments.start(opened.payment)
    return this.#orderView(await this.#requireOrder(actor.accountId, opened.order.id))
  }

  /** An order and its payment; `sync` asks the provider now (throttled), for the payer's polling. */
  async order(accountId: string, orderId: string, sync: boolean): Promise<MembershipOrder> {
    const order = await this.#requireOrder(accountId, orderId)
    if (sync && order.status === 'pending' && order.paymentId) {
      await this.payments.sync(order.paymentId)
      return this.#orderView(await this.#requireOrder(accountId, orderId))
    }
    return this.#orderView(order)
  }

  /** The buyer gave up: the order closes now; the code is withdrawn at the provider shortly. */
  async cancelOrder(accountId: string, orderId: string): Promise<MembershipOrder> {
    await this.db.transaction(async tx => {
      const [order] = await tx.update(membershipOrders).set({ status: 'cancelled', closedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(membershipOrders.id, orderId), eq(membershipOrders.accountId, accountId), eq(membershipOrders.status, 'pending'))).returning()
      if (order) await this.payments.requestClose(tx, { subjectType: MEMBERSHIP_ORDER_SUBJECT, subjectId: order.id }, 'cancelled')
    })
    return this.#orderView(await this.#requireOrder(accountId, orderId))
  }

  async orders(accountId: string, raw: MembershipOrderListQuery): Promise<MembershipOrderListResponse> {
    const query = MembershipOrderListQuerySchema.parse(raw)
    const rows = await this.db.select().from(membershipOrders)
      .where(and(
        eq(membershipOrders.accountId, accountId),
        query.status ? eq(membershipOrders.status, query.status) : undefined,
        matching(query.q),
        before(decodeCursor(query.cursor)),
      ))
      .orderBy(desc(membershipOrders.createdAt), desc(membershipOrders.id)).limit(query.limit + 1)
    const page = rows.slice(0, query.limit)
    return {
      items: await this.#orderViews(page),
      ...(rows.length > query.limit ? { nextCursor: encodeCursor(page.at(-1)!) } : {}),
    }
  }

  async adminOrders(actor: AuthActor, raw: AdminMembershipOrderListQuery): Promise<AdminMembershipOrderListResponse> {
    assertOperator(actor)
    const query = AdminMembershipOrderListQuerySchema.parse(raw)
    const rows = await this.db.select({ order: membershipOrders, user: users }).from(membershipOrders)
      .innerJoin(users, eq(users.id, membershipOrders.userId))
      .where(and(
        query.status ? eq(membershipOrders.status, query.status) : undefined,
        query.userId ? eq(membershipOrders.userId, query.userId) : undefined,
        query.from ? sql`${membershipOrders.createdAt} >= ${query.from}::date::timestamp at time zone 'UTC'` : undefined,
        query.to ? sql`${membershipOrders.createdAt} < (${query.to}::date + 1)::timestamp at time zone 'UTC'` : undefined,
        query.environment ? sql`exists (select 1 from ${paymentRows} p join ${paymentMethods} m on m.id = p.method_id where p.id = ${membershipOrders.paymentId} and m.environment = ${query.environment})` : undefined,
        matching(query.q),
        before(decodeCursor(query.cursor)),
      ))
      .orderBy(desc(membershipOrders.createdAt), desc(membershipOrders.id)).limit(query.limit + 1)
    const page = rows.slice(0, query.limit)
    const views = await this.#orderViews(page.map(row => row.order))
    return {
      items: views.map((view, index): AdminMembershipOrder => {
        const { order, user } = page[index]!
        return { ...view, account: { id: order.accountId, userId: user.id, name: user.displayName ?? user.username ?? user.email ?? user.phone ?? user.id } }
      }),
      ...(rows.length > query.limit ? { nextCursor: encodeCursor(page.at(-1)!.order) } : {}),
    }
  }

  async adminCancel(actor: AuthActor, orderId: string): Promise<AdminMembershipOrder> {
    assertOperator(actor)
    const [row] = await this.db.select({ accountId: membershipOrders.accountId }).from(membershipOrders).where(eq(membershipOrders.id, orderId))
    if (!row) throw orderNotFound()
    await this.cancelOrder(row.accountId, orderId)
    return this.adminOrder(actor, orderId)
  }

  async adminOrder(actor: AuthActor, orderId: string): Promise<AdminMembershipOrder> {
    assertOperator(actor)
    const [row] = await this.db.select({ order: membershipOrders, user: users }).from(membershipOrders)
      .innerJoin(users, eq(users.id, membershipOrders.userId)).where(eq(membershipOrders.id, orderId))
    if (!row) throw orderNotFound()
    const [view] = await this.#orderViews([row.order])
    return { ...view!, account: { id: row.order.accountId, userId: row.user.id, name: row.user.displayName ?? row.user.username ?? row.user.email ?? row.user.phone ?? row.user.id } }
  }

  /**
   * A new account's trial, at registration, while growth and trials are on. Never fails sign-up.
   * An account that signs up while growth is off gets its trial when growth is switched on.
   */
  async grantTrial(accountId: string): Promise<void> {
    const { trial } = this.settings.membershipAccess()
    if (!trial.enabled) return
    try {
      await this.options.ensureDefaultTier()
      await this.db.transaction(async tx => {
        // Growth may be switching on right now: wait for that to commit, then read the switch as stored,
        // so this account is started either here or by the switch, never by neither.
        await tx.execute(sql`select pg_advisory_xact_lock_shared(${TRIAL_START_LOCK}::bigint)`)
        if (!(await this.settings.enabledIn(tx))) return
        const state = await lockMembership(tx, accountId)
        const now = new Date(this.#now())
        if (!state || isActive(state.current, now)) return
        const [tried] = await tx.select({ id: membershipPeriods.id }).from(membershipPeriods)
          .where(and(eq(membershipPeriods.accountId, accountId), eq(membershipPeriods.source, 'trial'))).limit(1)
        if (tried) return
        const [tier] = await tx.select({ id: membershipTiers.id, name: membershipTiers.name }).from(membershipTiers)
          .where(trial.tierId ? eq(membershipTiers.id, trial.tierId) : eq(membershipTiers.isDefault, true)).limit(1)
        if (!tier) return
        await grantPeriod(tx, { accountId, tierId: tier.id, tierName: tier.name, source: 'trial', startsAt: now,
          endsAt: new Date(now.getTime() + trial.days * DAY_MS), supersede: false })
      })
    } catch (error) {
      this.#logger.error({ error, accountId }, 'Granting the membership trial failed.')
    }
  }

  /**
   * Growth is being switched on (inside that transaction): every account without a membership that
   * never had a trial starts one now, however long ago it signed up. Accounts with a live membership
   * keep it untouched. Returns how many trials started.
   */
  async startTrials(tx: MinaDbTransaction): Promise<number> {
    const { trial } = this.settings.membershipAccess()
    if (!trial.enabled) return 0
    await this.options.ensureDefaultTier()
    await tx.execute(sql`select pg_advisory_xact_lock(${TRIAL_START_LOCK}::bigint)`)
    const now = new Date(this.#now()).toISOString()
    const tier = trial.tierId ? sql`t.id = ${trial.tierId}` : sql`t.is_default`
    // Lock the accounts first: one bought or assigned meanwhile is re-checked and skipped, not overwritten.
    const started = await tx.execute<{ account_id: string }>(sql`
      with tier as (select t.id, t.name from membership_tiers t where ${tier} limit 1),
      eligible as (
        select a.id from accounts a
        where a.deleted_at is null and (a.membership_tier_id is null or a.membership_expires_at <= ${now}::timestamptz)
          and not exists (select 1 from membership_periods p where p.account_id = a.id and p.source = 'trial')
        for update of a
      ),
      granted as (
        insert into membership_periods (id, account_id, tier_id, tier_name, source, starts_at, ends_at)
        select 'mper_' || gen_random_uuid(), e.id, tier.id, tier.name, 'trial', ${now}::timestamptz,
          ${now}::timestamptz + make_interval(days => ${trial.days}::int)
        from eligible e cross join tier
        on conflict (account_id) where source = 'trial' do nothing
        returning account_id, tier_id, ends_at
      )
      update accounts a set membership_tier_id = g.tier_id, membership_expires_at = g.ends_at, membership_source = 'trial', updated_at = now()
      from granted g where a.id = g.account_id
      returning a.id as account_id`)
    for (const row of started) this.options.forget(row.account_id)
    this.#logger.info({ count: started.length, days: trial.days }, 'Growth switched on: trials started for existing accounts.')
    return started.length
  }

  // Payment subject

  async paid(tx: MinaDbTransaction, payment: StoredPayment): Promise<void> {
    const [order] = await tx.select().from(membershipOrders).where(eq(membershipOrders.id, payment.subjectId)).for('update')
    if (!order || order.status === 'paid') return
    await this.#fulfil(tx, order, payment.paidAt ? new Date(payment.paidAt) : new Date(this.#now()), payment.id)
  }

  /**
   * Credits pay for the order in its own transaction: the debit, the order and the membership
   * period commit together, so a failure leaves neither the credits spent nor the period granted.
   */
  async #payWithCredits(actor: AuthActor, row: { plan: typeof membershipPlans.$inferSelect; tier: typeof membershipTiers.$inferSelect }): Promise<MembershipOrder> {
    const { plan, tier } = row
    if (plan.creditPrice === null) throw creditsUnavailable()
    const access = await this.options.creditsAccess?.(actor.accountId)
    if (!access?.visible) throw creditsUnavailable()
    const creditPrice = Number(plan.creditPrice)
    const orderId = await this.db.transaction(async tx => {
      const state = await lockMembership(tx, actor.accountId)
      if (!state) throw orderNotFound()
      if (!planPurchase(new Date(this.#now()), state.current, state.periods, { tierId: tier.id, durationDays: plan.durationDays, priceMinor: plan.priceMinor })) throw permanent()
      const id = `mord_${crypto.randomUUID()}`
      const now = new Date(this.#now())
      const [order] = await tx.insert(membershipOrders).values({
        id,
        orderNo: newOrderNo(this.#now()),
        accountId: actor.accountId,
        userId: actor.userId,
        planId: plan.id,
        tierId: tier.id,
        tierName: tier.name,
        durationDays: plan.durationDays,
        amountMinor: plan.priceMinor,
        currency: plan.currency,
        paymentKind: 'credits',
        creditAmount: String(creditPrice),
        status: 'pending',
        expiresAt: now,
      }).returning()
      try {
        await mutateBalanceInTransaction(tx, {
          id: `btx_${crypto.randomUUID()}`,
          accountId: actor.accountId,
          amount: -creditPrice,
          currency: 'credit',
          description: `会员 · ${tier.name} · ${plan.durationDays} 天`,
          idempotencyKey: `membership_purchase:${id}`,
          sourceType: 'membership_order',
          sourceId: id,
          type: 'membership_purchase',
          metadata: { orderNo: order!.orderNo, tierId: tier.id, durationDays: plan.durationDays },
          timestamp: now.toISOString(),
        })
      } catch (error) {
        if (error instanceof InsufficientCreditsError) throw insufficientCredits()
        throw error
      }
      await this.#fulfil(tx, order!, now, null)
      return id
    })
    return this.#orderView(await this.#requireOrder(actor.accountId, orderId))
  }

  async #fulfil(tx: MinaDbTransaction, order: OrderRow, paidAt: Date, paymentId: string | null): Promise<void> {
    const state = await lockMembership(tx, order.accountId)
    if (!state) throw new Error(`Order ${order.id} belongs to a missing account.`)
    // The tier may have been removed since the order was placed: the buyer still gets a membership.
    const tierOf = (where: SQL) => tx.select({ id: membershipTiers.id, name: membershipTiers.name }).from(membershipTiers).where(where).limit(1)
    const [tier] = (order.tierId ? await tierOf(eq(membershipTiers.id, order.tierId)) : []).concat(await tierOf(eq(membershipTiers.isDefault, true)))
    if (!tier) throw new Error(`No tier to fulfil order ${order.id}.`)
    if (tier.id !== order.tierId) this.#logger.error({ orderId: order.id, tierId: order.tierId }, 'A paid order\'s tier is gone; fulfilled on the default tier.')
    const now = new Date(this.#now())
    const outcome = planPurchase(now, state.current, state.periods, { tierId: tier.id, durationDays: order.durationDays, priceMinor: order.amountMinor })
      // Made permanent by an administrator after the order was placed: record the purchase as its own period.
      ?? { kind: 'start' as const, startsAt: now, endsAt: new Date(now.getTime() + order.durationDays * DAY_MS), carriedMinor: 0, carriedDays: 0, supersede: false }
    const periodId = await grantPeriod(tx, {
      accountId: order.accountId,
      tierId: tier.id,
      tierName: tier.name,
      source: 'purchase',
      orderId: order.id,
      startsAt: outcome.startsAt,
      endsAt: outcome.endsAt,
      paidMinor: order.amountMinor,
      carriedMinor: outcome.carriedMinor,
      supersede: outcome.supersede,
    })
    await tx.update(membershipOrders).set({
      status: 'paid',
      ...(paymentId ? { paymentId } : {}),
      periodId,
      paidAt,
      closedAt: null,
      updatedAt: new Date(),
    }).where(eq(membershipOrders.id, order.id))
    this.options.forget(order.accountId)
  }

  async closed(tx: MinaDbTransaction, payment: StoredPayment, reason: PaymentCloseReason | 'refunded' | 'failed'): Promise<void> {
    await tx.update(membershipOrders).set({ status: reason === 'expired' ? 'expired' : 'cancelled', closedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(membershipOrders.id, payment.subjectId), eq(membershipOrders.status, 'pending')))
  }

  async #requireOrder(accountId: string, orderId: string): Promise<OrderRow> {
    const [order] = await this.db.select().from(membershipOrders)
      .where(and(eq(membershipOrders.id, orderId), eq(membershipOrders.accountId, accountId)))
    if (!order) throw orderNotFound()
    return order
  }

  async #orderView(order: OrderRow): Promise<MembershipOrder> {
    return (await this.#orderViews([order]))[0]!
  }

  async #orderViews(orders: readonly OrderRow[]): Promise<MembershipOrder[]> {
    const payments = await this.payments.findBySubjects(MEMBERSHIP_ORDER_SUBJECT, orders.map(order => order.id))
    const methodNames = new Map<string, string>()
    for (const methodId of new Set(payments.map(payment => payment.methodId))) {
      methodNames.set(methodId, (await this.methods.find(methodId))?.name ?? methodId)
    }
    const periodEnds = new Map<string, string>()
    const periodIds = orders.flatMap(order => order.periodId ? [order.periodId] : [])
    if (periodIds.length) {
      const rows = await this.db.select({ id: membershipPeriods.id, endsAt: membershipPeriods.endsAt }).from(membershipPeriods).where(inArray(membershipPeriods.id, periodIds))
      for (const row of rows) if (row.endsAt) periodEnds.set(row.id, row.endsAt.toISOString())
    }
    return orders.map(order => {
      // The order's own payment first; an older superseded attempt only when there is none.
      const payment = payments.find(item => item.id === order.paymentId) ?? payments.find(item => item.subjectId === order.id)
      const membershipEndsAt = order.periodId ? periodEnds.get(order.periodId) : undefined
      return {
        id: order.id,
        orderNo: order.orderNo,
        ...(order.planId ? { planId: order.planId } : {}),
        tierName: order.tierName,
        durationDays: order.durationDays,
        amountMinor: order.amountMinor,
        currency: order.currency,
        paymentKind: order.paymentKind,
        ...(order.creditAmount !== null ? { creditAmount: Number(order.creditAmount) } : {}),
        status: order.status,
        createdAt: order.createdAt.toISOString(),
        expiresAt: order.expiresAt.toISOString(),
        ...(order.paidAt ? { paidAt: order.paidAt.toISOString() } : {}),
        ...(order.closedAt ? { closedAt: order.closedAt.toISOString() } : {}),
        ...(membershipEndsAt ? { membershipEndsAt } : {}),
        ...(payment ? { payment: {
          id: payment.id,
          tradeNo: payment.tradeNo,
          status: payment.status,
          provider: payment.provider,
          methodName: methodNames.get(payment.methodId) ?? payment.provider,
          ...(payment.checkout && order.status === 'pending' && payment.status === 'pending' && !payment.closeRequestedAt ? { checkout: payment.checkout } : {}),
        } } : {}),
      }
    })
  }

  #assertOpen(): void { if (!this.settings.enabled()) throw unavailable() }
  #now(): number { return (this.options.now ?? Date.now)() }
  get #logger(): Pick<AppLogger, 'info' | 'warn' | 'error'> { return this.options.logger ?? appLogger }
}
