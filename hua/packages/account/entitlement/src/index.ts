/** Host 权益、交易与询价服务定义及可控的内存实现。 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@hua/db'
import {
  DEFAULT_FAKE_PLANS,
  FakeCommerceStore,
  type CloudPriceEstimate,
  type CloudPriceEstimateRequest,
  type FakePriceRule,
  type MembershipAndPlans,
  type MembershipView,
  type OrderCheckout,
  type OrderId,
  type OrderIntent,
  type OrderPage,
  type OrderQuery,
  type OrderView,
  type PlanQuery,
  type PlanView,
  type TransactionPage,
  type TransactionView,
  type UsageQuery,
} from './commerce.ts'
import { CatalogCache, type CatalogErrorCode } from './catalog.ts'
import { Config, importCatalogKeys, importEntitlementKeys } from './config.ts'
import { EntitlementsRemoteController } from './controller.ts'
import { CloudEntitlements } from './service.ts'
import { emptyEntitlements, type CatalogStatus, type CloudBillingChangedEvent, type EntitlementBalance, type EntitlementView } from './types.ts'

export {
  DEFAULT_FAKE_PLANS,
  type CloudPriceEstimate,
  type CloudPriceEstimateItem,
  type CloudPriceEstimateRequest,
  type FakePriceRule,
  type FakeSpecPrice,
  type KnownOrderStatus,
  type MembershipAddonView,
  type MembershipAndPlans,
  type MembershipView,
  type OrderCheckout,
  type OrderGrantStatus,
  type OrderId,
  type OrderIntent,
  type OrderMethodId,
  type OrderPage,
  type OrderPaymentStatus,
  type OrderQrCode,
  type OrderQuery,
  type OrderStatus,
  type OrderView,
  type PaymentMethodId,
  type PlanQuery,
  type PlanQuotasView,
  type PlanView,
  type PriceSpec,
  type PricingMetric,
  type TransactionPage,
  type TransactionType,
  type TransactionView,
  type UsageMeasurement,
  type UsageQuery,
} from './commerce.ts'
export {
  emptyEntitlements, isOrderSettled, orderPhase,
  type CatalogStatus, type CloudBillingChangedEvent, type EntitlementBalance, type EntitlementView,
  type OrderCheckoutView, type OrderPhase,
} from './types.ts'
export { EntitlementCache, type BalanceRefreshTicket, type EntitlementCacheOptions, type EntitlementRefreshTicket } from './cache.ts'
export { CloudEntitlements, type CloudEntitlementsOptions, type EntitlementAccount } from './service.ts'
export { Config, importCatalogKeys } from './config.ts'
export { EntitlementsRemoteController } from './controller.ts'
export type { CommerceAccount } from './commerce-cloud.ts'
export {
  CATALOG_KINDS,
  CatalogCache,
  verifyCatalogArtifactText,
  verifyCatalogManifest,
  type CatalogCacheOptions,
  type CatalogErrorCode,
  type CatalogKind,
  type CatalogManifest,
  type CatalogSnapshot,
  type VerifiedCatalogEntry,
} from './catalog.ts'
export type { EntitlementKeys } from './token.ts'

/** 由 Host 白名单指定的本地订阅功能名。基础能力不需要查询权限。 */
export type LocalFeature = string

