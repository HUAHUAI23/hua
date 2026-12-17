/** BYOK/cloud connection records and strict same-source selection. */

import { GenerationError, type GenerationErrorCode } from '@hua/generation'
import type { ApiFormat } from '@hua/provider-callers'
import type { ConnectionId } from '@hua/ids'
import { ConnectionIdSchema } from '@hua/contracts'
import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { LlmRoutes } from './llm.ts'
import { testConnection, type ConnectionTestResult } from './probe.ts'

export type { ConnectionTestResult } from './probe.ts'

/** Circuit breaker settings and deadline for a manual connection test. */
export const Config = z.strictObject({
  testTimeoutMs: z.number().int().positive().max(2_147_483_647).default(10_000),
  failureThreshold: z.number().int().positive().default(3),
  cooldownMs: z.number().int().positive().max(2_147_483_647).default(30_000),
}).prefault({})

/** Settings accepted from the Host profile or a standalone selector. */
export type Config = z.input<typeof Config>

/** Connection capability. */
export type ConnectionKind = 'llm' | 'image' | 'video' | 'audio'

/** Health state used to order candidates without making a network request. */
export type ConnectionHealth = 'healthy' | 'degraded' | 'open' | 'half_open'

/** Safe for settings and task listeners. No endpoint, credentials or upstream messages. */
export interface ConnectionHealthEvent {
  readonly connectionId: ConnectionId
  readonly state: ConnectionHealth
  readonly errorCode?: GenerationErrorCode
}

/** A connection record contains a reference to a secret, never the secret itself. */
export interface ConnectionRecord {
  readonly id: ConnectionId
  readonly kind: ConnectionKind
  readonly source: 'byok' | 'cloud'
  readonly upstream: string
  readonly format: ApiFormat
  readonly baseUrl: string
  readonly secretRef?: string
  readonly models: readonly string[]
  readonly weight: number
  readonly enabled: boolean
  readonly health: ConnectionHealth
  readonly healthScore: number
}

/** Boundary schema for connection records loaded from durable storage. */
export const ConnectionRecordSchema = z.strictObject({
  id: ConnectionIdSchema,
  kind: z.enum(['llm', 'image', 'video', 'audio']),
  source: z.enum(['byok', 'cloud']),
  upstream: z.string().trim().min(1).max(200),
  format: z.string().trim().min(1).max(100),
  baseUrl: z.url({ protocol: /^https?$/ }),
  secretRef: z.string().trim().min(1).max(200).optional(),
  models: z.array(z.string().trim().min(1).max(200)).max(1_000),
  weight: z.number().int().positive().max(1_000),
  enabled: z.boolean(),
  health: z.enum(['healthy', 'degraded', 'open', 'half_open', 'unhealthy'])
    .transform(health => health === 'unhealthy' ? 'open' : health),
  healthScore: z.number().min(0).max(1),
})

/** New or updated connection input. */
export type ConnectionInput = z.input<typeof ConnectionRecordSchema>

/** Route selection input. Once chosen, `source` is immutable for the task. */
export interface SelectionRequest {
  readonly kind: ConnectionKind
  readonly model: string
  readonly source: 'byok' | 'cloud'
  /** Connections already attempted for this task submission. */
  readonly excludedConnectionIds?: readonly ConnectionId[]
}

/** Host-facing connection service. */
export interface ConnectionsService {
  readonly selector: ConnectionSelector
  /** Test a single saved connection without selecting a route or creating a task. */
  readonly test: (id: ConnectionId) => Promise<ConnectionTestResult>
  /** Return a safe snapshot of registered connections. */
  readonly list: (kind?: ConnectionKind) => readonly ConnectionRecord[]
  /** Choose an enabled connection without crossing the requested source. */
  readonly select: (request: SelectionRequest) => ConnectionRecord
}

interface Entry {
  record: ConnectionRecord
  failures: number
  retryAt: number
  pending: WeakSet<ConnectionRecord>
}

/** Selects only enabled candidates from the requested source. */
export class ConnectionSelector {
  readonly #connections = new Map<ConnectionId, Entry>()
  readonly #rotations = new Map<string, Map<ConnectionId, number>>()

  readonly #config: z.output<typeof Config>
  readonly #notify: ((event: ConnectionHealthEvent) => void) | undefined

  readonly #update: ((id: ConnectionId, record?: ConnectionRecord) => void) | undefined

  constructor(config?: Config, notify?: (event: ConnectionHealthEvent) => void, update?: (id: ConnectionId, record?: ConnectionRecord) => void) {
    this.#update = update
    this.#config = Config.parse(config)
    this.#notify = notify
  }

