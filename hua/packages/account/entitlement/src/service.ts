/** Host 权益与余额同步服务：合并刷新、失效事件、定时器唤醒、watch 流与交易入口。 */
import type { Context } from '@deepseek-ai/cordis'
import { AccountError, CloudHttpError, type AccountBinding, type AccountSnapshot } from '@hua/account'
import type {
  CloudPriceEstimate, CloudPriceEstimateRequest, MembershipAndPlans, OrderCheckout, OrderIntent, OrderPage, OrderQuery, OrderView, PlanQuery, TransactionPage, UsageQuery,
} from '@hua/contracts'
import type { HuaDb } from '@hua/db'
import type { OrderId } from '@hua/ids'
import { z } from 'zod'
import { EntitlementCache, sameAccount } from './cache.ts'
import type { CatalogCache } from './catalog.ts'
import { CloudCommerce, type CommerceAccount } from './commerce-cloud.ts'
import type { Entitlements } from './index.ts'
import { readJsonSafe } from './read-json.ts'
import { MembershipSchedule } from './schedule.ts'
import { decimalAmount, type EntitlementKeys } from './token.ts'
import type { CatalogStatus, CloudBillingChangedEvent, EntitlementView } from './types.ts'

const MAX_TIMEOUT_MS = 2_147_483_647
const DEFAULT_REFRESH_LEAD_MS = 300_000
const DEFAULT_RETRY_BACKOFF_MS = 1_000
const DEFAULT_MAX_RETRY_BACKOFF_MS = 60_000
const DEFAULT_BILLING_DEDUPE_LIMIT = 256
const DEFAULT_ORDER_POLL_INTERVAL_MS = 3_000
const DEFAULT_ORDER_POLL_TAIL_MS = 300_000
const DEFAULT_SCHEDULE_CHECK_INTERVAL_MS = 600_000
/** 订单发放的账务通知，权益与余额都要重读。 */
const ORDER_OPERATION = 'order'
const GRANTED_STATUS = 'granted'

const ERROR_INVALID = 'HUA_ENTITLEMENT_INVALID'
const ERROR_CACHE_UNAVAILABLE = 'HUA_ENTITLEMENT_CACHE_UNAVAILABLE'
const ERROR_ACCOUNT_UNAVAILABLE = 'HUA_ACCOUNT_UNAVAILABLE'
const ERROR_NOT_SIGNED_IN = 'HUA_ACCOUNT_NOT_SIGNED_IN'

const safeErrorCode = z.string().regex(/^HUA_[A-Z0-9]+_[A-Z0-9_]+$/)
const entitlementResponseSchema = z.object({ token: z.string().min(1) })
const billingResponseSchema = z.object({
  balance: decimalAmount,
  held: decimalAmount,
  available: decimalAmount,
  monthly_usage: decimalAmount,
})
const apiErrorSchema = z.object({ code: safeErrorCode })

/** Host 权益服务所需的账号绑定、授权读取、公开读取与状态流。 */
export interface EntitlementAccount extends CommerceAccount {
  watch(signal: AbortSignal): AsyncIterable<AccountSnapshot>
}

/** `CloudEntitlements` 的构造参数。 */
export interface CloudEntitlementsOptions {
  readonly db: HuaDb
  readonly account: EntitlementAccount
  readonly keysFor: (environment: string) => EntitlementKeys
  readonly localFeatures?: readonly string[]
  readonly now?: () => number
  /** 到期前多久触发主动刷新（毫秒）。 */
  readonly refreshLeadMs?: number
  /** 瞬时失败的初始退避时间（毫秒）。 */
  readonly retryBackoffMs?: number
  /**
   * 自行计算退避的上限，也是到点后仍未换到新权益时的复查间隔、等待确认的订单的最长查单间隔和
   * 会员周期读取失败后的重试间隔（毫秒）。不限制 Retry-After。
   */
  readonly maxRetryBackoffMs?: number
  /** 账务变化事件去重窗口容量。 */
  readonly billingDedupeLimit?: number
  /** 二维码显示后查单的间隔（毫秒）。 */
  readonly orderPollIntervalMs?: number
  /** 订单过期后继续查单的时长（毫秒）。 */
  readonly orderPollTailMs?: number
  /** 等待会员到期或发放时刻期间核对当前时间的间隔（毫秒），覆盖休眠时定时器暂停。 */
  readonly scheduleCheckIntervalMs?: number
  /** 初始目录同步故障状态，未提供或为 null 时表示正常或未启用。 */
  readonly catalogStatus?: CatalogStatus | null
  /** 只在启用联网同步且已配置验签公钥时提供。 */
  readonly catalog?: Pick<CatalogCache, 'sync'>
}

