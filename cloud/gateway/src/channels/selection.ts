import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import type { CloudDatabase } from '../../../api/src/db/client.ts'
import type { CallRef } from '../contracts/cloud-api.ts'
import {
  beginSubmission, claimFreeProvider, isUnsent, rebindSubmission, releaseProvider,
  type ProviderLease, type WorkLease,
} from '../db/leases.ts'
import { classifyFailure, cooldownMs, defaultCooldowns, type Cooldowns, type SubmissionFailure } from './failover.ts'
import type { PlatformChannel, PlatformChannels } from './platform.ts'
import { WeightedRotation } from './rotation.ts'

/** A number is a minimum, a string or list of strings must be listed by the channel, true is a required flag. */
export type Requirements = Readonly<Record<string, string | readonly string[] | number | true>>

export type ChannelRequest = {
  ref: CallRef
  model: string
  /** Protocols the caller has an adapter for. */
  formats: readonly string[]
  requires: Requirements
}

export type SelectionPolicy = {
  /** Term of the work and provider leases. The caller renews both while a request is in flight. */
  leaseMs: number
  /** Concurrent requests allowed on a channel. Zero keeps it out of rotation. */
  capacity: (channelId: string) => number
  cooldowns?: Cooldowns
}

/** The credential is cleared once the sender settles. */
export type Attempt = {
  route: PlatformChannel
  key: Buffer
  /** The provider's name for the requested model. */
  model: string
  /** Stable identity to pass to providers that support idempotent submission. */
  submissionId: string
  lease: WorkLease
  slot: ProviderLease
}

/**
 * accepted: persist the receipt under `lease`, then renew and finally release `slot`.
 * rejected, unavailable: confirmed not accepted, so the hold can be released. Without a lease the record is still held.
 * unknown: reconcile with the bound channel. The slot stays taken until it expires.
 * superseded: another sender owns the record.
 */
export type Submission<T> =
  | { status: 'accepted'; value: T; channelId: string; revision: bigint; lease: WorkLease; slot: ProviderLease }
  | { status: 'rejected'; lease: WorkLease }
  | { status: 'unavailable'; lease: WorkLease | null; retryAfterMs?: number }
  | { status: 'unknown'; lease: WorkLease }
  | { status: 'superseded' }

type Outcome<T> = { kind: 'accepted'; value: T } | SubmissionFailure
type Candidate = Pick<PlatformChannel, 'channelId' | 'revision' | 'format' | 'weight'> & { coolingMs: number }

/** Capabilities come from stored JSON. A missing or mistyped value does not match. */
export function supports(capabilities: Readonly<Record<string, unknown>>, requires: Requirements) {
  return Object.entries(requires).every(([name, need]) => {
    const have = Object.hasOwn(capabilities, name) ? capabilities[name] : undefined
    if (typeof need === 'number') return typeof have === 'number' && have >= need
    if (typeof need === 'string') return Array.isArray(have) && have.includes(need)
    if (typeof need === 'object') return Array.isArray(have) && need.every(item => have.includes(item))
    return have === true
  })
}

/** Routes one logical request over the platform channels. Health is shared by all instances through PostgreSQL. */
export class ChannelSelector {
  readonly #db: CloudDatabase
  readonly #channels: PlatformChannels
  readonly #policy: SelectionPolicy
  readonly #rotation = new WeightedRotation()

  constructor(db: CloudDatabase, channels: PlatformChannels, policy: SelectionPolicy) {
    this.#db = db
    this.#channels = channels
    this.#policy = policy
  }