  #entry(input: ConnectionInput): Entry {
    const record = normalizeConnection(ConnectionRecordSchema.parse(input))
    // A restored probe has no live request that can report its outcome.
    const cooling = record.health === 'open' || record.health === 'half_open'
    return {
      record: cooling ? { ...record, health: 'open' } : record,
      failures: 0,
      retryAt: cooling ? Date.now() + this.#config.cooldownMs : 0,
      pending: new WeakSet(),
    }
  }

  #resetRotation(connection: ConnectionRecord): void {
    for (const model of connection.models) {
      this.#rotations.delete(poolKey({ kind: connection.kind, source: connection.source, model }))
    }
  }

  /** Register a connection and return its disposer. */
  register(input: ConnectionInput): () => void {
    const entry = this.#entry(input)
    const key = entry.record.id
    if (this.#connections.has(key)) throw new GenerationError(`Connection is already registered: ${key}`, 'HUA_GEN_DUPLICATE_CONNECTION')
    this.#update?.(key, entry.record)
    this.#connections.set(key, entry)
    this.#resetRotation(entry.record)
    return () => {
      if (this.#connections.get(key) !== entry) return
      this.#update?.(key)
      this.#connections.delete(key)
      this.#resetRotation(entry.record)
    }
  }

  /** Replace an existing record while retaining the same connection identity. */
  replace(input: ConnectionInput): void {
    const entry = this.#entry(input)
    const key = entry.record.id
    const previous = this.#connections.get(key)
    if (!previous) throw new GenerationError(`Connection is not registered: ${key}`, 'HUA_GEN_CONNECTION_MISSING')
    this.#update?.(key, entry.record)
    const changed = previous.record.health !== entry.record.health
    this.#resetRotation(previous.record)
    this.#resetRotation(entry.record)
    Object.assign(previous, entry)
    if (changed) this.#notify?.({ connectionId: key, state: entry.record.health })
  }

  #eligible(request: SelectionRequest): Entry[] {
    const now = Date.now()
    const excluded = new Set(request.excludedConnectionIds ?? [])
    return [...this.#connections.values()]
      .filter(({ record, retryAt }) => record.enabled && record.source === request.source
        && record.kind === request.kind && record.models.includes(request.model)
        && !excluded.has(record.id)
        && record.health !== 'half_open' && (record.health !== 'open' || now >= retryAt))
      .sort((left, right) => compareConnections(left.record, right.record))
  }

  /** Preview eligible routes without reserving a probe or advancing the rotation. */
  candidates(request: SelectionRequest): readonly ConnectionRecord[] {
    return this.#eligible(request).map(({ record }) =>
      cloneConnection(record.health === 'open' ? { ...record, health: 'half_open' } : record))
  }

  /** Reserve one due probe before normal traffic. Report the outcome with this exact snapshot. */
  select(request: SelectionRequest): ConnectionRecord {
    const entry = this.#pick(request)
    if (entry.record.health === 'open') this.#transition(entry, 'half_open')
    const selection = cloneConnection(entry.record)
    entry.pending.add(selection)
    return selection
  }

  /** Smooth weighted round robin within the highest available health and score tier. */
  #pick(request: SelectionRequest): Entry {
    const candidates = this.#eligible(request)
    const first = candidates[0]
    if (!first) {
      throw new GenerationError(
        `No enabled ${request.source} connection supports ${request.kind}/${request.model}`,
        'HUA_GEN_CONNECTION_MISSING',
      )
    }
    if (first.record.health === 'open' || candidates.length === 1) return first
    const key = poolKey(request)
    const credits = this.#rotations.get(key) ?? new Map<ConnectionId, number>()
    this.#rotations.set(key, credits)
    let winner = first
    let highest = Number.NEGATIVE_INFINITY
    let total = 0
    for (const entry of candidates) {
      const candidate = entry.record
      if (candidate.health !== first.record.health || candidate.healthScore !== first.record.healthScore) break
      const credit = (credits.get(candidate.id) ?? 0) + candidate.weight
      credits.set(candidate.id, credit)
      total += candidate.weight
      if (credit > highest) {
        winner = entry
        highest = credit
      }
    }
    credits.set(winner.record.id, highest - total)
    return winner
  }

  /** Reset the failure streak. Duplicate, retired and pre-trip selections have no effect. */
  reportSuccess(selection: ConnectionRecord): void {
    const entry = this.#connections.get(selection.id)
    if (!entry?.pending.delete(selection)) return
    entry.failures = 0
    this.#transition(entry, 'healthy')
  }

  /** Count one connection failure. A failed probe immediately starts a fresh cooldown. */
  reportFailure(selection: ConnectionRecord, errorCode: GenerationErrorCode): void {
    const entry = this.#connections.get(selection.id)
    if (!entry?.pending.delete(selection)) return
    entry.failures++
    if (entry.record.health === 'half_open' || entry.failures >= this.#config.failureThreshold) {
      entry.retryAt = Date.now() + this.#config.cooldownMs
      entry.pending = new WeakSet()
      this.#transition(entry, 'open', errorCode)
    } else {
      this.#transition(entry, 'degraded', errorCode)
    }
  }

  /** Release a selection when no request was sent, preserving its failure streak. */
  release(selection: ConnectionRecord): void {
    const entry = this.#connections.get(selection.id)
    if (!entry?.pending.delete(selection)) return
    if (entry.record.health !== 'half_open') return
    entry.retryAt = Date.now()
    this.#transition(entry, 'open')
  }

  #transition(entry: Entry, state: ConnectionHealth, errorCode?: GenerationErrorCode): void {
    if (entry.record.health === state) return
    entry.record = { ...entry.record, health: state }
    this.#resetRotation(entry.record)
    this.#notify?.({ connectionId: entry.record.id, state, ...(errorCode === undefined ? {} : { errorCode }) })
  }

  /** Return a snapshot of all records without secret material. */
  list(kind?: ConnectionKind): readonly ConnectionRecord[] {
    return [...this.#connections.values()]
      .map(entry => entry.record)
      .filter(connection => kind === undefined || connection.kind === kind)
      .sort((left, right) => String(left.id).localeCompare(String(right.id)))
      .map(cloneConnection)
  }

  /** Clear all connections on disposal. */
  clear(): void {
    for (const id of this.#connections.keys()) this.#update?.(id)
    this.#connections.clear()
    this.#rotations.clear()
  }
}

function poolKey({ source, kind, model }: SelectionRequest): string {
  return JSON.stringify([source, kind, model])
}

function compareConnections(left: ConnectionRecord, right: ConnectionRecord): number {
  const healthDelta = healthRank(right.health) - healthRank(left.health)
  if (healthDelta !== 0) return healthDelta
  const scoreDelta = right.healthScore - left.healthScore
  if (scoreDelta !== 0) return scoreDelta
  const weightDelta = right.weight - left.weight
  if (weightDelta !== 0) return weightDelta
  return String(left.id).localeCompare(String(right.id))
}

function healthRank(value: ConnectionHealth): number {
  // Only open circuits whose cooldown has elapsed reach the candidate list.
  return value === 'open' ? 3 : value === 'healthy' ? 2 : 1
}

function cloneConnection(connection: ConnectionRecord): ConnectionRecord {
  return {
    id: connection.id,
    kind: connection.kind,
    source: connection.source,
    upstream: connection.upstream,
    format: connection.format,
    baseUrl: connection.baseUrl,
    ...(connection.secretRef === undefined ? {} : { secretRef: connection.secretRef }),
    models: [...connection.models],
    weight: connection.weight,
    enabled: connection.enabled,
    health: connection.health,
    healthScore: connection.healthScore,
  }
}

function normalizeConnection(input: z.output<typeof ConnectionRecordSchema>): ConnectionRecord {
  const { secretRef, ...base } = input
  return secretRef === undefined ? base : { ...base, secretRef }
}

/** Package name used by the Host profile. */
export const name = 'hua-connections'

declare module '@deepseek-ai/cordis' {
  interface Context { connections: ConnectionsService }
  interface Events {
    /**
     * The connection changed health state.
     * @mode emit
     * @param event Connection identity, new state and optional generation error code.
     */
    'hua/generation/connection-health'(event: ConnectionHealthEvent): void
  }
}

/** Install an empty connection selector for adapters and settings providers. */
export function apply(ctx: Context, config?: Config): void {
  const { testTimeoutMs } = Config.parse(config)
  const probes = new Map<ConnectionId, AbortController>()
  const routes = new LlmRoutes()
  const selector = new ConnectionSelector(
    config,
    event => { ctx.emit('hua/generation/connection-health', event) },
    (id, record) => {
      routes.update(id, record)
      probes.get(id)?.abort()
    },
  )
  ctx.inject(['piAiProviders', 'credentials'], child => {
    child.effect(() => routes.bind(child.piAiProviders, selector.list('llm')), 'hua-connections.llm')
  })
  const service: ConnectionsService = {
    selector,
    async test(id) {
      probes.get(id)?.abort()
      const controller = new AbortController()
      probes.set(id, controller)
      try {
        const record = selector.list().find(item => item.id === id)
        return await testConnection(record, ctx.get('credentials'), controller, testTimeoutMs)
      } finally {
        if (probes.get(id) === controller) probes.delete(id)
      }
    },
    list: kind => selector.list(kind),
    select: request => selector.select(request),
  }
  ctx.effect(() => {
    ctx.provide('connections', service)
    return () => { selector.clear() }
  }, 'hua-connections.lifecycle')
}