interface PendingTask {
  readonly binding: AccountBinding
  readonly controller: AbortController
  promise: Promise<void>
  dirty: boolean
}

type Operation = 'entitlement' | 'balance'

/** 单个只读查询的重试状态。 */
interface RetrySlot {
  timer: ReturnType<typeof setTimeout> | null
  /** 等待截止时间（Unix 毫秒），0 表示无等待。 */
  dueAt: number
  /** 等待来自服务端 Retry-After，手动刷新和重连也需遵守。 */
  serverDirected: boolean
  attempt: number
}

function idleRetry(): RetrySlot {
  return { timer: null, dueAt: 0, serverDirected: false, attempt: 0 }
}

function validatePositiveInt(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_TIMEOUT_MS) {
    throw new RangeError(`${name} must be an integer between 1 and ${MAX_TIMEOUT_MS}`)
  }
  return value
}

function sameBalance(a: EntitlementView['balance'], b: EntitlementView['balance']): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.total === b.total && a.held === b.held && a.available === b.available
    && a.usedThisMonth === b.usedThisMonth && a.asOf === b.asOf
}

function sameQuotas(a: EntitlementView['quotas'], b: EntitlementView['quotas']): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.monthlyCredits === b.monthlyCredits && a.concurrency === b.concurrency
    && a.spaceQuotaBytes === b.spaceQuotaBytes
}

function sameFeatures(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

function sameCatalogStatus(
  a: EntitlementView['catalogStatus'], b: EntitlementView['catalogStatus'],
): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.error === b.error && a.hasCachedContent === b.hasCachedContent
}

function sameView(a: EntitlementView, b: EntitlementView): boolean {
  return a.state === b.state
    && a.refreshing === b.refreshing
    && a.offline === b.offline
    && a.plan === b.plan
    && a.expiresAt === b.expiresAt
    && a.graceUntil === b.graceUntil
    && a.balanceStale === b.balanceStale
    && a.error === b.error
    && sameCatalogStatus(a.catalogStatus, b.catalogStatus)
    && sameFeatures(a.features, b.features)
    && sameQuotas(a.quotas, b.quotas)
    && sameBalance(a.balance, b.balance)
}

function parseRetryAfter(header: string | null, now: number): number | null {
  if (!header) return null
  const trimmed = header.trim()
  if (/^[0-9]+$/.test(trimmed)) return Math.min(Number.MAX_SAFE_INTEGER, Number(trimmed) * 1000)
  const dateMs = Date.parse(trimmed)
  return Number.isNaN(dateMs) ? null : Math.max(0, dateMs - now)
}

interface ReadFailure {
  readonly code: string
  readonly transient: boolean
  readonly serverDelayMs: number | null
}

async function readErrorResponse(response: Response, now: number): Promise<ReadFailure> {
  const parsed = await readJsonSafe(response)
  const bodyCode = parsed.ok ? apiErrorSchema.safeParse(parsed.value) : null
  let code: string
  if (bodyCode?.success) {
    code = bodyCode.data.code
  } else if (response.status === 401) {
    code = ERROR_NOT_SIGNED_IN
  } else if (response.status === 429 || response.status >= 500) {
    code = ERROR_ACCOUNT_UNAVAILABLE
  } else {
    code = ERROR_INVALID
  }
  const transient = response.status === 408 || response.status === 429 || response.status >= 500
  const serverDelayMs = transient ? parseRetryAfter(response.headers.get('retry-after'), now) : null
  return { code, transient, serverDelayMs }
}

function errorCodeFromThrown(error: unknown): string {
  if (error instanceof AccountError) return error.code
  return ERROR_ACCOUNT_UNAVAILABLE
}

