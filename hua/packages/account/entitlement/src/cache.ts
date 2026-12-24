/** Host 的权益与余额缓存。网络请求由调用方持有，SQLite 保存签名原文与已校验余额 JSON。 */
import type { AccountBinding, CloudAccess } from '@hua/account'
import type { HuaDb } from '@hua/db'
import { uuidv7 } from '@hua/ids'
import { z } from 'zod'
import { decimalAmount, entitlementState, verifyEntitlement, type EntitlementKeys, type VerifiedEntitlement } from './token.ts'
import { emptyEntitlements, type EntitlementBalance, type EntitlementView } from './types.ts'

const invalid = 'HUA_ENTITLEMENT_INVALID'
const clockSkew = 'HUA_ENTITLEMENT_CLOCK_SKEW'
const unavailable = 'HUA_ENTITLEMENT_CACHE_UNAVAILABLE'
const scope = 'environment = ? AND subject = ? AND account_id = ?'
type Source = 'load' | 'refresh'

const storedBalanceSchema = z.object({
  total: decimalAmount,
  held: decimalAmount,
  available: decimalAmount,
  usedThisMonth: decimalAmount,
  asOf: z.int().nonnegative().max(Number.MAX_SAFE_INTEGER),
})

function identity(binding: AccountBinding): string[] {
  return [binding.environment, binding.userId, binding.accountId]
}

/** 两次登录绑定是否属于同一环境、用户与账号。断网重连只更换登录代次。 */
export function sameAccount(a: AccountBinding, b: AccountBinding): boolean {
  return a.environment === b.environment && a.userId === b.userId && a.accountId === b.accountId
}

function freezeBalance(value: EntitlementBalance): EntitlementBalance {
  return Object.freeze({
    total: value.total,
    held: value.held,
    available: value.available,
    usedThisMonth: value.usedThisMonth,
    asOf: value.asOf,
  })
}

function parseStoredBalance(raw: string): EntitlementBalance | null {
  let decoded: unknown
  try {
    decoded = JSON.parse(raw)
  } catch {
    // 损坏的缓存 JSON 不向日志或调用方透出原始内容。
    return null
  }
  const result = storedBalanceSchema.safeParse(decoded)
  return result.success ? freezeBalance(result.data) : null
}

/** 公钥由 Host 根据受信环境选择。时钟返回 Unix 毫秒。 */
export interface EntitlementCacheOptions {
  readonly db: HuaDb
  readonly account: Pick<CloudAccess, 'current'>
  readonly keysFor: (environment: string) => EntitlementKeys
  readonly now?: () => number
  readonly localFeatures?: readonly string[]
}

/** 单次联网权益刷新句柄。 */
export interface EntitlementRefreshTicket {
  readonly binding: AccountBinding
  accept(token: string): Promise<boolean>
  fail(code: string): void
}

/** 单次联网余额刷新句柄。 */
export interface BalanceRefreshTicket {
  readonly binding: AccountBinding
  accept(balance: EntitlementBalance): boolean
  fail(code: string): void
}

/** 每个 Host 持有一个实例。绑定变化时调用 load，退出或撤销时调用 clear，账号服务报告 signed-out 时调用 clearAll。同一账号换绑保留缓存。 */
export class EntitlementCache {
  private binding: AccountBinding | null = null
  private value: VerifiedEntitlement | null = null
  private balance: EntitlementBalance | null = null
  private balanceStale = true
  private readonly errors: Record<Source, string | null> = { load: null, refresh: null }
  private readonly balanceErrors: Record<Source, string | null> = { load: null, refresh: null }
  private readonly revisions = { load: 0, refresh: 0, balanceLoad: 0, balanceRefresh: 0 }
  private pendingDeletion: AccountBinding | 'all' | null = null
  private readonly now: () => number
  private readonly local: ReadonlySet<string>

  constructor(private readonly options: EntitlementCacheOptions) {
    this.now = options.now ?? Date.now
    this.local = new Set(options.localFeatures)
  }

