/** Host 的权益缓存。网络请求由调用方持有，SQLite 只保存签名原文。 */
import type { AccountBinding, CloudAccess } from '@hua/account'
import type { HuaDb } from '@hua/db'
import { uuidv7 } from '@hua/ids'
import { entitlementState, verifyEntitlement, type EntitlementKeys, type VerifiedEntitlement } from './token.ts'
import { emptyEntitlements, type EntitlementView } from './types.ts'

const invalid = 'HUA_ENTITLEMENT_INVALID'
const unavailable = 'HUA_ENTITLEMENT_CACHE_UNAVAILABLE'
const scope = 'environment = ? AND subject = ? AND account_id = ?'
type Source = 'load' | 'refresh'

function identity(binding: AccountBinding): string[] {
  return [binding.environment, binding.userId, binding.accountId]
}

/** 公钥由 Host 根据受信环境选择。时钟返回 Unix 毫秒。 */
export interface EntitlementCacheOptions {
  readonly db: HuaDb
  readonly account: Pick<CloudAccess, 'current'>
  readonly keysFor: (environment: string) => EntitlementKeys
  readonly now?: () => number
  readonly localFeatures?: readonly string[]
}

/** 每个 Host 持有一个实例。绑定变化时调用 load，退出或撤销时调用 clear。 */
export class EntitlementCache {
  private binding: AccountBinding | null = null
  private value: VerifiedEntitlement | null = null
  private readonly errors: Record<Source, typeof invalid | typeof unavailable | null> = { load: null, refresh: null }
  private readonly revisions = { load: 0, refresh: 0 }
  private pendingDeletion: AccountBinding | null = null
  private readonly now: () => number
  private readonly local: ReadonlySet<string>

  constructor(private readonly options: EntitlementCacheOptions) {
    this.now = options.now ?? Date.now
    this.local = new Set(options.localFeatures)
  }

  /** 只读内存，绑定失效后立即隐藏旧值。 */
  getState(offline = false): EntitlementView {
    const base = { ...emptyEntitlements, offline }
    if (this.options.account.current() !== this.binding) return Object.freeze(base)
    const value = this.value
    const error = this.errors.refresh ?? this.errors.load
    if (!value) return Object.freeze({ ...base, state: error === invalid ? 'invalid' : 'empty', error })
    const state = entitlementState(value, this.now())
    if (state === 'invalid') return Object.freeze({ ...base, state, error: invalid })
    const { expiresAt, graceUntil, plan, features, quotas } = value
    return Object.freeze({ ...base, state, expiresAt, graceUntil, plan, features, quotas, error })
  }

  /** 仅供本地订阅功能判断。 */
  allowsLocal(feature: string): boolean {
    const view = this.getState()
    return (view.state === 'valid' || view.state === 'grace') && this.local.has(feature) && view.features.includes(feature)
  }

  /** 从当前绑定的磁盘记录恢复，保留联网验签错误。没有已确认身份时不查询。 */
  async load(): Promise<void> {
    const binding = this.current()
    if (!binding || this.unsaved) return
    const revision = ++this.revisions.load
    let row
    try {
      row = this.options.db.read(tx => tx.get(
        `SELECT payload FROM cloud_cache WHERE ${scope} AND kind = 'entitlement'`, identity(binding)))
    } catch {
      this.errors.load = unavailable
      return
    }
    if (row) await this.accept(binding, 'load', revision, String(row.payload))
  }

  /** 发请求前取得绑定与一次性回调。新请求、换号或清理都会使旧回调失效。 */
  beginRefresh(): { binding: AccountBinding; accept: (token: string) => Promise<void> } | null {
    const binding = this.current()
    if (!binding) return null
    const revision = ++this.revisions.refresh
    return { binding, accept: token => this.accept(binding, 'refresh', revision, token) }
  }

  /** 先使旧请求和内存失效，再删除该绑定的权益与余额。清理失败由调用方处理。 */
  clear(): void {
    const previous = this.pendingDeletion ?? this.binding
    this.revisions.load++
    this.revisions.refresh++
    this.binding = null
    this.value = null
    this.errors.load = null
    this.errors.refresh = null
    if (previous) {
      this.pendingDeletion = previous
      this.options.db.transaction(tx => tx.run(
        `DELETE FROM cloud_cache WHERE ${scope} AND kind IN ('entitlement', 'balance')`, identity(previous)))
      this.pendingDeletion = null
    }
  }

  private get unsaved(): boolean {
    return this.errors.refresh === unavailable
  }

  private current(): AccountBinding | null {
    const binding = this.options.account.current()
    if (this.pendingDeletion || binding !== this.binding) {
      this.clear()
      this.binding = binding
    }
    return binding
  }

  private async accept(binding: AccountBinding, source: Source, revision: number, token: string): Promise<void> {
    const active = () => revision === this.revisions[source] && binding === this.options.account.current()
    if (!active()) return
    const value = await verifyEntitlement(token, binding, this.options.keysFor(binding.environment), this.now)
    if (!active()) return
    this.revisions[source]++
    if (!value) {
      if (!this.unsaved) this.errors[source] = invalid
      return
    }
    this.value = value
    this.errors.load = null
    if (source === 'load') return
    // 即使写盘失败，仍在验签的磁盘旧值也不能覆盖已确认的降档。
    this.revisions.load++
    const now = this.now()
    try {
      this.options.db.transaction(tx => tx.run(`
        INSERT INTO cloud_cache (id, environment, subject, account_id, kind, payload, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'entitlement', ?, ?, ?)
        ON CONFLICT(environment, subject, account_id, kind)
        DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at
      `, [uuidv7(), ...identity(binding), token, now, now]))
      this.errors.refresh = null
    } catch {
      this.errors.refresh = unavailable
      // 降档写入失败时，尽量避免下次启动恢复旧套餐。
      try {
        this.options.db.transaction(tx => tx.run(
          `DELETE FROM cloud_cache WHERE ${scope} AND kind = 'entitlement'`, identity(binding)))
      } catch {
        // 磁盘仍不可写时仅使用本次内存值，保留缓存不可用错误。
        return
      }
    }
  }
}