/** 真实的 Host 权益服务实现，随 Cordis 生命周期管理订阅、请求与定时器。 */
export class CloudEntitlements implements Entitlements {
  private readonly cache: EntitlementCache
  private readonly commerce: CloudCommerce
  private readonly schedule: MembershipSchedule
  private readonly account: EntitlementAccount
  private readonly catalog: CloudEntitlementsOptions['catalog']
  private readonly now: () => number
  private readonly refreshLeadMs: number
  private readonly retryBackoffMs: number
  private readonly maxRetryBackoffMs: number
  private readonly billingDedupeLimit: number
  private readonly listeners = new Set<() => void>()
  private readonly billingSeen = new Set<string>()
  private readonly lifecycle = new AbortController()
  private disposed = false
  private accountPhase: AccountSnapshot['phase'] = 'loading'
  private activeBinding: AccountBinding | null = null
  private offline = false
  private clearFailed = false
  private catalogStatus: CatalogStatus | null = null
  private entitlementPending: PendingTask | null = null
  private balancePending: PendingTask | null = null
  private stateTimer: ReturnType<typeof setTimeout> | null = null
  private refreshTimer: ReturnType<typeof setTimeout> | null = null
  private readonly retries: Record<Operation, RetrySlot> = { entitlement: idleRetry(), balance: idleRetry() }
  private lastEntitlementAttemptAt: number | null = null
  private lastPublished: EntitlementView

  constructor(private readonly ctx: Context, options: CloudEntitlementsOptions) {
    this.account = options.account
    this.catalog = options.catalog
    this.now = options.now ?? Date.now
    this.refreshLeadMs = validatePositiveInt(options.refreshLeadMs ?? DEFAULT_REFRESH_LEAD_MS, 'refreshLeadMs')
    this.retryBackoffMs = validatePositiveInt(options.retryBackoffMs ?? DEFAULT_RETRY_BACKOFF_MS, 'retryBackoffMs')
    this.maxRetryBackoffMs = validatePositiveInt(options.maxRetryBackoffMs ?? DEFAULT_MAX_RETRY_BACKOFF_MS, 'maxRetryBackoffMs')
    if (this.retryBackoffMs > this.maxRetryBackoffMs) {
      throw new RangeError('retryBackoffMs must not exceed maxRetryBackoffMs')
    }
    this.billingDedupeLimit = validatePositiveInt(options.billingDedupeLimit ?? DEFAULT_BILLING_DEDUPE_LIMIT, 'billingDedupeLimit')
    this.cache = new EntitlementCache({
      db: options.db,
      account: options.account,
      keysFor: options.keysFor,
      now: this.now,
      ...(options.localFeatures === undefined ? {} : { localFeatures: options.localFeatures }),
    })
    this.commerce = new CloudCommerce({
      account: options.account,
      now: this.now,
      onOrderGranted: orderId => {
        ctx.emit('hua/cloud/billing-changed', { operation: ORDER_OPERATION, reference: orderId, status: GRANTED_STATUS })
      },
      pollIntervalMs: validatePositiveInt(options.orderPollIntervalMs ?? DEFAULT_ORDER_POLL_INTERVAL_MS, 'orderPollIntervalMs'),
      pollTailMs: validatePositiveInt(options.orderPollTailMs ?? DEFAULT_ORDER_POLL_TAIL_MS, 'orderPollTailMs'),
      maxConfirmIntervalMs: this.maxRetryBackoffMs,
    })
    ctx.inject(['restartGuard'], scope => {
      scope.effect(() => scope.restartGuard.register('payment', () => this.commerce.restartBlockers()))
    })
    this.schedule = new MembershipSchedule({
      now: this.now,
      read: signal => this.commerce.membership(signal),
      onDue: () => { this.refreshOnSchedule() },
      retryDelay: error => this.scheduleRetryDelay(error),
      checkIntervalMs: validatePositiveInt(
        options.scheduleCheckIntervalMs ?? DEFAULT_SCHEDULE_CHECK_INTERVAL_MS, 'scheduleCheckIntervalMs',
      ),
    })
    this.catalogStatus = options.catalogStatus ? Object.freeze({ ...options.catalogStatus }) : null
    this.lastPublished = this.getState()
    ctx.effect(() => {
      const stopBilling = ctx.on('hua/cloud/billing-changed', event => { this.handleBillingChanged(event) })
      const watcher = this.watchAccount(this.lifecycle.signal)
      this.scheduleTimers(this.lastPublished)
      return async () => {
        this.disposed = true
        stopBilling()
        this.lifecycle.abort()
        this.commerce.dispose()
        this.cancelRequests()
        this.clearTimers()
        for (const wake of this.listeners) wake()
        this.listeners.clear()
        await watcher
      }
    }, 'hua-entitlement.lifecycle')
  }