  /** 只读内存，绑定失效或换号后立即隐藏旧值。同一账号换绑后余额在下次读取成功前标记过期。 */
  getState(offline = false, refreshing = false): EntitlementView {
    const base = { ...emptyEntitlements, offline, refreshing }
    const binding = this.options.account.current()
    if (binding !== this.binding && (!binding || !this.binding || !sameAccount(binding, this.binding))) {
      return Object.freeze(base)
    }
    const value = this.value
    const balance = this.balance
    const balanceStale = binding !== this.binding || this.balanceStale
    const entitlementError = this.errors.refresh ?? this.errors.load
    const balanceError = this.balanceErrors.refresh ?? this.balanceErrors.load
    const error = entitlementError ?? balanceError
    if (!value) {
      return Object.freeze({
        ...base,
        state: entitlementError === invalid || entitlementError === clockSkew ? 'invalid' : 'empty',
        balance,
        balanceStale,
        error,
      })
    }
    const state = entitlementState(value, this.now())
    if (state === 'invalid') {
      return Object.freeze({ ...base, state, balance, balanceStale, error: clockSkew })
    }
    const { expiresAt, graceUntil, plan, features, quotas } = value
    return Object.freeze({
      ...base,
      state,
      expiresAt,
      graceUntil,
      plan,
      features,
      quotas,
      balance,
      balanceStale,
      error,
    })
  }

  /** 仅供本地订阅功能判断。 */
  allowsLocal(feature: string): boolean {
    const view = this.getState()
    return (view.state === 'valid' || view.state === 'grace') && this.local.has(feature) && view.features.includes(feature)
  }

  /** 从当前绑定的磁盘记录独立恢复权益与余额，保留联网错误。没有已确认身份时不查询。 */
  async load(): Promise<void> {
    const binding = this.current()
    if (!binding) return
    const loadEntitlement = !this.unsaved
    const loadBalance = !this.balanceUnsaved
    if (!loadEntitlement && !loadBalance) return
    const revision = ++this.revisions.load
    const balanceRevision = ++this.revisions.balanceLoad
    let entitlementRow: Record<string, unknown> | undefined
    let balanceRow: Record<string, unknown> | undefined
    let readFailed = false
    try {
      this.options.db.read(tx => {
        if (loadEntitlement) {
          entitlementRow = tx.get(
            `SELECT payload FROM cloud_cache WHERE ${scope} AND kind = 'entitlement'`, identity(binding))
        }
        if (loadBalance) {
          balanceRow = tx.get(
            `SELECT payload FROM cloud_cache WHERE ${scope} AND kind = 'balance'`, identity(binding))
        }
      })
    } catch {
      readFailed = true
    }
    if (readFailed) {
      if (loadEntitlement && revision === this.revisions.load && binding === this.options.account.current()) {
        this.errors.load = unavailable
      }
      if (loadBalance && balanceRevision === this.revisions.balanceLoad && binding === this.options.account.current()) {
        this.balanceErrors.load = unavailable
        this.balanceStale = true
      }
      return
    }
    if (loadBalance && balanceRevision === this.revisions.balanceLoad && binding === this.options.account.current()) {
      if (balanceRow !== undefined) {
        const parsed = parseStoredBalance(String(balanceRow.payload))
        if (!parsed) {
          this.balanceErrors.load = invalid
          this.balanceStale = true
        } else {
          this.balance = parsed
          this.balanceErrors.load = null
          this.balanceStale = true
        }
      }
    }
    if (loadEntitlement && entitlementRow !== undefined) {
      await this.acceptEntitlement(binding, 'load', revision, String(entitlementRow.payload))
    }
  }

  /** 发权益请求前取得绑定与一次性回调。新请求、换号或清理都会使旧回调失效。 */
  beginRefresh(): EntitlementRefreshTicket | null {
    const binding = this.current()
    if (!binding) return null
    const revision = ++this.revisions.refresh
    return {
      binding,
      accept: token => this.acceptEntitlement(binding, 'refresh', revision, token),
      fail: code => {
        if (revision !== this.revisions.refresh || binding !== this.options.account.current()) return
        this.revisions.refresh++
        if (!this.unsaved) this.errors.refresh = code
      },
    }
  }

  /** 发余额请求前取得绑定与一次性回调。新请求、换号或清理都会使旧回调失效。 */
  beginBalanceRefresh(): BalanceRefreshTicket | null {
    const binding = this.current()
    if (!binding) return null
    const revision = ++this.revisions.balanceRefresh
    return {
      binding,
      accept: balance => this.acceptBalance(binding, revision, balance),
      fail: code => {
        if (revision !== this.revisions.balanceRefresh || binding !== this.options.account.current()) return
        this.revisions.balanceRefresh++
        this.balanceStale = true
        if (!this.balanceUnsaved) this.balanceErrors.refresh = code
      },
    }
  }

  /** 离线或暂停时将当前余额标记为过期。 */
  markBalanceStale(): void {
    if (this.options.account.current() !== this.binding) return
    this.balanceStale = true
  }