/** Host 权益、余额、会员商品、应用内扫码订单、账务流水与云端询价服务。 */
export interface Entitlements {
  /** 同步读取当前状态，不访问网络。 */
  getState(): EntitlementView
  /** 先返回当前快照，后续返回最新变化，取消时结束。 */
  watch(signal: AbortSignal): AsyncIterable<EntitlementView>
  /** 免费刷新同一在线绑定的权益和余额，允许两项独立更新。 */
  refresh(signal: AbortSignal): Promise<EntitlementView>
  /** 仅允许有效期或宽限期内、同时在本地白名单和订阅功能集中的功能。 */
  allowsLocal(feature: LocalFeature): boolean
  /** 免费读取可售商品与（已登录时）当前会员加购状态，未登录也可浏览商品价格。 */
  offers(signal: AbortSignal, query?: PlanQuery): Promise<MembershipAndPlans>
  /** 在线按 UUIDv7 幂等键创建待付订单或取消未付订单，建单不扣款，取消不退款。 */
  order(input: OrderIntent, signal: AbortSignal): Promise<OrderView>
  /** 在线按订单 ID 或状态分页查询当前账号订单，返回不含支付链接的脱敏视图。 */
  orders(query: OrderQuery, signal: AbortSignal): Promise<OrderPage>
  /** 先返回本会话跟踪的订单，之后在任一订单变化时返回最新全部；换号或退出后为空。 */
  watchOrders(signal: AbortSignal): AsyncIterable<readonly OrderView[]>
  /** 在线按本人订单 ID 复核金额与有效期并返回仅驻留内存的收款二维码；打开二维码本身不授予权益。 */
  checkout(id: OrderId, signal: AbortSignal): Promise<OrderCheckout>
  /** 在线按时间、模型、类型分页查询当前账号服务端账务流水。 */
  transactions(query: UsageQuery, signal: AbortSignal): Promise<TransactionPage>
  /** 在线按模型、类型、预计用量与规格免费询价，返回分项、总额、价格版本与截止时间。 */
  estimate(input: CloudPriceEstimateRequest, signal: AbortSignal): Promise<CloudPriceEstimate>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    entitlements: Entitlements
    huaCatalog?: CatalogCache
  }
  interface Events {
    /**
     * 权益状态、余额或失效状态发生变化。
     * @mode emit
     * @param view 已脱敏的最新权益快照。
     */
    'hua/entitlement/changed'(view: EntitlementView): void
    /**
     * 云端账务变化通知，触发当前账号合并刷新余额。
     * @mode emit
     * @param event 操作类型、业务引用与冻结或结算状态。
     */
    'hua/cloud/billing-changed'(event: CloudBillingChangedEvent): void
  }
}

/** 仅接受已脱敏的测试数据，不读取凭据、磁盘或网络。 */
export interface FakeEntitlementOptions {
  readonly localFeatures?: readonly LocalFeature[]
  readonly now?: () => number
  readonly refresh?: (signal: AbortSignal) => Promise<EntitlementView>
  readonly plans?: readonly PlanView[]
  readonly signedIn?: boolean
}

/** 每个实例表示一个账号的视图。切换账号时用 publish 替换旧快照或用 clear 清空。 */
export class FakeEntitlements implements Entitlements {
  private snapshot = emptyEntitlements
  private signedIn: boolean
  private readonly listeners = new Set<() => void>()
  private readonly localFeatures: ReadonlySet<LocalFeature>
  private readonly now: () => number
  private readonly read: FakeEntitlementOptions['refresh']
  private readonly commerce: FakeCommerceStore
  private pending: { result: Promise<EntitlementView>; controller: AbortController; readers: number } | null = null

  constructor(options: FakeEntitlementOptions = {}) {
    this.localFeatures = new Set(options.localFeatures)
    this.now = options.now ?? Date.now
    this.read = options.refresh
    this.signedIn = options.signedIn ?? false
    this.commerce = new FakeCommerceStore(
      this.now,
      () => !this.snapshot.offline,
      () => this.signedIn,
      (plan, _order, transaction) => {
        const now = this.now()
        const current = this.snapshot
        const nextBalance: EntitlementBalance = {
          total: transaction.balanceAfter,
          held: current.balance?.held ?? '0',
          available: transaction.balanceAfter,
          usedThisMonth: current.balance?.usedThisMonth ?? '0',
          asOf: now,
        }
        if (plan.kind === 'membership') {
          this.publish({
            state: 'valid',
            refreshing: false,
            offline: false,
            plan: plan.tier,
            features: plan.features,
            quotas: plan.quotas,
            expiresAt: now + 86_400_000,
            graceUntil: now + 8 * 86_400_000,
            balance: nextBalance,
            balanceStale: false,
            error: null,
          })
        } else {
          this.publish({
            ...current,
            balance: nextBalance,
            balanceStale: false,
            error: null,
          })
        }
      },
      options.plans ?? DEFAULT_FAKE_PLANS,
    )
  }