  /** 同步读取当前状态，不访问网络或磁盘。 */
  getState(): EntitlementView {
    const view = this.cache.getState(this.offline, this.isRefreshing())
    const error = this.clearFailed && view.error === null ? ERROR_CACHE_UNAVAILABLE : view.error
    if (error === view.error && this.catalogStatus === null) return view
    return Object.freeze({
      ...view,
      error,
      ...(this.catalogStatus === null ? {} : { catalogStatus: this.catalogStatus }),
    })
  }

  /** 更新对外可见的目录同步故障状态，恢复为 null 时清除提示。 */
  setCatalogStatus(status: CatalogStatus | null): void {
    const next = status ? Object.freeze({ ...status }) : null
    if (sameCatalogStatus(this.catalogStatus ?? undefined, next ?? undefined)) return
    this.catalogStatus = next
    this.emitChanged()
  }

  /** 仅允许有效期或宽限期内、同时在本地白名单和订阅功能集中的功能。 */
  allowsLocal(feature: string): boolean {
    return this.cache.allowsLocal(feature)
  }

  /** 先返回当前快照，后续在状态变化时推送，取消或卸载时结束。 */
  async *watch(signal: AbortSignal): AsyncIterable<EntitlementView> {
    if (signal.aborted || this.disposed) return
    let next = Promise.withResolvers<void>()
    const wake = (): void => { next.resolve() }
    const stop = (): void => {
      this.listeners.delete(wake)
      wake()
    }
    this.listeners.add(wake)
    signal.addEventListener('abort', stop, { once: true })
    let last: EntitlementView | null = null
    try {
      while (!this.isInactive(signal)) {
        const current = this.getState()
        if (!last || !sameView(last, current)) {
          last = current
          yield current
        }
        await next.promise
        next = Promise.withResolvers<void>()
      }
    } finally {
      signal.removeEventListener('abort', stop)
      this.listeners.delete(wake)
    }
  }

  /** 免费刷新同一在线绑定的权益和余额，合并并发请求并允许两项独立更新。 */
  async refresh(signal: AbortSignal): Promise<EntitlementView> {
    signal.throwIfAborted()
    if (this.disposed) return this.getState()
    const binding = this.account.current()
    if (!binding || this.offline) return this.getState()
    if (this.catalogStatus) this.refreshCatalog()
    const combined = this.triggerBoth(binding).then(() => this.getState())
    const cancelled = Promise.withResolvers<never>()
    const abort = (): void => { cancelled.reject(signal.reason) }
    signal.addEventListener('abort', abort, { once: true })
    try {
      return await Promise.race([combined, cancelled.promise])
    } finally {
      signal.removeEventListener('abort', abort)
    }
  }

  /** 免费读取可售商品，已登录时另带会员与加购状态。 */
  offers(signal: AbortSignal, query?: PlanQuery): Promise<MembershipAndPlans> {
    return this.commerce.offers(signal, query)
  }

  /** 按 UUIDv7 幂等键建单或取消未付单，超时后用原键和原参数重发。 */
  order(input: OrderIntent, signal: AbortSignal): Promise<OrderView> {
    return this.commerce.order(input, signal)
  }

  /** 按订单号或状态查询本人订单。 */
  orders(query: OrderQuery, signal: AbortSignal): Promise<OrderPage> {
    return this.commerce.orders(query, signal)
  }

  /** 先返回本会话跟踪的订单，之后在任一订单变化时返回最新全部；换号或退出后为空。 */
  watchOrders(signal: AbortSignal): AsyncIterable<readonly OrderView[]> {
    return this.commerce.watchOrders(signal)
  }

  /** 返回仅驻留内存的收款二维码，并查原单直到发放或关闭；发放后刷新权益与余额。 */
  checkout(id: OrderId, signal: AbortSignal): Promise<OrderCheckout> {
    return this.commerce.checkout(id, signal)
  }

  /** 按时间、模型、类型分页查询服务端账务流水。 */
  transactions(query: UsageQuery, signal: AbortSignal): Promise<TransactionPage> {
    return this.commerce.transactions(query, signal)
  }

  /** 按预计用量与规格免费询价，换号或退出后不返回旧账号的报价。 */
  estimate(input: CloudPriceEstimateRequest, signal: AbortSignal): Promise<CloudPriceEstimate> {
    return this.commerce.estimate(input, signal)
  }

