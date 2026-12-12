/**
 * What each route's upstream proved about a model by rejecting a request: the output ceiling it
 * really accepts, its context window, the token parameter it insists on. Routes learn once and
 * every later call starts within the proven bounds, so a smaller model costs one rejected request
 * per replica instead of one per call.
 *
 * Lookups are synchronous (they run while a request body is being built), so a pool preloads the
 * routes it is about to use; learning writes through to the store in the background.
 */
import { PROTOCOL_COMPLIANCE_DAYS, type DetectedModelCapability, type ProtocolCompliance } from '@mina/contracts/schemas/model-call'
import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm'

import type { MinaDbClient } from '../../db/client'
import type { AudioTransport } from '../../lib/ai/transcription'
import { aiModelCapabilities, aiRouteProtocolStats } from '../../db/schema'

export type TokenParameter = 'max_tokens' | 'max_completion_tokens'
export type { AudioTransport }

export interface LearnedCapability {
  maxOutputTokens?: number
  contextWindowTokens?: number
  tokenParameter?: TokenParameter
  /** Explicit probe result. Unknown is intentionally represented by absence. */
  toolCalling?: boolean
  /** True once a probe saw it read video; false once it refused or silently dropped a video part; unknown is absence. */
  videoInput?: boolean
  /** The same for audio sent for transcription. */
  audioInput?: boolean
  /** How the route takes audio, learned with `audioInput: true`. */
  audioTransport?: AudioTransport
  /**
   * When each of the three answers above was last learned. Each expires on its own clock: a daily
   * tool probe must not keep a week-old video refusal fresh. Absent on rows learned before the
   * clocks were kept apart; `updatedAt` stands in for them.
   */
  toolCallingAt?: Date
  videoInputAt?: Date
  audioInputAt?: Date
  updatedAt: Date
}

/** When one answer was learned. */
export const learnedAt = (learned: LearnedCapability, answer: 'toolCalling' | 'videoInput' | 'audioInput'): Date =>
  learned[`${answer}At`] ?? learned.updatedAt

export interface CapabilityRow extends LearnedCapability { routeId: string; model: string }

/** One agent step as its route's model wrote it, for the protocol counters. */
export interface ProtocolStep {
  protocol: 'native' | 'envelope'
  /** The reply left the call out and was asked for it alone: it then called, or said nothing was needed. */
  completion?: 'completed' | 'declined'
  /** Asked for the call alone, but the request itself did not get an answer. */
  askedUnanswered?: boolean
  repaired?: boolean
  problem?: boolean
}
export interface ProtocolRow extends ProtocolCompliance { routeId: string; model: string; protocol: 'native' | 'envelope' }

export interface ModelCapabilityStore {
  load(routeIds: readonly string[]): Promise<CapabilityRow[]>
  save(row: CapabilityRow): Promise<void>
  forget(routeId: string): Promise<void>
  /** Adds one step to today's counters. */
  countProtocol?(row: ProtocolRow, day: string): Promise<void>
  /** The counters of the last `days` days, summed per route, model and protocol. */
  loadProtocol?(routeIds: readonly string[], since: string): Promise<ProtocolRow[]>
}

const EMPTY_COMPLIANCE: ProtocolCompliance = { steps: 0, asked: 0, completed: 0, declined: 0, repaired: 0, problems: 0 }
const DAY_MS = 24 * 60 * 60_000
const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10)

const entryKey = (routeId: string, model: string) => `${routeId}\u0000${model}`
const lower = (current: number | undefined, next: number | undefined) =>
  next === undefined ? current : current === undefined ? next : Math.min(current, next)

export class ModelCapabilityRegistry {
  readonly #entries = new Map<string, CapabilityRow>()
  readonly #loadedAt = new Map<string, number>()
  readonly #protocol = new Map<string, ProtocolRow>()

  constructor(
    private readonly store?: ModelCapabilityStore,
    private readonly options: { refreshMs?: number; now?: () => number; onError?: (error: unknown) => void } = {},
  ) {}

  get(routeId: string, model: string): LearnedCapability | undefined {
    return this.#entries.get(entryKey(routeId, model))
  }