  getState(): EntitlementView {
    const view = this.snapshot
    if (view.state !== 'valid' && view.state !== 'grace') return view
    const now = this.now()
    if (view.expiresAt === null || view.graceUntil === null || view.expiresAt > view.graceUntil) {
      return Object.freeze({ ...view, state: 'invalid' })
    }
    if (now >= view.graceUntil) return Object.freeze({ ...view, state: 'expired' })
    if (now >= view.expiresAt) return Object.freeze({ ...view, state: 'grace' })
    return view
  }

  allowsLocal(feature: LocalFeature): boolean {
    const view = this.getState()
    return (view.state === 'valid' || view.state === 'grace')
      && this.localFeatures.has(feature) && view.features.includes(feature)
  }

  async *watch(signal: AbortSignal): AsyncIterable<EntitlementView> {
    let next = Promise.withResolvers<void>()
    const wake = (): void => { next.resolve() }
    const stop = (): void => {
      this.listeners.delete(wake)
      wake()
    }
    this.listeners.add(wake)
    signal.addEventListener('abort', stop, { once: true })
    try {
      while (!signal.aborted) {
        yield this.getState()
        await next.promise
        next = Promise.withResolvers<void>()
      }
    } finally {
      signal.removeEventListener('abort', stop)
      this.listeners.delete(wake)
    }
  }

  async refresh(signal: AbortSignal): Promise<EntitlementView> {
    signal.throwIfAborted()
    if (!this.read || this.snapshot.offline) return this.getState()
    if (!this.pending) {
      const controller = new AbortController()
      const previous = this.snapshot
      this.publish({ ...previous, refreshing: true })
      const read = this.read
      const result = Promise.resolve().then(async () => {
        if (controller.signal.aborted) return this.getState()
        try {
          const view = await read(controller.signal)
          if (this.pending?.controller === controller) {
            this.pending = null
            this.publish({ ...view, refreshing: false })
          }
          return this.getState()
        } finally {
          if (this.pending?.controller === controller) this.publish(previous)
        }
      })
      this.pending = { result, controller, readers: 0 }
    }
    const pending = this.pending
    pending.readers++
    const cancelled = Promise.withResolvers<never>()
    const abort = (): void => { cancelled.reject(signal.reason) }
    signal.addEventListener('abort', abort, { once: true })
    try {
      return await Promise.race([pending.result, cancelled.promise])
    } finally {
      signal.removeEventListener('abort', abort)
      if (--pending.readers === 0 && this.pending === pending) {
        this.publish({ ...this.snapshot, refreshing: false })
      }
    }
  }

  offers(signal: AbortSignal, query?: PlanQuery): Promise<MembershipAndPlans> {
    return this.commerce.offers(signal, query)
  }

  order(input: OrderIntent, signal: AbortSignal): Promise<OrderView> {
    return this.commerce.order(input, signal)
  }

  orders(query: OrderQuery, signal: AbortSignal): Promise<OrderPage> {
    return this.commerce.orders(query, signal)
  }

  checkout(id: OrderId, signal: AbortSignal): Promise<OrderCheckout> {
    return this.commerce.checkout(id, signal)
  }

  watchOrders(signal: AbortSignal): AsyncIterable<readonly OrderView[]> {
    return this.commerce.watchOrders(signal)
  }

  transactions(query: UsageQuery, signal: AbortSignal): Promise<TransactionPage> {
    return this.commerce.transactions(query, signal)
  }

