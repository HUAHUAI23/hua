import type { AccountMembership, QuotaKind } from '@mina/contracts/modules/growth'

import { HttpError } from '../../lib/http/http-error'
import { appLogger, type AppLogger } from '../../lib/logger/logger'
import type { QuotaCharge, QuotaRepository, TaskQuotaKind } from './quota.repository'

/**
 * How long a replica trusts "this account is out". Bounded, because a reward granted on
 * another replica or an administrator's change must reach this one without a broadcast.
 */
const EXHAUSTED_TTL_MS = 30_000
const RECENT_CALL_LIMIT = 10_000

const exhaustedMessageKeys = {
  image: 'api_error_quota_image_exhausted',
  video: 'api_error_quota_video_exhausted',
  token: 'api_error_quota_token_exhausted',
} as const
const quotaCodes = { image: 'QUOTA_IMAGE_EXHAUSTED', video: 'QUOTA_VIDEO_EXHAUSTED', token: 'QUOTA_TOKEN_EXHAUSTED' } as const

export const quotaExhausted = (kind: QuotaKind, resetsAt?: string) => new HttpError(429, quotaCodes[kind], {
  fallbackMessage: `The ${kind} allowance for this period is used up.`,
  messageKey: exhaustedMessageKeys[kind],
  ...(resetsAt ? { params: { resetsAt } } : {}),
})

/** The account has no membership and the platform requires one for work on its own keys. */
export const membershipRequired = () => new HttpError(402, 'MEMBERSHIP_REQUIRED', {
  fallbackMessage: 'A membership is required to use your own API keys. Your trial has ended or you have no membership yet.',
  messageKey: 'api_error_membership_required',
})

/**
 * Membership quotas for work on an account's own keys. Every limit is decided by one
 * conditional statement in PostgreSQL, so replicas never disagree and nothing has to be
 * kept in sync between them.
 *
 * Tasks are counted one unit each when they start and given back when they fail. Tokens
 * cannot be known up front, so a model call is let in while anything is left and charged
 * exactly what it used once it finishes. A window is therefore exceeded by at most the
 * calls already running when it ran out — and every token is counted. The process keeps
 * only a short-lived "this account is out" mark, so a user pressing generate repeatedly
 * costs nothing.
 *
 * Quota errors are deliberate; any other failure fails open, so a quota-store problem can
 * slow nobody's production down or stop it.
 *
 * While the growth switch is off nothing here is reached: callers test `enabled()` first and
 * keep their original code path.
 */
export class QuotaService {
  readonly #exhausted = new Map<string, number>()
  readonly #recentCalls = new Set<string>()
  #tierReady: Promise<void> | undefined

  constructor(
    private readonly repository: QuotaRepository,
    /** Growth on and enforcement not switched off; read on every call, never cached here. */
    private readonly active: () => boolean,
    private readonly options: {
      logger?: Pick<AppLogger, 'warn'>
      now?: () => number
      /** A membership is required; read on every refusal, never cached here. */
      requireMembership?: () => boolean
    } = {},
  ) {}

  /** Whether quotas apply right now. Callers branch on this before touching anything else. */
  enabled(): boolean { return this.active() }

  /** Counts one task against the account; throws when nothing is left. */
  async consumeTask(accountId: string, kind: TaskQuotaKind, tx?: import('../../db/client').MinaDbTransaction): Promise<QuotaCharge | undefined> {
    if (!this.active()) return undefined
    this.#assertNotMarked(accountId, kind)
    try {
      await this.#ensureTier()
      const take = async (repository: QuotaRepository) =>
        await repository.consumeWindow(accountId, kind, 1) ?? await repository.consumeGrant(accountId, kind, 1)
      // Isolate the quota write in a savepoint to preserve the existing fail-open policy.
      const charge = tx && this.repository.forTransaction
        ? await tx.transaction(nested => take(this.repository.forTransaction!(nested))) : await take(this.repository)
      if (charge) return charge
    } catch (error) {
      this.#logger.warn({ error, accountId, kind }, 'Quota check failed; allowing the task.')
      return undefined
    }
    throw await this.#markExhausted(accountId, kind)
  }