  /** Every model one route learned about or ran agent steps on, newest first. */
  list(routeId: string): DetectedModelCapability[] {
    const protocols = [...this.#protocol.values()].filter(row => row.routeId === routeId && row.steps > 0)
    const rows = [...this.#entries.values()].filter(row => row.routeId === routeId)
    // A model that only ran agent steps still shows how it kept to the protocol.
    for (const model of new Set(protocols.map(row => row.model))) {
      if (!rows.some(row => row.model === model)) rows.push({ routeId, model, updatedAt: new Date(0) })
    }
    const complianceOf = (model: string) => {
      const found = protocols.filter(row => row.model === model)
      if (!found.length) return {}
      return { protocol: Object.fromEntries(found.map(({ routeId: _route, model: _model, protocol, ...counts }) => [protocol, counts])) }
    }
    return rows
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
      .map(row => ({ model: row.model, ...complianceOf(row.model),
        ...(row.maxOutputTokens !== undefined ? { maxOutputTokens: row.maxOutputTokens } : {}),
        ...(row.contextWindowTokens !== undefined ? { contextWindowTokens: row.contextWindowTokens } : {}),
        ...(row.tokenParameter ? { tokenParameter: row.tokenParameter } : {}),
        ...(row.toolCalling !== undefined ? { toolCalling: row.toolCalling } : {}),
        ...(row.videoInput !== undefined ? { videoInput: row.videoInput } : {}),
        detectedAt: row.updatedAt.toISOString() }))
  }

  /**
   * Counts one agent step against the route's model. Best effort: the counters are for people
   * deciding whether a relay and model are worth using, never for routing a call.
   */
  countProtocol(routeId: string, model: string, step: ProtocolStep): void {
    const delta: ProtocolCompliance = { steps: 1,
      asked: step.completion || step.askedUnanswered ? 1 : 0,
      completed: step.completion === 'completed' ? 1 : 0, declined: step.completion === 'declined' ? 1 : 0,
      repaired: step.repaired ? 1 : 0, problems: step.problem ? 1 : 0 }
    const key = `${entryKey(routeId, model)}\u0000${step.protocol}`
    const current = this.#protocol.get(key) ?? { routeId, model, protocol: step.protocol, ...EMPTY_COMPLIANCE }
    this.#protocol.set(key, { ...current, ...Object.fromEntries(Object.entries(delta).map(([name, value]) => [name, current[name as keyof ProtocolCompliance] + value])) })
    void this.store?.countProtocol?.({ routeId, model, protocol: step.protocol, ...delta }, dayOf(this.#now()))
      .catch(error => this.options.onError?.(error))
  }

  /**
   * Bounds only ever tighten: a later rejection cannot raise what an earlier one proved. Resetting
   * a route (the author changed its model or endpoint) is the way back up.
   */
  learn(routeId: string, model: string, patch: Omit<LearnedCapability, 'updatedAt' | 'toolCallingAt' | 'videoInputAt' | 'audioInputAt'>): void {
    const key = entryKey(routeId, model)
    const current = this.#entries.get(key)
    const now = new Date(this.#now())
    const at = (answer: 'toolCalling' | 'videoInput' | 'audioInput') => patch[answer] !== undefined ? now : current?.[`${answer}At`]
    const toolCalling = patch.toolCalling ?? current?.toolCalling
    const videoInput = patch.videoInput ?? current?.videoInput
    const audioInput = patch.audioInput ?? current?.audioInput
    const audioTransport = patch.audioTransport ?? current?.audioTransport
    const toolCallingAt = at('toolCalling'), videoInputAt = at('videoInput'), audioInputAt = at('audioInput')
    const next: CapabilityRow = {
      routeId, model, updatedAt: now,
      ...(lower(current?.maxOutputTokens, patch.maxOutputTokens) !== undefined ? { maxOutputTokens: lower(current?.maxOutputTokens, patch.maxOutputTokens)! } : {}),
      ...(lower(current?.contextWindowTokens, patch.contextWindowTokens) !== undefined ? { contextWindowTokens: lower(current?.contextWindowTokens, patch.contextWindowTokens)! } : {}),
      ...(patch.tokenParameter ?? current?.tokenParameter ? { tokenParameter: (patch.tokenParameter ?? current?.tokenParameter)! } : {}),
      ...(toolCalling !== undefined ? { toolCalling } : {}),
      ...(videoInput !== undefined ? { videoInput } : {}),
      ...(audioInput !== undefined ? { audioInput } : {}),
      ...(audioTransport ? { audioTransport } : {}),
      ...(toolCallingAt ? { toolCallingAt } : {}),
      ...(videoInputAt ? { videoInputAt } : {}),
      ...(audioInputAt ? { audioInputAt } : {}),
    }
    this.#entries.set(key, next)
    void this.store?.save(next).catch(error => this.options.onError?.(error))
  }

  /** Refreshes the routes a pool is about to use; other replicas' lessons arrive within `refreshMs`. */
  async preload(routeIds: readonly string[]): Promise<void> {
    if (!this.store) return
    const now = this.#now()
    const stale = routeIds.filter(id => now - (this.#loadedAt.get(id) ?? -Infinity) >= (this.options.refreshMs ?? 60_000))
    if (!stale.length) return
    try {
      // The counters are only for display: failing to read them never costs what routes learned.
      const [rows, protocol] = await Promise.all([this.store.load(stale),
        this.store.loadProtocol?.(stale, dayOf(now - (PROTOCOL_COMPLIANCE_DAYS - 1) * DAY_MS)).catch((error: unknown) => { this.options.onError?.(error); return undefined })])
      for (const id of stale) this.#loadedAt.set(id, now)
      if (protocol) {
        // The store's sums include this replica's own writes; they replace the local view.
        const routes = new Set(stale)
        for (const [key, row] of this.#protocol) if (routes.has(row.routeId)) this.#protocol.delete(key)
        for (const row of protocol) this.#protocol.set(`${entryKey(row.routeId, row.model)}\u0000${row.protocol}`, row)
      }
      for (const row of rows) {
        const key = entryKey(row.routeId, row.model)
        const current = this.#entries.get(key)
        if (!current || current.updatedAt <= row.updatedAt) this.#entries.set(key, row)
      }
    } catch (error) {
      // A missing lesson costs one rejected request; it must never fail the call.
      this.options.onError?.(error)
    }
  }

  async forget(routeId: string): Promise<void> {
    for (const [key, row] of this.#entries) if (row.routeId === routeId) this.#entries.delete(key)
    for (const [key, row] of this.#protocol) if (row.routeId === routeId) this.#protocol.delete(key)
    this.#loadedAt.delete(routeId)
    await this.store?.forget(routeId)
  }

  #now() { return this.options.now?.() ?? Date.now() }
}

export class DrizzleModelCapabilityStore implements ModelCapabilityStore {
  constructor(private readonly db: MinaDbClient) {}

  async load(routeIds: readonly string[]): Promise<CapabilityRow[]> {
    if (!routeIds.length) return []
    const rows = await this.db.select().from(aiModelCapabilities).where(inArray(aiModelCapabilities.routeId, [...routeIds]))
    return rows.map(row => ({ routeId: row.routeId, model: row.model, updatedAt: row.updatedAt,
      ...(row.maxOutputTokens !== null ? { maxOutputTokens: row.maxOutputTokens } : {}),
      ...(row.contextWindowTokens !== null ? { contextWindowTokens: row.contextWindowTokens } : {}),
      ...(row.tokenParameter ? { tokenParameter: row.tokenParameter } : {}),
      ...(row.toolCalling !== null ? { toolCalling: row.toolCalling } : {}),
      ...(row.videoInput !== null ? { videoInput: row.videoInput } : {}),
      ...(row.audioInput !== null ? { audioInput: row.audioInput } : {}),
      ...(row.audioTransport ? { audioTransport: row.audioTransport } : {}),
      ...(row.toolCallingAt ? { toolCallingAt: row.toolCallingAt } : {}),
      ...(row.videoInputAt ? { videoInputAt: row.videoInputAt } : {}),
      ...(row.audioInputAt ? { audioInputAt: row.audioInputAt } : {}) }))
  }

  async save(row: CapabilityRow): Promise<void> {
    const values = { maxOutputTokens: row.maxOutputTokens ?? null, contextWindowTokens: row.contextWindowTokens ?? null,
      tokenParameter: row.tokenParameter ?? null, toolCalling: row.toolCalling ?? null, videoInput: row.videoInput ?? null,
      audioInput: row.audioInput ?? null, audioTransport: row.audioTransport ?? null, updatedAt: row.updatedAt,
      toolCallingAt: row.toolCallingAt ?? null, videoInputAt: row.videoInputAt ?? null, audioInputAt: row.audioInputAt ?? null }
    await this.db.insert(aiModelCapabilities).values({ routeId: row.routeId, model: row.model, ...values })
      .onConflictDoUpdate({ target: [aiModelCapabilities.routeId, aiModelCapabilities.model], set: {
        // Learned capacity facts are monotonic: a partial protocol probe must not erase a
        // previously learned output/context bound. toolCalling is different: a fresh explicit
        // negative probe is allowed to disable a previously positive route.
        maxOutputTokens: sql`coalesce(excluded.max_output_tokens, ${aiModelCapabilities.maxOutputTokens})`,
        contextWindowTokens: sql`coalesce(excluded.context_window_tokens, ${aiModelCapabilities.contextWindowTokens})`,
        tokenParameter: sql`coalesce(excluded.token_parameter, ${aiModelCapabilities.tokenParameter})`,
        toolCalling: sql`excluded.tool_calling`,
        videoInput: sql`excluded.video_input`,
        audioInput: sql`excluded.audio_input`,
        audioTransport: sql`coalesce(excluded.audio_transport, ${aiModelCapabilities.audioTransport})`,
        toolCallingAt: sql`coalesce(excluded.tool_calling_at, ${aiModelCapabilities.toolCallingAt})`,
        videoInputAt: sql`coalesce(excluded.video_input_at, ${aiModelCapabilities.videoInputAt})`,
        audioInputAt: sql`coalesce(excluded.audio_input_at, ${aiModelCapabilities.audioInputAt})`,
        updatedAt: values.updatedAt,
      } })
  }

  async forget(routeId: string): Promise<void> {
    await this.db.delete(aiModelCapabilities).where(and(eq(aiModelCapabilities.routeId, routeId)))
    // The counters are only for display; a reset never fails on them.
    await this.db.delete(aiRouteProtocolStats).where(eq(aiRouteProtocolStats.routeId, routeId)).catch(() => undefined)
  }

  readonly #prunedOn = new Map<string, string>()

  async countProtocol(row: ProtocolRow, day: string): Promise<void> {
    const { routeId, model, protocol, ...counts } = row
    const table = aiRouteProtocolStats
    await this.db.insert(table).values({ routeId, model, protocol, day, ...counts, updatedAt: new Date() })
      .onConflictDoUpdate({ target: [table.routeId, table.model, table.day, table.protocol], set: {
        steps: sql`${table.steps} + excluded.steps`, asked: sql`${table.asked} + excluded.asked`,
        completed: sql`${table.completed} + excluded.completed`, declined: sql`${table.declined} + excluded.declined`,
        repaired: sql`${table.repaired} + excluded.repaired`, problems: sql`${table.problems} + excluded.problems`,
        updatedAt: sql`now()`,
      } })
    // Once a day per route and replica, the month-old rows go.
    if (this.#prunedOn.get(routeId) !== day) {
      this.#prunedOn.set(routeId, day)
      const cutoff = new Date(Date.parse(`${day}T00:00:00Z`) - 30 * DAY_MS).toISOString().slice(0, 10)
      await this.db.delete(table).where(and(eq(table.routeId, routeId), lt(table.day, cutoff)))
    }
  }

  async loadProtocol(routeIds: readonly string[], since: string): Promise<ProtocolRow[]> {
    if (!routeIds.length) return []
    const table = aiRouteProtocolStats
    const sum = (column: typeof table.steps) => sql<number>`cast(sum(${column}) as integer)`
    return this.db.select({ routeId: table.routeId, model: table.model, protocol: table.protocol,
      steps: sum(table.steps), asked: sum(table.asked), completed: sum(table.completed), declined: sum(table.declined),
      repaired: sum(table.repaired), problems: sum(table.problems) })
      .from(table).where(and(inArray(table.routeId, [...routeIds]), gte(table.day, since)))
      .groupBy(table.routeId, table.model, table.protocol)
  }
}
