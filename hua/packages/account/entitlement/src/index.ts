/** Host 权益服务定义与可控的内存实现。 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@hua/db'
import { emptyEntitlements, type EntitlementView } from './types.ts'

export { emptyEntitlements, type EntitlementView } from './types.ts'
export { EntitlementCache, type EntitlementCacheOptions } from './cache.ts'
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

/** 只读权益与余额。余额只供展示，云端调用仍须由服务端授权。 */
export interface Entitlements {
  /** 同步读取当前状态，不访问网络。 */
  getState(): EntitlementView
  /** 先返回当前快照，后续返回最新变化，取消时结束。 */
  watch(signal: AbortSignal): AsyncIterable<EntitlementView>
  /** 免费刷新同一在线绑定的权益和余额，允许两项独立更新。 */
  refresh(signal: AbortSignal): Promise<EntitlementView>
  /** 仅允许有效期或宽限期内、同时在本地白名单和订阅功能集中的功能。 */
  allowsLocal(feature: LocalFeature): boolean
}

declare module '@deepseek-ai/cordis' {
  interface Context { entitlements: Entitlements }
}

/** 仅接受已脱敏的测试数据，不读取凭据、磁盘或网络。 */
export interface FakeEntitlementOptions {
  readonly localFeatures?: readonly LocalFeature[]
  readonly now?: () => number
  readonly refresh?: (signal: AbortSignal) => Promise<EntitlementView>
}

/** 每个实例表示一个账号的视图。切换账号时用 publish 替换旧快照或用 clear 清空。 */
export class FakeEntitlements implements Entitlements {
  private snapshot = emptyEntitlements
  private readonly listeners = new Set<() => void>()
  private readonly localFeatures: ReadonlySet<LocalFeature>
  private readonly now: () => number
  private readonly read: FakeEntitlementOptions['refresh']
  private pending: { result: Promise<EntitlementView>; controller: AbortController; readers: number } | null = null

  constructor(options: FakeEntitlementOptions = {}) {
    this.localFeatures = new Set(options.localFeatures)
    this.now = options.now ?? Date.now
    this.read = options.refresh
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

  /** 发布一次完整快照，使已在途的旧结果失效。 */
  publish(view: EntitlementView): void {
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

  /** 模拟退出或撤销。 */
  clear(): void { this.publish(emptyEntitlements) }
}

/** Host 权益插件，仅持有本机缓存。 */
export const name = 'hua-entitlement'
export const inject = ['huaDb']

/** 权益模块的最高 SQLite 迁移版本。 */
export const SCHEMA_VERSION = 1

/** 注册本机缓存迁移，卸载插件时释放注册。 */
export function apply(ctx: Context): void {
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
}
