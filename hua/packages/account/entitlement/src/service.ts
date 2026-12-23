/** Host 权益与余额同步服务：合并刷新、失效事件、定时器唤醒与 watch 流。 */
import type { Context } from '@deepseek-ai/cordis'
import { AccountError, type AccountBinding, type AccountSnapshot, type CloudAccess } from '@hua/account'
import type { HuaDb } from '@hua/db'
import { z } from 'zod'
import { EntitlementCache } from './cache.ts'
import { decimalAmount, type EntitlementKeys } from './token.ts'
import type { CloudBillingChangedEvent, EntitlementView } from './types.ts'

const MAX_TIMEOUT_MS = 2_147_483_647
const DEFAULT_REFRESH_LEAD_MS = 300_000
const DEFAULT_RETRY_BACKOFF_MS = 1_000
const DEFAULT_MAX_RETRY_BACKOFF_MS = 60_000
const DEFAULT_BILLING_DEDUPE_LIMIT = 256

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

/** Host 权益服务所需的账号绑定、授权读取与状态流。 */
export interface EntitlementAccount extends CloudAccess {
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
  /** 退避与 Retry-After 的上限（毫秒）。 */
  readonly maxRetryBackoffMs?: number
  /** 账务变化事件去重窗口容量。 */
  readonly billingDedupeLimit?: number
}

interface PendingTask {
  readonly binding: AccountBinding
  readonly controller: AbortController
  promise: Promise<number | null>
  dirty: boolean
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

function sameView(a: EntitlementView, b: EntitlementView): boolean {
  return a.state === b.state
    && a.refreshing === b.refreshing
    && a.offline === b.offline
    && a.plan === b.plan
    && a.expiresAt === b.expiresAt
    && a.graceUntil === b.graceUntil
    && a.balanceStale === b.balanceStale
    && a.error === b.error
    && sameFeatures(a.features, b.features)
    && sameQuotas(a.quotas, b.quotas)
    && sameBalance(a.balance, b.balance)
}

function parseRetryAfter(header: string | null, now: number, maxMs: number): number | null {
  if (!header) return null
  const trimmed = header.trim()
  if (/^[0-9]+$/.test(trimmed)) {
    const seconds = Number(trimmed)
    if (!Number.isFinite(seconds)) return maxMs
    return Math.min(maxMs, Math.max(0, seconds * 1000))
  }
  const dateMs = Date.parse(trimmed)
  if (!Number.isNaN(dateMs)) {
    return Math.min(maxMs, Math.max(0, dateMs - now))
  }
  return null
}

async function readJsonSafe(response: Response): Promise<{ ok: true; value: unknown } | { ok: false }> {
  let body: string
  try {
    body = await response.text()
  } catch {
    // 响应读取中断不暴露底层异常详情。
    return { ok: false }
  }
  try {
    return { ok: true, value: JSON.parse(body) }
  } catch {
    // 非法 JSON 不向上传递响应片段。
    return { ok: false }
  }
}

async function readErrorResponse(
  response: Response,
  now: number,
  retryBackoffMs: number,
  maxRetryBackoffMs: number,
  retryAttempt: number,
): Promise<{ code: string; retryDelayMs: number | null }> {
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
  const retryable = response.status === 429 || response.status === 503
  if (!retryable) return { code, retryDelayMs: null }
  const headerDelay = parseRetryAfter(response.headers.get('retry-after'), now, maxRetryBackoffMs)
  const backoff = Math.min(maxRetryBackoffMs, retryBackoffMs * (2 ** Math.min(retryAttempt, 20)))
  return { code, retryDelayMs: headerDelay ?? backoff }
}

function errorCodeFromThrown(error: unknown): string {
  if (error instanceof AccountError) return error.code
  return ERROR_ACCOUNT_UNAVAILABLE
}

/** 真实的 Host 权益服务实现，随 Cordis 生命周期管理订阅、请求与定时器。 */
export class CloudEntitlements {
  private readonly cache: EntitlementCache
  private readonly account: EntitlementAccount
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
  private entitlementPending: PendingTask | null = null
  private balancePending: PendingTask | null = null
  private stateTimer: ReturnType<typeof setTimeout> | null = null
  private refreshTimer: ReturnType<typeof setTimeout> | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private retryDueAt = 0
  private retryAttempt = 0
  private retryEntitlement = false
  private retryBalance = false
  private proactiveKey: string | null = null
  private lastPublished: EntitlementView