  estimate(input: CloudPriceEstimateRequest, signal: AbortSignal): Promise<CloudPriceEstimate> {
    return this.commerce.estimate(input, signal)
  }

  /** 显式切换 fake 的登录态，不清理既有商品目录。 */
  setSignedIn(signedIn: boolean): void {
    this.signedIn = signedIn
  }

  /** 替换公开可售商品目录。 */
  setPlans(plans: readonly PlanView[]): void {
    this.commerce.setPlans(plans)
  }

  /** 设置当前账号的会员信息。 */
  setMembership(membership: MembershipView | null): void {
    this.signedIn = true
    this.commerce.setMembership(membership)
  }

  /** 预置当前账号的账务流水。 */
  seedTransactions(entries: readonly TransactionView[]): void {
    this.commerce.seedTransactions(entries)
  }

  /** 设置 fake 的询价版本、单位价格与各规格单价。 */
  setPriceRule(options: FakePriceRule): void {
    this.commerce.setPriceRule(options)
  }

  /** 使指定订单的收款二维码立即过期。 */
  expireOrderQr(orderId: OrderId): void {
    this.commerce.expireOrderQr(orderId)
  }

  /** 模拟渠道确认关单，把取消中的订单变为已取消。 */
  confirmCancel(orderId: OrderId): OrderView {
    return this.commerce.confirmCancel(orderId)
  }

  /** 模拟服务端收款并发放权益或充值额度。 */
  grantOrder(orderId: OrderId, balanceAfter?: string): OrderView {
    return this.commerce.grantOrder(orderId, balanceAfter)
  }

  /** 发布一次完整快照，使已在途的旧结果失效。非 empty 快照默认视为已绑定账号。 */
  publish(view: EntitlementView): void {
    if (view !== emptyEntitlements && view.state !== 'empty') {
      this.signedIn = true
    }
    const previous = this.pending
    this.pending = null
    this.snapshot = Object.freeze({
      ...view,
      features: Object.freeze([...view.features]),
      quotas: view.quotas && Object.freeze({ ...view.quotas }),
      balance: view.balance && Object.freeze({ ...view.balance }),
    })
    previous?.controller.abort()
    for (const wake of this.listeners) wake()
  }

  /** 模拟退出或撤销，同时清空该账号的内存订单、幂等记录与流水。 */
  clear(): void {
    this.commerce.clearAccountState()
    this.publish(emptyEntitlements)
    this.signedIn = false
  }
}

/** Host 权益插件：持有本机缓存；账号服务可用时向 Client 发布快照与价格。 */
export const name = 'hua-entitlement'
export const inject = ['huaDb']

/** 权益模块的最高 SQLite 迁移版本。 */
export const SCHEMA_VERSION = 1