  /** 与 clear 相同，但删除所有账号的私有行，只保留公共目录。冷启动时旧会话失效不会留下绑定。 */
  clearAll(): void {
    this.pendingDeletion = 'all'
    this.clear()
  }

  /** 先使旧请求和内存失效，再删除该绑定的权益与余额。清理失败由调用方处理。 */
  clear(): void {
    const previous = this.pendingDeletion ?? this.binding
    this.revisions.load++
    this.revisions.refresh++
    this.revisions.balanceLoad++
    this.revisions.balanceRefresh++
    this.binding = null
    this.value = null
    this.balance = null
    this.balanceStale = true
    this.errors.load = null
    this.errors.refresh = null
    this.balanceErrors.load = null
    this.balanceErrors.refresh = null
    if (previous) {
      this.pendingDeletion = previous
      this.options.db.transaction(tx => previous === 'all'
        ? tx.run(`DELETE FROM cloud_cache WHERE kind <> 'catalog'`)
        : tx.run(`DELETE FROM cloud_cache WHERE ${scope} AND kind IN ('entitlement', 'balance')`, identity(previous)))
      this.pendingDeletion = null
    }
  }

  private get unsaved(): boolean {
    return this.errors.refresh === unavailable
  }

  private get balanceUnsaved(): boolean {
    return this.balanceErrors.refresh === unavailable
  }

  private current(): AccountBinding | null {
    const binding = this.options.account.current()
    if (this.pendingDeletion || binding !== this.binding) {
      if (!this.pendingDeletion && binding && this.binding && sameAccount(binding, this.binding)) {
        this.rebind(binding)
      } else {
        this.clear()
        this.binding = binding
      }
    }
    return binding
  }

  /** 同一账号的新登录代次：作废旧请求，保留内存值、错误与磁盘记录。 */
  private rebind(binding: AccountBinding): void {
    this.revisions.load++
    this.revisions.refresh++
    this.revisions.balanceLoad++
    this.revisions.balanceRefresh++
    this.binding = binding
    this.balanceStale = true
  }

  private async acceptEntitlement(binding: AccountBinding, source: Source, revision: number, token: string): Promise<boolean> {
    const active = () => revision === this.revisions[source] && binding === this.options.account.current()
    if (!active()) return false
    const value = await verifyEntitlement(token, binding, this.options.keysFor(binding.environment), this.now)
    if (!active()) return false
    this.revisions[source]++
    if (typeof value === 'string') {
      if (!this.unsaved) this.errors[source] = value
      return false
    }
    this.value = value
    this.errors.load = null
    if (source === 'load') return true
    // 即使写盘失败，仍在验签的磁盘旧值也不能覆盖已确认的降档。
    this.revisions.load++
    this.persistPrivateRow(binding, 'entitlement', token, () => { this.errors.refresh = null }, () => { this.errors.refresh = unavailable })
    return true
  }

  private acceptBalance(binding: AccountBinding, revision: number, next: EntitlementBalance): boolean {
    if (revision !== this.revisions.balanceRefresh || binding !== this.options.account.current()) return false
    this.revisions.balanceRefresh++
    const result = storedBalanceSchema.safeParse(next)
    if (!result.success) {
      this.balanceStale = true
      if (!this.balanceUnsaved) this.balanceErrors.refresh = invalid
      return false
    }
    const frozen = freezeBalance(result.data)
    this.balance = frozen
    this.balanceStale = false
    this.balanceErrors.load = null
    this.revisions.balanceLoad++
    this.persistPrivateRow(
      binding,
      'balance',
      JSON.stringify(frozen),
      () => { this.balanceErrors.refresh = null },
      () => { this.balanceErrors.refresh = unavailable },
    )
    return true
  }

  private persistPrivateRow(
    binding: AccountBinding,
    kind: 'entitlement' | 'balance',
    payload: string,
    onSaved: () => void,
    onFailed: () => void,
  ): void {
    const now = this.now()
    try {
      this.options.db.transaction(tx => tx.run(`
        INSERT INTO cloud_cache (id, environment, subject, account_id, kind, payload, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(environment, subject, account_id, kind)
        DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at
      `, [uuidv7(), ...identity(binding), kind, payload, now, now]))
      onSaved()
    } catch {
      onFailed()
      // 写入失败时尽量删除旧记录，避免下次启动恢复过期状态。
      try {
        this.options.db.transaction(tx => tx.run(
          `DELETE FROM cloud_cache WHERE ${scope} AND kind = ?`, [...identity(binding), kind]))
      } catch {
        // 磁盘仍不可写时仅使用本次内存值，保留缓存不可用错误。
        return
      }
    }
  }
}