  constructor(private readonly ctx: Context, options: CloudEntitlementsOptions) {
    this.account = options.account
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
    this.lastPublished = this.getState()
    ctx.effect(() => {
      const stopBilling = ctx.on('hua/cloud/billing-changed', event => { this.handleBillingChanged(event) })
      const watcher = this.watchAccount(this.lifecycle.signal)
      this.scheduleTimers(this.lastPublished)
      return async () => {
        this.disposed = true
        stopBilling()
        this.lifecycle.abort()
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
    if (this.clearFailed && view.error === null) {
      return Object.freeze({ ...view, error: ERROR_CACHE_UNAVAILABLE })
    }
    return view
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
    const entitlement = this.ensureEntitlementRefresh(binding)
    const balance = this.ensureBalanceRefresh(binding)
    const combined = Promise.all([entitlement.promise, balance.promise]).then(() => this.getState())
    const cancelled = Promise.withResolvers<never>()
    const abort = (): void => { cancelled.reject(signal.reason) }
    signal.addEventListener('abort', abort, { once: true })
    try {
      return await Promise.race([combined, cancelled.promise])
    } finally {
      signal.removeEventListener('abort', abort)
    }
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
      this.billingSeen.clear()
      this.retryAttempt = 0
      this.proactiveKey = null
      this.offline = false
      this.activeBinding = null
      if (hadBinding) this.clearCacheSafely()
      this.accountPhase = snapshot.phase
      this.emitChanged()
      return
    }

    if (snapshot.phase === 'offline') {
      const switched = binding !== this.activeBinding
      this.cancelRequests()
      this.clearRefreshAndRetryTimers()
      this.offline = true
      this.accountPhase = 'offline'
      if (switched) {
        this.billingSeen.clear()
        this.retryAttempt = 0
        this.proactiveKey = null
        this.activeBinding = binding
        void this.loadCache(binding)
      } else {
        this.cache.markBalanceStale()
      }
      this.emitChanged()
      return
    }

    if (snapshot.phase === 'signed-in') {
      const switched = binding !== this.activeBinding
      const reconnected = this.accountPhase === 'offline' && !switched
      this.offline = false
      this.accountPhase = 'signed-in'
      if (switched) {
        this.cancelRequests()
        this.clearRefreshAndRetryTimers()
        this.billingSeen.clear()
        this.retryAttempt = 0
        this.proactiveKey = null
        this.activeBinding = binding
        this.clearFailed = false
        void this.loadCache(binding)
        void this.triggerBoth(binding)
      } else if (reconnected) {
        this.retryAttempt = 0
        this.clearRefreshAndRetryTimers()
        void this.triggerBoth(binding)
      }
      this.emitChanged()
      return
    }

    this.accountPhase = snapshot.phase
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

  private clearCacheSafely(): void {
    try {
      this.cache.clear()
      this.clearFailed = false
    } catch {
      // SQLite 删除失败时保留 pendingDeletion，待下次加载或刷新时重试。
      this.clearFailed = true
    }
  }

  private handleBillingChanged(event: CloudBillingChangedEvent): void {
    if (this.disposed || this.offline) return
    const binding = this.account.current()
    if (!binding) return
    if (typeof event.operation !== 'string' || !event.operation
      || typeof event.reference !== 'string' || !event.reference
      || typeof event.status !== 'string' || !event.status) return
    if (binding !== this.activeBinding) {
      this.billingSeen.clear()
      this.activeBinding = binding
    }
    const key = `${event.operation}\0${event.reference}\0${event.status}`
    if (this.billingSeen.has(key)) return
    this.billingSeen.add(key)
    if (this.billingSeen.size > this.billingDedupeLimit) {
      const oldest = this.billingSeen.values().next().value
      if (oldest !== undefined) this.billingSeen.delete(oldest)
    }
    if (this.balancePending?.binding === binding) {
      this.balancePending.dirty = true
      return
    }
    void this.ensureBalanceRefresh(binding).promise
  }

  private async triggerBoth(binding: AccountBinding): Promise<void> {
    if (this.disposed || this.offline || this.account.current() !== binding) return
    const entitlement = this.ensureEntitlementRefresh(binding)
    const balance = this.ensureBalanceRefresh(binding)
    await Promise.all([entitlement.promise, balance.promise])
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
      promise: Promise.resolve(null),
    }
    this.entitlementPending = task
    task.promise = this.runEntitlementRefresh(binding, signal).finally(() => {
      if (this.entitlementPending === task) this.entitlementPending = null
      if (!this.disposed && this.account.current() === binding) this.emitChanged()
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
      promise: Promise.resolve(null),
    }
    this.balancePending = task
    task.promise = this.runBalanceRefresh(binding, signal).finally(() => {
      const shouldRerun = task.dirty
      if (this.balancePending === task) this.balancePending = null
      if (!this.disposed && this.account.current() === binding) {
        this.emitChanged()
        if (shouldRerun && !this.offline) void this.ensureBalanceRefresh(binding).promise
      }
    })
    this.emitChanged()
    return task
  }

  private isDisposed(): boolean {
    return this.disposed
  }

  private isInactive(signal: AbortSignal): boolean {
    return signal.aborted || this.disposed
  }

  private isStale(binding: AccountBinding, signal: AbortSignal): boolean {
    return signal.aborted || this.disposed || this.account.current() !== binding
  }

  private async runEntitlementRefresh(binding: AccountBinding, signal: AbortSignal): Promise<number | null> {
    let ticket
    try {
      ticket = this.cache.beginRefresh()
    } catch {
      this.clearFailed = true
      return null
    }
    if (!ticket || ticket.binding !== binding) return null
    let response: Response
    try {
      response = await this.account.request(binding, { name: 'getEntitlements' }, signal)
    } catch (error) {
      if (this.isStale(binding, signal)) return null
      ticket.fail(errorCodeFromThrown(error))
      return null
    }
    if (this.isStale(binding, signal)) return null
    if (!response.ok) {
      const { code, retryDelayMs } = await readErrorResponse(
        response, this.now(), this.retryBackoffMs, this.maxRetryBackoffMs, this.retryAttempt,
      )
      if (this.isStale(binding, signal)) return null
      ticket.fail(code)
      if (retryDelayMs !== null) this.scheduleRetry(retryDelayMs, true, false)
      return retryDelayMs
    }
    const parsed = await readJsonSafe(response)
    if (this.isStale(binding, signal)) return null
    const result = parsed.ok ? entitlementResponseSchema.safeParse(parsed.value) : null
    if (!result?.success) {
      ticket.fail(ERROR_INVALID)
      return null
    }
    const accepted = await ticket.accept(result.data.token)
    if (accepted && !this.isDisposed() && this.account.current() === binding) {
      this.retryEntitlement = false
      if (!this.retryBalance) this.retryAttempt = 0
    }
    return null
  }

  private async runBalanceRefresh(binding: AccountBinding, signal: AbortSignal): Promise<number | null> {
    let ticket
    try {
      ticket = this.cache.beginBalanceRefresh()
    } catch {
      this.clearFailed = true
      return null
    }
    if (!ticket || ticket.binding !== binding) return null
    let response: Response
    try {
      response = await this.account.request(binding, { name: 'getBillingOverview' }, signal)
    } catch (error) {
      if (this.isStale(binding, signal)) return null
      ticket.fail(errorCodeFromThrown(error))
      return null
    }
    if (this.isStale(binding, signal)) return null
    if (!response.ok) {
      const { code, retryDelayMs } = await readErrorResponse(
        response, this.now(), this.retryBackoffMs, this.maxRetryBackoffMs, this.retryAttempt,
      )
      if (this.isStale(binding, signal)) return null
      ticket.fail(code)
      if (retryDelayMs !== null) this.scheduleRetry(retryDelayMs, false, true)
      return retryDelayMs
    }
    const parsed = await readJsonSafe(response)
    if (this.isStale(binding, signal)) return null
    const result = parsed.ok ? billingResponseSchema.safeParse(parsed.value) : null
    if (!result?.success) {
      ticket.fail(ERROR_INVALID)
      return null
    }
    const accepted = ticket.accept({
      total: result.data.balance,
      held: result.data.held,
      available: result.data.available,
      usedThisMonth: result.data.monthly_usage,
      asOf: this.now(),
    })
    if (accepted && !this.isDisposed() && this.account.current() === binding) {
      this.retryBalance = false
      if (!this.retryEntitlement) this.retryAttempt = 0
    }
    return null
  }

  private scheduleRetry(delayMs: number, entitlement: boolean, balance: boolean): void {
    if (this.disposed || this.offline || !this.account.current()) return
    this.retryEntitlement = this.retryEntitlement || entitlement
    this.retryBalance = this.retryBalance || balance
    this.retryAttempt += 1
    const wait = Math.min(MAX_TIMEOUT_MS, Math.max(0, delayMs))
    const dueAt = this.now() + wait
    if (this.retryTimer !== null && dueAt <= this.retryDueAt) return
    if (this.retryTimer !== null) clearTimeout(this.retryTimer)
    this.retryDueAt = dueAt
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.retryDueAt = 0
      if (this.disposed || this.offline) return
      const binding = this.account.current()
      if (!binding) return
      const wantEntitlement = this.retryEntitlement
      const wantBalance = this.retryBalance
      this.retryEntitlement = false
      this.retryBalance = false
      if (wantEntitlement) void this.ensureEntitlementRefresh(binding).promise
      if (wantBalance) void this.ensureBalanceRefresh(binding).promise
    }, wait)
  }

  private cancelRequests(): void {
    const entitlement = this.entitlementPending
    const balance = this.balancePending
    this.entitlementPending = null
    this.balancePending = null
    entitlement?.controller.abort()
    balance?.controller.abort()
  }

  private clearRefreshAndRetryTimers(): void {
    if (this.refreshTimer !== null) {
      clearTimeout(this.refreshTimer)
      this.refreshTimer = null
    }
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    this.retryDueAt = 0
    this.retryEntitlement = false
    this.retryBalance = false
  }

  private clearTimers(): void {
    if (this.stateTimer !== null) {
      clearTimeout(this.stateTimer)
      this.stateTimer = null
    }
    this.clearRefreshAndRetryTimers()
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
    if (!binding || this.offline || view.state !== 'valid' || expiresAt === null) return
    const proactiveKey = `${binding.generation}:${expiresAt}`
    if (this.proactiveKey === proactiveKey) return
    const target = expiresAt - this.refreshLeadMs
    const delay = Math.min(MAX_TIMEOUT_MS, Math.max(0, target - now))
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null
      if (this.disposed || this.offline) return
      const current = this.account.current()
      if (current !== binding) return
      if (this.now() < target) {
        this.scheduleTimers(this.getState())
        return
      }
      this.proactiveKey = proactiveKey
      void this.ensureEntitlementRefresh(binding).promise
    }, delay)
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