/** 注册本机缓存迁移并装配公共目录缓存；账号服务存在时启动权益同步，卸载插件时一并释放。 */
export async function apply(ctx: Context, config: Config = {}): Promise<void> {
  const parsed = Config.parse(config)
  ctx.effect(() => ctx.huaDb.registerMigrations('entitlement', [{
    version: SCHEMA_VERSION,
    up(session) {
      session.exec(`
        CREATE TABLE cloud_cache (
          id TEXT PRIMARY KEY NOT NULL,
          environment TEXT NOT NULL CHECK (environment <> ''),
          subject TEXT NOT NULL,
          account_id TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('entitlement', 'balance', 'catalog')),
          payload TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          CHECK (
            (kind = 'catalog' AND subject = '' AND account_id = '') OR
            (kind <> 'catalog' AND subject <> '' AND account_id <> '')
          ),
          UNIQUE (environment, subject, account_id, kind)
        ) STRICT
      `)
    },
  }]), 'entitlement migrations')

  const lifecycle = new AbortController()
  ctx.effect(() => () => { lifecycle.abort() }, 'hua-entitlement.lifecycle')

  const logger = ctx.logger('hua-entitlement')
  let catalogStatus: CatalogStatus | null = null
  const catalogListeners = new Set<(status: CatalogStatus | null) => void>()
  const setCatalogStatus = (next: CatalogStatus | null): void => {
    if (catalogStatus?.error === next?.error && catalogStatus?.hasCachedContent === next?.hasCachedContent) return
    catalogStatus = next ? Object.freeze({ ...next }) : null
    for (const listener of catalogListeners) listener(catalogStatus)
  }

  if (parsed.catalogApiBaseUrl === '') {
    logger.warn('Cloud catalog sync is disabled because no cloud API address is configured')
  } else {
    const keysFor = await importCatalogKeys(parsed)
    if (lifecycle.signal.aborted) return
    const environment = new URL(parsed.catalogApiBaseUrl).origin
    const missingKeys = keysFor(environment).size === 0
    const allowedArtifactOrigins = parsed.catalogArtifactOrigins.length > 0
      ? parsed.catalogArtifactOrigins
      : [environment]
    const cache = new CatalogCache({
      db: ctx.huaDb,
      apiBaseUrl: parsed.catalogApiBaseUrl,
      allowedArtifactOrigins,
      kinds: parsed.catalogKinds,
      deviceId: ctx.huaDb.deviceId,
      clientVersion: parsed.catalogClientVersion,
      keysFor,
      ...(parsed.catalogPollIntervalMs !== undefined ? { pollIntervalMs: parsed.catalogPollIntervalMs } : {}),
    })
    ctx.provide('huaCatalog', cache)
    ctx.effect(() => {
      const watcher = new AbortController()
      let lastError: CatalogErrorCode | null = null
      if (missingKeys) {
        lastError = 'HUA_CATALOG_INVALID'
        setCatalogStatus({ error: 'HUA_CATALOG_INVALID', hasCachedContent: false })
        logger.warn('No catalog public keys are configured; signed catalog updates will be rejected', {
          code: 'HUA_CATALOG_INVALID',
          environment,
        })
      }
      void (async () => {
        for await (const snapshot of cache.watch(watcher.signal)) {
          if (watcher.signal.aborted) return
          const effectiveError = snapshot.error ?? (missingKeys ? 'HUA_CATALOG_INVALID' : null)
          const hasCachedContent = Object.keys(snapshot.entries).length > 0
          setCatalogStatus(effectiveError === null ? null : { error: effectiveError, hasCachedContent })
          if (effectiveError === lastError) continue
          lastError = effectiveError
          if (effectiveError !== null) {
            logger.warn('Cloud catalog sync or verification failed; keeping built-in or previously verified content', {
              code: effectiveError,
              environment,
            })
          }
        }
      })().catch((_stopped: unknown) => {
        // Watching stops cleanly when the plugin fiber disposes.
      })
      let stopCache: (() => void) | undefined
      if (missingKeys) {
        void cache.load()
      } else {
        stopCache = cache.start()
      }
      return () => {
        watcher.abort()
        if (stopCache) stopCache()
        else cache.stop()
        setCatalogStatus(null)
      }
    }, 'hua-entitlement.catalog')
  }

  ctx.inject(['huaAccount'], async (child) => {
    const accountLifecycle = new AbortController()
    child.effect(() => () => { accountLifecycle.abort() }, 'hua-entitlement.account-lifecycle')
    const keysFor = await importEntitlementKeys(parsed)
    if (accountLifecycle.signal.aborted) return
    const service = new CloudEntitlements(child, {
      db: child.huaDb, account: child.huaAccount, keysFor, catalogStatus,
    })
    const onCatalogStatus = (status: CatalogStatus | null): void => { service.setCatalogStatus(status) }
    catalogListeners.add(onCatalogStatus)
    child.effect(() => () => { catalogListeners.delete(onCatalogStatus) }, 'hua-entitlement.catalog-status')
    child.provide('entitlements', service)
    new EntitlementsRemoteController(child, service)
  })
}
