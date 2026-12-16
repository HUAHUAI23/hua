/** BYOK/cloud connection records and strict same-source selection. */

import { GenerationError } from '@hua/generation'
import type { ApiFormat } from '@hua/provider-callers'
import type { ConnectionId } from '@hua/ids'
import { ConnectionIdSchema } from '@hua/contracts'
import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'

/** Connection capability. */
export type ConnectionKind = 'llm' | 'image' | 'video' | 'audio'

/** Health state used to order candidates without making a network request. */
export type ConnectionHealth = 'healthy' | 'degraded' | 'unhealthy'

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
  health: z.enum(['healthy', 'degraded', 'unhealthy']),
  healthScore: z.number().min(0).max(1),
})

/** New or updated connection input. */
export type ConnectionInput = z.input<typeof ConnectionRecordSchema>

/** Route selection input. Once chosen, `source` is immutable for the task. */
export interface SelectionRequest {
  readonly kind: ConnectionKind
  readonly model: string
  readonly source: 'byok' | 'cloud'
}

/** Host-facing connection service. */
export interface ConnectionsService {
  readonly selector: ConnectionSelector
  /** Return a safe snapshot of registered connections. */
  readonly list: (kind?: ConnectionKind) => readonly ConnectionRecord[]
  /** Choose an enabled connection without crossing the requested source. */
  readonly select: (request: SelectionRequest) => ConnectionRecord
}

/** Selects only enabled candidates from the requested source. */
export class ConnectionSelector {
  readonly #connections = new Map<ConnectionId, ConnectionRecord>()
  readonly #rotations = new Map<string, Map<ConnectionId, number>>()

  #resetRotation(connection: ConnectionRecord): void {
    for (const model of connection.models) {
      this.#rotations.delete(poolKey({ kind: connection.kind, source: connection.source, model }))
    }
  }

  /** Register a connection and return its disposer. */
  register(input: ConnectionInput): () => void {
    const connection = normalizeConnection(ConnectionRecordSchema.parse(input))
    const key = connection.id
    if (this.#connections.has(key)) throw new GenerationError(`Connection is already registered: ${key}`, 'HUA_GEN_DUPLICATE_CONNECTION')
    this.#connections.set(key, connection)
    this.#resetRotation(connection)
    return () => {
      if (this.#connections.get(key) !== connection) return
      this.#connections.delete(key)
      this.#resetRotation(connection)
    }
  }

  /** Replace an existing record while retaining the same connection identity. */
  replace(input: ConnectionInput): void {
    const connection = normalizeConnection(ConnectionRecordSchema.parse(input))
    const key = connection.id
    const previous = this.#connections.get(key)
    if (!previous) throw new GenerationError(`Connection is not registered: ${key}`, 'HUA_GEN_CONNECTION_MISSING')
    this.#resetRotation(previous)
    this.#resetRotation(connection)
    this.#connections.set(key, connection)
  }

  /** Return all enabled records for one source, kind, and model in deterministic order. */
  candidates(request: SelectionRequest): readonly ConnectionRecord[] {
    return [...this.#connections.values()]
      .filter(connection => connection.enabled && connection.source === request.source
        && connection.kind === request.kind && connection.models.includes(request.model)
        && connection.health !== 'unhealthy')
      .sort(compareConnections)
      .map(cloneConnection)
  }

  /** Smooth weighted round robin within the highest available health and score tier. */
  select(request: SelectionRequest): ConnectionRecord {
    const candidates = this.candidates(request)
    const first = candidates[0]
    if (!first) {
      throw new GenerationError(
        `No enabled ${request.source} connection supports ${request.kind}/${request.model}`,
        'HUA_GEN_CONNECTION_MISSING',
      )
    }
    const key = poolKey(request)
    const credits = this.#rotations.get(key) ?? new Map<ConnectionId, number>()
    this.#rotations.set(key, credits)
    let winner = first
    let highest = Number.NEGATIVE_INFINITY
    let total = 0
    for (const candidate of candidates) {
      if (candidate.health !== first.health || candidate.healthScore !== first.healthScore) break
      const credit = (credits.get(candidate.id) ?? 0) + candidate.weight
      credits.set(candidate.id, credit)
      total += candidate.weight
      if (credit > highest) {
        winner = candidate
        highest = credit
      }
    }
    credits.set(winner.id, highest - total)
    return winner
  }

  /** Return a snapshot of all records without secret material. */
  list(kind?: ConnectionKind): readonly ConnectionRecord[] {
    return [...this.#connections.values()]
      .filter(connection => kind === undefined || connection.kind === kind)
      .sort((left, right) => String(left.id).localeCompare(String(right.id)))
      .map(cloneConnection)
  }

  /** Clear all connections on disposal. */
  clear(): void {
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
  return value === 'healthy' ? 2 : value === 'degraded' ? 1 : 0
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
}

/** Install an empty connection selector for adapters and settings providers. */
export function apply(ctx: Context): void {
  const selector = new ConnectionSelector()
  const service: ConnectionsService = {
    selector,
    list: kind => selector.list(kind),
    select: request => selector.select(request),
  }
  ctx.effect(() => {
    ctx.provide('connections', service)
    return () => { selector.clear() }
  }, 'hua-connections.lifecycle')
}