  /** Gives a failed or cancelled task's unit back to where it came from. Best effort. */
  async refundTask(accountId: string, kind: TaskQuotaKind, charge: QuotaCharge | undefined, taskId?: string): Promise<void> {
    if (!charge) return
    this.#exhausted.delete(`${accountId}:${kind}`)
    await (taskId && this.repository.refundOnce ? this.repository.refundOnce(accountId, kind, taskId)
      : this.repository.refund(accountId, kind, 1, charge)).catch(error => this.#logger.warn({ error, accountId, kind }, 'Quota refund failed.'))
  }

  /** Called before every BYOK model call: lets it in while the account has tokens left. */
  async assertTokens(accountId: string): Promise<void> {
    if (!this.active()) return
    this.#assertNotMarked(accountId, 'token')
    let available: boolean
    try {
      await this.#ensureTier()
      available = await this.repository.hasTokens(accountId)
    } catch (error) {
      this.#logger.warn({ error, accountId }, 'Token quota check failed; allowing the call.')
      return
    }
    if (!available) throw await this.#markExhausted(accountId, 'token')
  }

  /** Charges what a finished call used, however long it ran. Never throws: the call already happened. */
  async recordTokens(accountId: string, tokens: number | undefined, callId?: string): Promise<void> {
    if (!this.active() || !tokens || tokens <= 0) return
    if (callId) {
      // A trace write can be retried; the same call must not be charged twice.
      if (this.#recentCalls.has(callId)) return
      this.#recentCalls.add(callId)
      if (this.#recentCalls.size > RECENT_CALL_LIMIT) this.#recentCalls.delete(this.#recentCalls.values().next().value!)
    }
    await this.repository.spendTokens(accountId, Math.ceil(tokens))
      .catch(error => this.#logger.warn({ error, accountId, tokens }, 'Recording token usage failed.'))
  }

  async membership(accountId: string): Promise<AccountMembership> {
    const snapshot = await this.repository.snapshot(accountId)
    const { limits, window, bonus, access } = snapshot
    const requireMembership = this.options.requireMembership?.() ?? false
    if (!limits) return { access, enforced: this.active(), requireMembership, meters: [] }
    return {
      access,
      requireMembership,
      tier: {
        id: limits.tierId,
        name: limits.name,
        ...(limits.description ? { description: limits.description } : {}),
        windowHours: limits.windowHours,
        isDefault: limits.isDefault,
      },
      ...(limits.expiresAt ? { expiresAt: limits.expiresAt } : {}),
      enforced: this.active(),
      ...(window ? { window: { startedAt: window.startedAt, endsAt: window.endsAt } } : {}),
      meters: [
        { kind: 'image', used: window?.imagesUsed ?? 0, limit: limits.imageLimit, bonusRemaining: bonus.image },
        { kind: 'video', used: window?.videosUsed ?? 0, limit: limits.videoLimit, bonusRemaining: bonus.video },
        { kind: 'token', used: window?.tokensUsed ?? 0, limit: limits.tokenLimit, bonusRemaining: bonus.token },
      ],
      ...(bonus.nextExpiresAt ? { bonusExpiresAt: bonus.nextExpiresAt } : {}),
    }
  }

  /** Forget the local "out" mark for an account whose allowance just grew on this replica. */
  forget(accountId: string): void {
    for (const kind of ['image', 'video', 'token', 'membership'] as const) this.#exhausted.delete(`${accountId}:${kind}`)
  }

  /** Answers from this replica's recent "out" mark, if it still holds. */
  #assertNotMarked(accountId: string, kind: QuotaKind): void {
    if (this.#marked(`${accountId}:membership`)) throw membershipRequired()
    if (this.#marked(`${accountId}:${kind}`)) throw quotaExhausted(kind)
  }

  #marked(key: string): boolean {
    const until = this.#exhausted.get(key)
    if (until === undefined) return false
    if (until > this.#now()) return true
    this.#exhausted.delete(key)
    return false
  }

  /**
   * Every account must resolve to a tier, so a default one is seeded on the first counted use
   * after growth is switched on — once per process, never while growth is off.
   */
  #ensureTier(): Promise<void> {
    this.#tierReady ??= this.repository.ensureDefaultTier().catch(error => {
      this.#tierReady = undefined
      throw error
    })
    return this.#tierReady
  }

  async #markExhausted(accountId: string, kind: QuotaKind): Promise<HttpError> {
    // Out of allowance, or never had any: without a required membership there is no window to wait for.
    if (this.options.requireMembership?.() && !(await this.repository.hasMembership(accountId).catch(() => true))) {
      this.#exhausted.set(`${accountId}:membership`, this.#now() + EXHAUSTED_TTL_MS)
      return membershipRequired()
    }
    const resetsAt = await this.repository.windowEndsAt(accountId).catch(() => undefined)
    const until = Math.min(resetsAt ? Date.parse(resetsAt) : Number.POSITIVE_INFINITY, this.#now() + EXHAUSTED_TTL_MS)
    this.#exhausted.set(`${accountId}:${kind}`, until)
    return quotaExhausted(kind, resetsAt)
  }

  #now(): number { return (this.options.now ?? Date.now)() }
  get #logger(): Pick<AppLogger, 'warn'> { return this.options.logger ?? appLogger }
}