  private isRefreshing(): boolean {
    const binding = this.account.current()
    if (!binding) return false
    return this.entitlementPending?.binding === binding || this.balancePending?.binding === binding
  }

  private async watchAccount(signal: AbortSignal): Promise<void> {
    try {
      for await (const snapshot of this.account.watch(signal)) {
        if (signal.aborted || this.disposed) return
        this.handleAccountSnapshot(snapshot)
      }
    } catch {
      // 卸载中止或上游流意外结束时不产生未捕获拒绝。
    }
  }

  private handleAccountSnapshot(snapshot: AccountSnapshot): void {
    const binding = this.account.current()
    if (!binding) {
      const hadBinding = this.activeBinding !== null
      this.cancelRequests()
      this.clearTimers()
      this.forgetRefreshHistory()
      this.offline = false
      this.activeBinding = null
      // 冷启动时会话失效不发布旧绑定，signed-out 时无法按账号删除。
      const signedOut = snapshot.phase === 'signed-out'
      if (signedOut || hadBinding) this.clearCacheSafely(signedOut)
      this.accountPhase = snapshot.phase
      this.commerce.reset()
      this.emitChanged()
      return
    }

    // 断网重连时账号服务会为同一账号生成新绑定。
    const rebound = binding !== this.activeBinding

    if (snapshot.phase === 'offline') {
      this.cancelRequests()
      this.pauseRefreshes()
      this.offline = true
      this.accountPhase = 'offline'
      if (rebound) {
        this.adoptBinding(binding)
        void this.loadCache(binding)
      } else {
        this.cache.markBalanceStale()
      }
      this.emitChanged()
      return
    }

    if (snapshot.phase === 'signed-in') {
      const reconnected = this.accountPhase === 'offline'
      this.offline = false
      this.accountPhase = 'signed-in'
      if (rebound) {
        this.cancelRequests()
        this.pauseRefreshes()
        this.adoptBinding(binding)
        void this.loadCache(binding)
      }
      if (rebound || reconnected) {
        this.refreshCatalog()
        void this.triggerBoth(binding)
      }
      this.emitChanged()
      return
    }

    this.accountPhase = snapshot.phase
  }

  /** 换用新绑定。身份不同才丢弃去重窗口和等待状态。 */
  private adoptBinding(binding: AccountBinding): void {
    if (!this.activeBinding || !sameAccount(this.activeBinding, binding)) {
      this.forgetRefreshHistory()
      this.clearFailed = false
    }
    // 首个绑定不清交易状态：账号快照处理到之前可能已经建单。
    if (this.activeBinding && !sameAccount(this.activeBinding, binding)) this.commerce.reset()
    this.activeBinding = binding
  }

  private forgetRefreshHistory(): void {
    this.billingSeen.clear()
    this.lastEntitlementAttemptAt = null
    this.resetRetry('entitlement')
    this.resetRetry('balance')
  }

  private async loadCache(binding: AccountBinding): Promise<void> {
    try {
      await this.cache.load()
      this.clearFailed = false
    } catch {
      // 上次退出清理失败时保留待清理标记，并在视图上标明缓存不可用。
      this.clearFailed = true
    }
    if (this.disposed || this.account.current() !== binding) return
    this.emitChanged()
  }

  private clearCacheSafely(allAccounts: boolean): void {
    try {
      if (allAccounts) this.cache.clearAll()
      else this.cache.clear()
      this.clearFailed = false
    } catch {
      // SQLite 删除失败时保留 pendingDeletion，待下次加载或刷新时重试。
      this.clearFailed = true
    }
  }

  private handleBillingChanged(event: CloudBillingChangedEvent): void {
    if (this.disposed || this.offline) return
    const binding = this.account.current()
    // 尚未处理到新绑定的账号快照时忽略，随后的快照会同时刷新两项。
    if (!binding || binding !== this.activeBinding) return
    if (typeof event.operation !== 'string' || !event.operation
      || typeof event.reference !== 'string' || !event.reference
      || typeof event.status !== 'string' || !event.status) return
    const key = `${event.operation}\0${event.reference}\0${event.status}`
    if (this.billingSeen.has(key)) return
    this.billingSeen.add(key)
    if (this.billingSeen.size > this.billingDedupeLimit) {
      const oldest = this.billingSeen.values().next().value
      if (oldest !== undefined) this.billingSeen.delete(oldest)
    }
    // 订单发放同时改变权益和余额。
    if (event.operation === ORDER_OPERATION && event.status === GRANTED_STATUS) {
      this.refreshAfterChange('entitlement', binding, true)
      this.refreshAfterChange('balance', binding, true)
      return
    }
    this.refreshAfterChange('balance', binding, false)
  }

