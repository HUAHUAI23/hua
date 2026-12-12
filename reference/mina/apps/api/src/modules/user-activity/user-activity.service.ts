import {
  UserActivityQuerySchema,
  UserActivityUserQuerySchema,
  UserActivityVisitUsersQuerySchema,
  type UserActivityQuery,
  type UserActivityUserQuery,
  type UserActivityVisitUsersQuery,
} from '@mina/contracts/modules/admin'
import type { AuthActor } from '../accounts/auth-context'
import { assertOperator } from '../accounts/authorization'
import { HttpError } from '../../lib/http/http-error'
import type { UserActivityRepository, UserActivityWindow } from './user-activity.repository'

const DAY_MS = 86_400_000
const CACHE_TTL_MS = 30_000
const CACHE_LIMIT = 200

export class UserActivityService {
  readonly #cache = new Map<string, { expiresAt: number; value: unknown }>()
  readonly #inflight = new Map<string, Promise<unknown>>()
  readonly #requestWindows = new Map<string, { startedAt: number; count: number }>()

  constructor(private readonly repository: UserActivityRepository, private readonly now = () => new Date()) {}

  async overview(actor: AuthActor, raw: UserActivityQuery) {
    assertOperator(actor)
    this.limitRequests(actor.userId)
    const query = UserActivityQuerySchema.parse(raw)
    const asOf = this.now()
    const to = query.range === 'custom' ? query.to! : asOf.toISOString().slice(0, 10)
    const days = query.range === '7d' ? 7 : query.range === '90d' ? 90 : 30
    const from = query.range === 'custom' ? query.from! : new Date(Date.parse(`${to}T00:00:00Z`) - (days - 1) * DAY_MS).toISOString().slice(0, 10)
    const window: UserActivityWindow = { from, to, asOf: asOf.toISOString() }
    return this.cached(`overview:${from}:${to}`, () => this.repository.overview(window))
  }

  async users(actor: AuthActor, raw: UserActivityUserQuery) {
    assertOperator(actor)
    this.limitRequests(actor.userId)
    const query = UserActivityUserQuerySchema.parse(raw)
    const normalized = { ...query, q: query.q?.toLocaleLowerCase() }
    const asOf = cursorSnapshot(query.cursor, query.sort, query.direction) ?? this.now().toISOString()
    return this.cached(`users:${JSON.stringify(normalized)}:${asOf}`, () => this.repository.users(query, asOf))
  }

  async recordVisit(actor: AuthActor) { await this.repository.recordVisit(actor.userId) }

  async visitUsers(actor: AuthActor, raw: UserActivityVisitUsersQuery) {
    assertOperator(actor); this.limitRequests(actor.userId)
    const query = UserActivityVisitUsersQuerySchema.parse(raw)
    return this.repository.visitUsers(query)
  }

  private async cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    const now = Date.now()
    for (const [cachedKey, value] of this.#cache) if (value.expiresAt <= now) this.#cache.delete(cachedKey)
    const entry = this.#cache.get(key)
    if (entry && entry.expiresAt > now) return entry.value as T
    const inflight = this.#inflight.get(key)
    if (inflight) return inflight as Promise<T>
    const request = load().then(value => {
      if (this.#cache.size >= CACHE_LIMIT) this.#cache.delete(this.#cache.keys().next().value!)
      this.#cache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, value })
      return value
    }).finally(() => this.#inflight.delete(key))
    this.#inflight.set(key, request)
    return request
  }

  private limitRequests(userId: string) {
    const now = Date.now()
    for (const [id, window] of this.#requestWindows) if (now - window.startedAt >= 60_000) this.#requestWindows.delete(id)
    const current = this.#requestWindows.get(userId)
    if (!current || now - current.startedAt >= 60_000) {
      this.#requestWindows.set(userId, { startedAt: now, count: 1 })
      return
    }
    if (current.count >= 120) throw new HttpError(429, 'USER_ACTIVITY_RATE_LIMITED', {
      fallbackMessage: 'Too many analytics requests. Wait a moment and try again.',
    })
    current.count += 1
  }
}

function cursorSnapshot(cursor: string | undefined, sort: string, direction: string): string | undefined {
  if (!cursor) return undefined
  try {
    const payload = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as { sort?: string; direction?: string; asOf?: string }
    if (payload.sort !== sort || payload.direction !== direction || !payload.asOf || !Number.isFinite(Date.parse(payload.asOf))) throw new Error()
    return payload.asOf
  } catch { throw new HttpError(400, 'INVALID_CURSOR', { fallbackMessage: 'The user list cursor is invalid. Refresh the list and try again.' }) }
}
