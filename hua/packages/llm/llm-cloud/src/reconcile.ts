/** 结果未知的对话调用按原键免费查账，直到账务离开冻结状态（CLD-CLIENT §3.4、§8）。 */

import { AccountError, CloudHttpError, type AccountBinding, type CloudAccess } from '@hua/account'
import type { CloudBillingChangedEvent } from '@hua/entitlement'
import type { CloudChatCallSnapshot } from './protocol.ts'

const MAX_TIMEOUT_MS = 2_147_483_647

/** 断流后查账的次数与退避时间。 */
export interface ChatLookupPolicy {
  /** 每个调用键最多查询的次数。 */
  readonly maxAttempts: number
  /** 第一次查询立即发出，之后的等待从该值起逐次加倍（毫秒）。 */
  readonly initialDelayMs: number
  /** 加倍等待的上限（毫秒）。不限制服务端的 Retry-After。 */
  readonly maxDelayMs: number
}

/** 默认合计等待约两分钟，覆盖网关在客户端断开后继续读取用量的时间。 */
export const DEFAULT_CHAT_LOOKUP_POLICY: ChatLookupPolicy = Object.freeze({
  maxAttempts: 8,
  initialDelayMs: 1_000,
  maxDelayMs: 60_000,
})

/**
 * 校验查账次数与退避时间。
 * @param policy - 装配方给出的部分设置。
 * @returns 补齐默认值后的设置。
 */
export function resolveChatLookupPolicy(policy: Partial<ChatLookupPolicy> = {}): ChatLookupPolicy {
  const resolved: ChatLookupPolicy = { ...DEFAULT_CHAT_LOOKUP_POLICY, ...policy }
  for (const [key, value] of Object.entries(resolved)) {
    if (!Number.isSafeInteger(value) || value < 1 || value > MAX_TIMEOUT_MS) {
      throw new RangeError(`lookup.${key} must be an integer between 1 and ${MAX_TIMEOUT_MS}`)
    }
  }
  if (resolved.initialDelayMs > resolved.maxDelayMs) {
    throw new RangeError('lookup.initialDelayMs must not exceed lookup.maxDelayMs')
  }
  return resolved
}

/** `ChatReconciler` 所需的查询与通知。 */
export interface ChatReconcilerOptions {
  readonly account: Pick<CloudAccess, 'current'>
  readonly lookup: (idempotencyKey: string, signal: AbortSignal) => Promise<CloudChatCallSnapshot>
  readonly onBillingChanged: (event: CloudBillingChangedEvent) => void
  readonly policy: ChatLookupPolicy
}

function sameOwner(a: AccountBinding, b: AccountBinding | null): boolean {
  return b !== null && a.environment === b.environment && a.accountId === b.accountId
}

/** 登录失效或请求本身不合法时，再查也得不到账务。 */
function isFinal(error: unknown): boolean {
  if (error instanceof CloudHttpError) return error.status === 400 || error.status === 401 || error.status === 403
  return error instanceof AccountError && error.code === 'HUA_ACCOUNT_NOT_SIGNED_IN'
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const done = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
}

/**
 * 在后台查账，只发免费的 GET，从不重发付费请求。查询由 `lookup` 发出账务通知；
 * 始终查不到时另发一次 `unknown` 通知，让余额仍被刷新。换号、退出或卸载后停止。
 */
export class ChatReconciler {
  private readonly pending = new Map<string, Promise<void>>()
  private readonly lifecycle = new AbortController()

  constructor(private readonly options: ChatReconcilerOptions) {}

  /**
   * 开始查一个调用键，同一键在途时忽略。
   * @param binding - 发起该调用时的账号绑定。
   * @param idempotencyKey - 该调用的原键。
   */
  schedule(binding: AccountBinding, idempotencyKey: string): void {
    if (this.lifecycle.signal.aborted || this.pending.has(idempotencyKey)) return
    const run = this.run(binding, idempotencyKey)
      .catch(() => {
        // 账务通知的监听方抛错时放弃本键，调用方的原错误已经交付。
      })
      .finally(() => { this.pending.delete(idempotencyKey) })
    this.pending.set(idempotencyKey, run)
  }

  /** 中止等待与在途查询，并等全部结束。 */
  async dispose(): Promise<void> {
    this.lifecycle.abort()
    await Promise.all(this.pending.values())
  }

  private async run(binding: AccountBinding, idempotencyKey: string): Promise<void> {
    const { account, lookup, onBillingChanged, policy } = this.options
    const { signal } = this.lifecycle
    let found = false
    let backoffMs = policy.initialDelayMs
    let retryAfterMs = 0
    for (let attempt = 0; attempt < policy.maxAttempts; attempt++) {
      if (attempt > 0) {
        await delay(Math.max(backoffMs, retryAfterMs), signal)
        backoffMs = Math.min(backoffMs * 2, policy.maxDelayMs)
        retryAfterMs = 0
      }
      if (signal.aborted || !sameOwner(binding, account.current())) return
      try {
        const snapshot = await lookup(idempotencyKey, signal)
        found = true
        if (snapshot.billing.state !== 'held') return
      } catch (error) {
        if (isFinal(error)) break
        // 离线、限流和网关尚未记录该键都在退避后再查。
        if (error instanceof CloudHttpError) retryAfterMs = error.retryAfterMs ?? 0
      }
    }
    if (!found && !signal.aborted && sameOwner(binding, account.current())) {
      onBillingChanged({ operation: 'chat', reference: idempotencyKey, status: 'unknown' })
    }
  }
}