  /** 会员或容量包到期、额度发放的时刻已到。会员周期随权益一起重读。 */
  private refreshOnSchedule(): void {
    const binding = this.account.current()
    if (this.disposed || this.offline || !binding || binding !== this.activeBinding) return
    this.refreshAfterChange('entitlement', binding, true)
    this.refreshAfterChange('balance', binding, true)
  }

  private scheduleRetryDelay(error: unknown): number | null {
    if (error instanceof CloudHttpError) {
      const transient = error.status === 408 || error.status === 429 || error.status >= 500
      return transient ? Math.max(this.maxRetryBackoffMs, error.retryAfterMs ?? 0) : null
    }
    return errorCodeFromThrown(error) === ERROR_ACCOUNT_UNAVAILABLE ? this.maxRetryBackoffMs : null
  }

  /** 在途请求可能早于这次变化，记下结束后再读一次。 */
  private refreshAfterChange(operation: Operation, binding: AccountBinding, skipBackoff: boolean): void {
    const pending = operation === 'entitlement' ? this.entitlementPending : this.balancePending
    if (pending?.binding === binding) {
      pending.dirty = true
      return
    }
    this.refreshUnlessWaiting(operation, binding, skipBackoff)
  }

  private refreshCatalog(): void {
    void this.catalog?.sync(this.lifecycle.signal).catch((_aborted: unknown) => {
      // 目录故障由目录快照发布，卸载只取消本次等待。
    })
  }

  private async triggerBoth(binding: AccountBinding): Promise<void> {
    if (this.disposed || this.offline || this.account.current() !== binding) return
    const entitlement = this.refreshUnlessWaiting('entitlement', binding, true)
    const balance = this.refreshUnlessWaiting('balance', binding, true)
    await Promise.all([entitlement?.promise, balance?.promise])
  }

  /**
   * 服务端 Retry-After 约束所有触发，自行计算的退避只合并自动触发。
   * 返回 null 表示已并入待发重试。
   */
  private refreshUnlessWaiting(operation: Operation, binding: AccountBinding, skipBackoff: boolean): PendingTask | null {
    const pending = operation === 'entitlement' ? this.entitlementPending : this.balancePending
    if (pending?.binding === binding) return pending
    const slot = this.retries[operation]
    const remaining = slot.dueAt - this.now()
    if (remaining > 0 && (slot.serverDirected || (!skipBackoff && slot.timer !== null))) {
      if (slot.timer === null) this.armRetry(operation, remaining)
      return null
    }
    this.disarmRetry(operation)
    return this.ensureRefresh(operation, binding)
  }

  private ensureRefresh(operation: Operation, binding: AccountBinding): PendingTask {
    return operation === 'entitlement' ? this.ensureEntitlementRefresh(binding) : this.ensureBalanceRefresh(binding)
  }