  /**
   * Submit a held record, trying each eligible channel at most once.
   * `send` resolves as soon as the provider returns a task ID or starts output, and throws only before that.
   * A database error after binding rejects with the record left in `submitting` for reconciliation.
   */
  async submit<T>(request: ChannelRequest, send: (attempt: Attempt) => Promise<T>): Promise<Submission<T>> {
    const { ref, model } = request
    const { leaseMs, capacity } = this.#policy
    const ready = (await this.#candidates(request)).filter(channel => channel.coolingMs <= 0)
    let bound: { lease: WorkLease; submissionId: string } | undefined
    for (const channel of this.#rotation.order(model, ready)) {
      const { channelId, revision } = channel
      const slot = await claimFreeProvider(this.#db, channelId, capacity(channelId), ref.id, leaseMs)
      if (!slot) continue
      const route = { channelId, revision, submissionId: uuidv7() }
      const lease = bound
        ? await rebindSubmission(this.#db, bound.lease, bound.submissionId, route, leaseMs)
        : await beginSubmission(this.#db, ref, route, leaseMs)
      if (!lease) {
        await releaseProvider(this.#db, slot)
        continue
      }
      bound = { lease, submissionId: route.submissionId }

      const started = performance.now()
      const outcome = await this.#attempt(model, { ...bound, slot }, send)
      // Best effort: the outcome is already decided, and the slot expires on its own.
      await Promise.allSettled([
        this.#record(channel, model, outcome, Math.round(performance.now() - started)),
        outcome.kind === 'declined' || outcome.kind === 'rejected' ? releaseProvider(this.#db, slot) : undefined,
      ])
      switch (outcome.kind) {
        case 'accepted': return { status: 'accepted', value: outcome.value, channelId, revision, lease, slot }
        case 'rejected': return { status: 'rejected', lease }
        case 'unknown': return { status: 'unknown', lease }
        case 'declined': continue
        default: return outcome satisfies never
      }
    }
    if (!bound && !await isUnsent(this.#db, ref)) return { status: 'superseded' }
    const cooling = (await this.#candidates(request)).map(channel => channel.coolingMs)
    return {
      status: 'unavailable', lease: bound?.lease ?? null,
      ...(cooling.length && cooling.every(ms => ms > 0) ? { retryAfterMs: Math.ceil(Math.min(...cooling)) } : {}),
    }
  }

  async #attempt<T>(model: string, held: Pick<Attempt, 'lease' | 'slot' | 'submissionId'>,
    send: (attempt: Attempt) => Promise<T>): Promise<Outcome<T>> {
    try {
      const outcome = await this.#channels.withCredential(held.lease, async (route, key): Promise<Outcome<T>> => {
        const alias = Object.hasOwn(route.modelAliases, model) ? route.modelAliases[model] : undefined
        try {
          return { kind: 'accepted', value: await send({ ...held, route, key, model: alias ?? model }) }
        } catch (error) {
          return classifyFailure(error)
        }
      })
      return outcome ?? { kind: 'unknown' }
    } catch {
      // Provider errors are classified above, so this credential could not be loaded and nothing was sent.
      return { kind: 'declined', fault: 'unavailable' }
    }
  }

  /** A capability row states that the channel serves the model. A model route overrides the channel's weight. */
  async #candidates({ model, formats, requires }: ChannelRequest): Promise<Candidate[]> {
    const rows = await this.#db.execute<{
      channel_id: string; revision: string; format: string; weight: string
      capabilities: Record<string, unknown>; cooling_ms: number
    }>(sql`
      SELECT c.channel_id, c.revision::text, c.format, coalesce(r.weight, c.weight)::text AS weight, m.capabilities,
        coalesce((
          SELECT extract(epoch FROM max(s.cooldown_until) - clock_timestamp()) * 1000
          FROM gateway.ai_route_protocol_stats s WHERE s.channel_id = c.channel_id
        ), 0)::float8 AS cooling_ms
      FROM gateway.platform_ai_channels c
      JOIN gateway.ai_model_capabilities m ON m.channel_id = c.channel_id AND m.model_key = ${model}
      LEFT JOIN gateway.platform_ai_model_routes r ON r.channel_id = c.channel_id AND r.model_key = m.model_key
      WHERE c.enabled ORDER BY c.channel_id`)
    return rows.filter(row => formats.includes(row.format) && supports(row.capabilities, requires)).map(row => ({
      channelId: row.channel_id, revision: BigInt(row.revision), format: row.format,
      weight: BigInt(row.weight), coolingMs: row.cooling_ms,
    }))
  }

  /** latency_ms totals the time to acceptance over successes. A late failure cannot cool a rotated channel. */
  async #record({ channelId, revision, format }: Candidate, model: string, outcome: Outcome<unknown>, latency: number) {
    const accepted = outcome.kind === 'accepted'
    const fault = 'fault' in outcome ? outcome.fault : undefined
    if (!accepted && !fault) return
    const retryAfterMs = outcome.kind === 'declined' ? outcome.retryAfterMs : undefined
    const cooldown = fault ? cooldownMs(fault, retryAfterMs, this.#policy.cooldowns ?? defaultCooldowns) : 0
    const until = fault
      ? sql`(SELECT clock_timestamp() + ${cooldown} * interval '1 millisecond' FROM gateway.platform_ai_channels
          WHERE channel_id = ${channelId} AND revision = ${revision} AND enabled FOR SHARE)`
      : sql`NULL`
    await this.#db.execute(sql`
      INSERT INTO gateway.ai_route_protocol_stats AS s
        (id, channel_id, model_key, protocol, successes, failures, latency_ms, cooldown_until)
      VALUES (${uuidv7()}, ${channelId}, ${model}, ${format}, ${accepted ? 1 : 0}, ${accepted ? 0 : 1},
        ${accepted ? latency : 0}, ${until})
      ON CONFLICT (channel_id, model_key, protocol) DO UPDATE
      SET successes = s.successes + excluded.successes, failures = s.failures + excluded.failures,
          latency_ms = s.latency_ms + excluded.latency_ms,
          cooldown_until = greatest(s.cooldown_until, excluded.cooldown_until), updated_at = clock_timestamp()`)
  }
}