  private ensureEntitlementRefresh(binding: AccountBinding): PendingTask {
    if (this.entitlementPending?.binding === binding) return this.entitlementPending
    this.entitlementPending?.controller.abort()
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, this.lifecycle.signal])
    const task: PendingTask = {
      binding,
      controller,
      dirty: false,
      promise: Promise.resolve(),
    }
    this.entitlementPending = task
    this.lastEntitlementAttemptAt = this.now()
    this.schedule.refresh()
    task.promise = this.runEntitlementRefresh(binding, signal).finally(() => {
      this.finishRefresh('entitlement', task)
    })
    this.emitChanged()
    return task
  }

  private ensureBalanceRefresh(binding: AccountBinding): PendingTask {
    if (this.balancePending?.binding === binding) return this.balancePending
    this.balancePending?.controller.abort()
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, this.lifecycle.signal])
    const task: PendingTask = {
      binding,
      controller,
      dirty: false,
      promise: Promise.resolve(),
    }
    this.balancePending = task
    task.promise = this.runBalanceRefresh(binding, signal).finally(() => {
      this.finishRefresh('balance', task)
    })
    this.emitChanged()
    return task
  }

  private finishRefresh(operation: Operation, task: PendingTask): void {
    if (operation === 'entitlement' && this.entitlementPending === task) this.entitlementPending = null
    if (operation === 'balance' && this.balancePending === task) this.balancePending = null
    if (this.disposed || this.account.current() !== task.binding) return
    this.emitChanged()
    if (task.dirty && !this.offline) this.refreshUnlessWaiting(operation, task.binding, false)
  }

  private isInactive(signal: AbortSignal): boolean {
    return signal.aborted || this.disposed
  }

  private isStale(binding: AccountBinding, signal: AbortSignal): boolean {
    return signal.aborted || this.disposed || this.account.current() !== binding
  }

  private async runEntitlementRefresh(binding: AccountBinding, signal: AbortSignal): Promise<void> {
    let ticket
    try {
      ticket = this.cache.beginRefresh()
    } catch {
      this.clearFailed = true
      return
    }
    if (!ticket || ticket.binding !== binding) return
    let response: Response
    try {
      response = await this.account.request(binding, { name: 'getEntitlements' }, signal)
    } catch (error) {
      if (this.isStale(binding, signal)) return
      const code = errorCodeFromThrown(error)
      ticket.fail(code)
      this.settleFailure('entitlement', { code, transient: code === ERROR_ACCOUNT_UNAVAILABLE, serverDelayMs: null })
      return
    }
    if (this.isStale(binding, signal)) return
    if (!response.ok) {
      const failure = await readErrorResponse(response, this.now())
      if (this.isStale(binding, signal)) return
      ticket.fail(failure.code)
      this.settleFailure('entitlement', failure)
      return
    }
    const parsed = await readJsonSafe(response)
    if (this.isStale(binding, signal)) return
    if (!parsed.ok && parsed.interrupted) {
      ticket.fail(ERROR_ACCOUNT_UNAVAILABLE)
      this.settleFailure('entitlement', { code: ERROR_ACCOUNT_UNAVAILABLE, transient: true, serverDelayMs: null })
      return
    }
    this.resetRetry('entitlement')
    const result = parsed.ok ? entitlementResponseSchema.safeParse(parsed.value) : null
    if (!result?.success) {
      ticket.fail(ERROR_INVALID)
      return
    }
    await ticket.accept(result.data.token)
  }

  private async runBalanceRefresh(binding: AccountBinding, signal: AbortSignal): Promise<void> {
    let ticket
    try {
      ticket = this.cache.beginBalanceRefresh()
    } catch {
      this.clearFailed = true
      return
    }
    if (!ticket || ticket.binding !== binding) return
    let response: Response
    try {
      response = await this.account.request(binding, { name: 'getBillingOverview' }, signal)
    } catch (error) {
      if (this.isStale(binding, signal)) return
      const code = errorCodeFromThrown(error)
      ticket.fail(code)
      this.settleFailure('balance', { code, transient: code === ERROR_ACCOUNT_UNAVAILABLE, serverDelayMs: null })
      return
    }
    if (this.isStale(binding, signal)) return
    if (!response.ok) {
      const failure = await readErrorResponse(response, this.now())
      if (this.isStale(binding, signal)) return
      ticket.fail(failure.code)
      this.settleFailure('balance', failure)
      return
    }
    const parsed = await readJsonSafe(response)
    if (this.isStale(binding, signal)) return
    if (!parsed.ok && parsed.interrupted) {
      ticket.fail(ERROR_ACCOUNT_UNAVAILABLE)
      this.settleFailure('balance', { code: ERROR_ACCOUNT_UNAVAILABLE, transient: true, serverDelayMs: null })
      return
    }
    this.resetRetry('balance')
    const result = parsed.ok ? billingResponseSchema.safeParse(parsed.value) : null
    if (!result?.success) {
      ticket.fail(ERROR_INVALID)
      return
    }
    ticket.accept({
      total: result.data.balance,
      held: result.data.held,
      available: result.data.available,
      usedThisMonth: result.data.monthly_usage,
      asOf: this.now(),
    })
  }

  private settleFailure(operation: Operation, failure: ReadFailure): void {
    if (!failure.transient) {
      this.resetRetry(operation)
      return
    }
    if (this.disposed || this.offline) return
    const slot = this.retries[operation]
    const backoff = Math.min(this.maxRetryBackoffMs, this.retryBackoffMs * (2 ** Math.min(slot.attempt, 20)))
    const delay = Math.max(backoff, failure.serverDelayMs ?? 0)
    this.disarmRetry(operation)
    slot.attempt += 1
    slot.serverDirected = failure.serverDelayMs !== null
    slot.dueAt = this.now() + delay
    this.armRetry(operation, delay)
  }

  private armRetry(operation: Operation, delayMs: number): void {
    const slot = this.retries[operation]
    const step = Math.min(MAX_TIMEOUT_MS, delayMs)
    slot.timer = setTimeout(() => {
      slot.timer = null
      if (step < delayMs) {
        this.armRetry(operation, delayMs - step)
        return
      }
      slot.dueAt = 0
      slot.serverDirected = false
      const binding = this.account.current()
      if (this.disposed || this.offline || !binding) return
      this.ensureRefresh(operation, binding)
    }, step)
  }

  /** 取消待发重试和等待期限，保留退避次数。 */
  private disarmRetry(operation: Operation): void {
    const slot = this.retries[operation]
    if (slot.timer !== null) clearTimeout(slot.timer)
    slot.timer = null
    slot.dueAt = 0
    slot.serverDirected = false
  }

  private resetRetry(operation: Operation): void {
    this.disarmRetry(operation)
    this.retries[operation].attempt = 0
  }

  private cancelRequests(): void {
    const entitlement = this.entitlementPending
    const balance = this.balancePending
    this.entitlementPending = null
    this.balancePending = null
    entitlement?.controller.abort()
    balance?.controller.abort()
  }

  /** 断网或换绑时停止定时请求。服务端给出的等待期限在重连后仍有效。 */
  private pauseRefreshes(): void {
    this.schedule.stop()
    if (this.refreshTimer !== null) {
      clearTimeout(this.refreshTimer)
      this.refreshTimer = null
    }
    for (const slot of Object.values(this.retries)) {
      if (slot.timer !== null) clearTimeout(slot.timer)
      slot.timer = null
      slot.attempt = 0
      if (!slot.serverDirected) slot.dueAt = 0
    }
  }

  private clearTimers(): void {
    if (this.stateTimer !== null) {
      clearTimeout(this.stateTimer)
      this.stateTimer = null
    }
    this.pauseRefreshes()
  }

  private scheduleTimers(view: EntitlementView): void {
    if (this.stateTimer !== null) {
      clearTimeout(this.stateTimer)
      this.stateTimer = null
    }
    if (this.refreshTimer !== null) {
      clearTimeout(this.refreshTimer)
      this.refreshTimer = null
    }
    if (this.disposed) return
    const now = this.now()
    const boundary = view.state === 'valid' ? view.expiresAt : view.state === 'grace' ? view.graceUntil : null
    if (boundary !== null) {
      const delay = Math.min(MAX_TIMEOUT_MS, Math.max(0, boundary - now))
      this.stateTimer = setTimeout(() => {
        this.stateTimer = null
        if (!this.disposed) this.emitChanged()
      }, delay)
    }
    const binding = this.account.current()
    const expiresAt = view.expiresAt
    // 只有带到期时间的状态（valid、grace、expired）需要自动换新。
    if (!binding || binding !== this.activeBinding || this.offline || expiresAt === null) return
    if (this.entitlementPending || this.retries.entitlement.timer !== null) return
    const target = expiresAt - this.refreshLeadMs
    const last = this.lastEntitlementAttemptAt
    // 到点后请求过仍未换到更新的权益时按固定间隔复查，避免连续请求。
    const due = last !== null && last >= target ? last + this.maxRetryBackoffMs : target
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null
      if (this.disposed || this.offline || this.account.current() !== binding) return
      if (this.now() < due) {
        this.scheduleTimers(this.getState())
        return
      }
      this.refreshUnlessWaiting('entitlement', binding, false)
    }, Math.min(MAX_TIMEOUT_MS, Math.max(0, due - now)))
  }

  private emitChanged(): void {
    if (this.disposed) return
    const next = this.getState()
    if (sameView(this.lastPublished, next)) {
      this.scheduleTimers(next)
      return
    }
    this.lastPublished = next
    this.scheduleTimers(next)
    for (const wake of this.listeners) wake()
    this.ctx.emit('hua/entitlement/changed', next)
  }
}
