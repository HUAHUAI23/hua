/**
 * Media task submission, polling, cancellation, lease renewal, and crash-takeover recovery.
 * Pinned channel credentials are opened only while holding a live work lease; stale lease holders
 * abort in-flight work and cannot overwrite state or billing.
 */
import type { HttpTransport, ProviderOutput, ProviderPoll, ProviderStart } from '@hua/provider-callers'
import { sql } from 'drizzle-orm'
import type { CloudDatabase } from '../../../api/src/db/client.ts'
import { GatewayHttpError } from '../admission/errors.ts'
import type { AdmittedMediaTaskInput, GatewayHandlers, MediaTaskRequest } from '../app.ts'
import type { GatewayReservations } from '../billing/reserve.ts'
import type { GatewaySettlements } from '../billing/settle.ts'
import type { PlatformChannels } from '../channels/platform.ts'
import type { Attempt, ChannelSelector, Requirements } from '../channels/selection.ts'
import type { GatewayCloudApi } from '../contracts/cloud-api.ts'
import type { MediaTask } from '../contracts/http.ts'
import {
  beginMediaTransfer,
  beginReconciliation,
  recordMediaReceipt,
  releaseProvider,
  renewLease,
  rescheduleMedia,
  type Completion,
  type WorkLease,
} from '../db/leases.ts'
import type { GatewayMediaInputs, VerifiedInput } from './inputs.ts'
import { findMediaTaskById, findMediaTaskByKey } from './lookup.ts'
import type { MediaPollerTarget, MediaTaskPoller, PinnedMediaAttempt } from './poller.ts'

/** Validated media generation plan ready for reservation pricing and single-channel dispatch. */
export interface MediaSubmission {
  readonly params: MediaTaskRequest['params']
  readonly format: string
  readonly requires?: Requirements
  start(attempt: Attempt, transport: HttpTransport, signal: AbortSignal): Promise<ProviderStart>
}

export type MediaPreparer = (
  request: MediaTaskRequest,
  verified: ReadonlyMap<string, VerifiedInput>,
) => MediaSubmission

export interface MediaTaskServices {
  readonly db: CloudDatabase
  readonly ledger: Pick<GatewayCloudApi<never>, 'lookup'>
  readonly inputs: Pick<GatewayMediaInputs, 'verify'>
  readonly reservations: Pick<GatewayReservations, 'acceptMedia'>
  readonly settlements: Pick<GatewaySettlements, 'release' | 'releaseUnsent'>
  readonly selector: Pick<ChannelSelector, 'submit'>
  readonly image?: MediaPreparer
  readonly video?: MediaPreparer
  readonly transport: HttpTransport
  /** Same term as the channel selection policy. */
  readonly leaseMs: number
  readonly timeoutMs: number
  readonly pollMs: number
  /** Transfer under the live lease. Only delivery can settle and publish verified outputs. */
  readonly transfer: MediaPollServices['transfer']
  readonly delivered: (id: string) => Promise<MediaTask['outputs']>
}

function isUniqueViolation(error: unknown): boolean {
  for (let current: unknown = error; typeof current === 'object' && current !== null;) {
    if ('code' in current && current.code === '23505') return true
    current = 'cause' in current ? current.cause : null
  }
  return false
}

function watchLease({ db, leaseMs }: Pick<MediaTaskServices, 'db' | 'leaseMs'>, lease: WorkLease) {
  const controller = new AbortController()
  let pending: Promise<void> | undefined
  const timer = setInterval(() => {
    if (pending) return
    pending = renewLease(db, lease, leaseMs).then(owned => {
      if (!owned) controller.abort(new Error('The media task lease was taken over'))
    }, () => {
      controller.abort(new Error('The media task lease could not be renewed'))
    }).finally(() => {
      pending = undefined
      if (controller.signal.aborted) clearInterval(timer)
    })
  }, Math.max(10, Math.floor(leaseMs / 3)))
  return {
    signal: controller.signal,
    async stop() {
      clearInterval(timer)
      await pending
    },
  }
}

/** Media task submission keeps running after acceptance even if the desktop connection closes. */
export class GatewayMediaTasks {
  constructor(private readonly services: MediaTaskServices) {
    for (const ms of [services.leaseMs, services.timeoutMs, services.pollMs]) {
      if (!Number.isSafeInteger(ms) || ms <= 0) throw new RangeError('Expected a positive duration in milliseconds')
    }
    if (!services.image && !services.video) {
      throw new RangeError('Expected at least one media task preparer')
    }
  }

  readonly findMediaTaskByKey: GatewayHandlers['findMediaTaskByKey'] = (account, key) => {
    const { db, ledger, delivered } = this.services
    return findMediaTaskByKey(db, ledger, account, key, delivered)
  }

  /** Only the winner of the key and hold transaction can reach the selector. */
  readonly submitMediaTask: GatewayHandlers['submitMediaTask'] = async input => {
    const { request, client } = input
    const { inputs, reservations } = this.services
    const prepare = request.kind === 'image' ? this.services.image : this.services.video
    if (!prepare) {
      const expected = request.kind === 'image' ? 'video' : 'image'
      throw new GatewayHttpError('HUA_GW_INVALID_REQUEST', `Expected a${expected === 'image' ? 'n image' : ' video'} task`)
    }
    const plan = prepare(request, await inputs.verify(input))
    // Keep the hash of the original wire request for replay, including the ordered input IDs.
    const accepted = await reservations.acceptMedia({ ...input, request: { ...request, params: plan.params } })
    if (accepted.outcome === 'accepted') await this.dispatch(input, accepted.ref.id, plan)
    const record = await this.findMediaTaskByKey(client.accountId, request.client_task_id)
    if (!record) throw new Error(`The accepted ${request.kind} task disappeared`)
    return record.snapshot
  }

  private async dispatch({ request }: AdmittedMediaTaskInput, id: string, plan: MediaSubmission) {
    const { db, selector, settlements } = this.services
    const ref = { kind: 'media' as const, id }
    const requires = plan.requires ?? (request.inputs.length ? { inputs: 'image' } : {})
    const result = await selector.submit(
      { ref, model: request.model, formats: [plan.format], requires },
      attempt => this.send(request.kind, plan, attempt),
    )
    switch (result.status) {
      case 'superseded': return
      case 'unknown': return this.reconcile(result.lease)
      case 'rejected':
      case 'unavailable': {
        const errorCode = result.status === 'rejected' ? 'HUA_GW_UPSTREAM_REJECTED' : 'HUA_GW_NO_CHANNEL'
        const closed = result.lease
          ? await settlements.release(result.lease, { from: 'submitting', to: 'failed', errorCode })
          : await settlements.releaseUnsent(ref, { to: 'failed', errorCode })
        if (closed.outcome === 'closed') {
          throw new GatewayHttpError(errorCode, `No provider accepted the ${request.kind} task`, {
            details: { id, status: 'failed' },
            ...(result.status === 'unavailable' && result.retryAfterMs !== undefined
              && { retryAfterSeconds: Math.ceil(result.retryAfterMs / 1000) }),
          })
        }
        return
      }
      case 'accepted':
        try {
          await this.receive(result.lease, result.value)
        } finally {
          // A slot the database cannot release expires on its own.
          await releaseProvider(db, result.slot).catch((unavailable: unknown) => { void unavailable })
        }
        return
      default: return result satisfies never
    }
  }

  private async send(kind: 'image' | 'video', plan: MediaSubmission, attempt: Attempt) {
    const { db, transport, timeoutMs, leaseMs } = this.services
    const controller = new AbortController()
    const label = kind === 'image' ? 'Image' : 'Video'
    const timer = setTimeout(() => {
      controller.abort(new DOMException(`${label} submission timed out`, 'TimeoutError'))
    }, timeoutMs)
    const renewal = setInterval(() => {
      Promise.all([renewLease(db, attempt.lease, leaseMs), renewLease(db, attempt.slot, leaseMs)])
        .then(([owned]) => {
          if (!owned) controller.abort()
        }, (unavailable: unknown) => { void unavailable })
    }, Math.ceil(leaseMs / 3))
    try {
      return await plan.start(attempt, transport, controller.signal)
    } finally {
      clearTimeout(timer)
      clearInterval(renewal)
    }
  }

  /** A receipt never re-enters channel selection, including when storage fails or the lease expires. */
  private async receive(lease: WorkLease, result: ProviderStart) {
    const { settlements, pollMs, transfer } = this.services
    const id = result.providerTaskId
    if (id !== undefined && !/^[\w.:-]{1,128}$/.test(id)) return this.reconcile(lease)
    if (result.reconciling) return this.reconcile(lease, id)
    switch (result.status) {
      case 'running': {
        if (!id) return this.reconcile(lease)
        const nextCheck = new Date(Date.now() + Math.max(pollMs, result.retryAfterMs ?? 0))
        if (!Number.isFinite(nextCheck.getTime())) return this.reconcile(lease, id)
        await this.saveReceipt(lease, { status: 'running', id, nextCheck })
        return
      }
      case 'succeeded':
        if (!result.outputs?.length) return this.reconcile(lease, id)
        if (await this.saveReceipt(lease, { status: 'transferring', id: id ?? null })) {
          const { signal, stop } = watchLease(this.services, lease)
          try {
            await transfer(lease, result.outputs, result.usage, signal)
          } catch (transferErr: unknown) {
            void transferErr
            if (!signal.aborted) await rescheduleMedia(this.services.db, lease, new Date(Date.now() + pollMs), true)
          } finally {
            await stop()
          }
        }
        return
      case 'failed':
        await settlements.release(lease, { from: 'submitting', to: 'failed', errorCode: 'HUA_GW_UPSTREAM_REJECTED' })
        return
      case 'cancelled':
        await settlements.release(lease, { from: 'submitting', to: 'cancelled' })
        return
      default: return result.status satisfies never
    }
  }

  private async saveReceipt(lease: WorkLease, receipt: Parameters<typeof recordMediaReceipt>[2]): Promise<boolean> {
    try {
      return await recordMediaReceipt(this.services.db, lease, receipt)
    } catch (error) {
      if (receipt.id !== null && isUniqueViolation(error)) {
        await recordMediaReceipt(this.services.db, lease, { status: 'reconciling', id: null })
        return false
      }
      throw error
    }
  }

  private async reconcile(lease: WorkLease, id: string | null = null) {
    await this.saveReceipt(lease, { status: 'reconciling', id })
  }
}

const DEFAULT_MAX_POLL_MS = 300_000

type ActiveStatus = Exclude<MediaTask['status'], 'succeeded' | 'failed' | 'cancelled'>

type TaskRow = {
  id: string
  kind: 'image' | 'video'
  model_key: string
  status: ActiveStatus
  channel_id: string | null
  channel_revision: string | null
  submission_id: string | null
  provider_task_id: string | null
  stored_outputs: number
  all_verified: boolean
  cancel_requested: boolean
  version: string
}

type ChannelOutcome =
  | { readonly action: 'lease_lost' }
  | { readonly action: 'missing_poller' }
  | { readonly action: 'cancelled' }
  | { readonly action: 'retry_poll'; readonly retryAfterMs?: number }
  | { readonly action: 'reconcile'; readonly retryAfterMs?: number }
  | { readonly action: 'polled'; readonly poll: ProviderPoll }

/** Dependencies required to read, cancel, and advance gateway media tasks. */
export interface MediaPollServices {
  readonly db: CloudDatabase
  readonly ledger: Pick<GatewayCloudApi<never>, 'lookup'>
  readonly channels: Pick<PlatformChannels, 'withCredential'>
  readonly settlements: Pick<GatewaySettlements, 'release' | 'releaseUnsent'>
  readonly resolvePoller: (target: MediaPollerTarget) => MediaTaskPoller | undefined
  readonly transport: HttpTransport
  /** Work lease term in milliseconds, renewed every one-third term while active. */
  readonly leaseMs: number
  /** Per-request upstream HTTP timeout in milliseconds for `cancel` and `poll`. */
  readonly timeoutMs: number
  /** Minimum delay in milliseconds before the next scheduled poll. */
  readonly pollMs: number
  /** Maximum delay in milliseconds capping provider-requested or reconciliation waits. */
  readonly maxPollMs?: number
  readonly now?: () => number
  /** Transfer verified deliverables under the live lease before settling. */
  readonly transfer: (
    lease: WorkLease,
    outputs: readonly ProviderOutput[],
    usage?: Readonly<Record<string, number>>,
    signal?: AbortSignal,
  ) => Promise<void>
  readonly delivered: (id: string) => Promise<MediaTask['outputs']>
}

function isTerminal(status: MediaTask['status']): status is 'succeeded' | 'failed' | 'cancelled' {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled'
}

function safeRetryAfterMs(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.ceil(value) : undefined
}

function classifyPollError(error: unknown): { retryable: boolean; retryAfterMs?: number } {
  const fields: { name?: unknown; code?: unknown; statusCode?: unknown; retryAfterMs?: unknown } =
    typeof error === 'object' && error !== null ? error : {}
  const retryAfterMs = safeRetryAfterMs(fields.retryAfterMs)
  const status = typeof fields.statusCode === 'number' ? fields.statusCode : undefined
  const retryable = fields.code === 'HUA_GEN_PROVIDER_RETRYABLE'
    || fields.name === 'TimeoutError'
    || status === 408
    || status === 429
    || (status !== undefined && status >= 500)
  return { retryable, ...(retryAfterMs !== undefined && { retryAfterMs }) }
}

/** Coordinates desktop status reads, cancellation requests, and worker-driven polling on pinned channels. */
export class GatewayMediaPoller {
  readonly #running = new Set<Promise<void>>()
  readonly #maxPollMs: number
  readonly #now: () => number

  constructor(private readonly services: MediaPollServices) {
    const maxPollMs = services.maxPollMs ?? Math.max(services.pollMs, DEFAULT_MAX_POLL_MS)
    for (const ms of [services.leaseMs, services.timeoutMs, services.pollMs, maxPollMs]) {
      if (!Number.isSafeInteger(ms) || ms <= 0) {
        throw new RangeError('Expected a positive safe integer duration in milliseconds')
      }
    }
    if (maxPollMs < services.pollMs) {
      throw new RangeError('maxPollMs must be greater than or equal to pollMs')
    }
    this.#maxPollMs = maxPollMs
    this.#now = services.now ?? (() => Date.now())
  }

  /** Read an accepted task snapshot by its original account and `client_task_id`. */
  readonly findMediaTaskByKey: GatewayHandlers['findMediaTaskByKey'] = (accountId, key) => {
    const { db, ledger, delivered } = this.services
    return findMediaTaskByKey(db, ledger, accountId, key, delivered)
  }

  /** Read an accepted task snapshot by its gateway task ID. */
  readonly findMediaTaskById: GatewayHandlers['findMediaTaskById'] = (id, accountId) => {
    const { db, ledger, delivered } = this.services
    return findMediaTaskById(db, ledger, id, delivered, accountId)
  }

  /**
   * Record cancellation intent once, immediately closing an unclaimed `held` task and otherwise
   * waking the worker to confirm cancellation on the pinned channel.
   */
  readonly cancelMediaTask: GatewayHandlers['cancelMediaTask'] = async (record, client) => {
    if (isTerminal(record.snapshot.status)) {
      return { status: 200, snapshot: record.snapshot }
    }
    const { db, ledger, settlements, delivered } = this.services
    const { id } = record.snapshot
    await db.execute(sql`
      UPDATE gateway.gateway_tasks
      SET cancel_requested_at = clock_timestamp(),
          next_check_at = least(coalesce(next_check_at, clock_timestamp()), clock_timestamp()),
          updated_at = clock_timestamp()
      WHERE id = ${id} AND account_id = ${client.accountId}
        AND cancel_requested_at IS NULL
        AND status NOT IN ('succeeded', 'failed', 'cancelled')`)
    await settlements.releaseUnsent({ kind: 'media', id }, { to: 'cancelled' })
    const fresh = await findMediaTaskById(db, ledger, id, delivered, client.accountId)
    if (!fresh) throw new Error('The accepted media task disappeared')
    return {
      status: isTerminal(fresh.snapshot.status) ? 200 : 202,
      snapshot: fresh.snapshot,
    }
  }

  /** Resolves once all in-flight `advance` executions settle. */
  async settled(): Promise<void> {
    while (this.#running.size > 0) await Promise.allSettled(this.#running)
  }

  /**
   * Drive one worker-claimed media task lease through cancellation, polling, transfer handoff, or recovery.
   * Duplicate deliveries and stale lease versions return without modifying state or billing.
   * @param id - Gateway media task UUIDv7.
   * @param leaseVersion - Monotonic `lease_version` granted when the worker claimed the due task.
   */
  advance(id: string, leaseVersion: bigint): Promise<void> {
    const work = this.#advance(id, leaseVersion)
    this.#running.add(work)
    const cleanup = () => { this.#running.delete(work) }
    work.then(cleanup, cleanup)
    return work
  }

  #nextCheck(retryAfterMs?: number): Date {
    const requested = safeRetryAfterMs(retryAfterMs) ?? 0
    const delayMs = Math.min(this.#maxPollMs, Math.max(this.services.pollMs, requested))
    return new Date(this.#now() + delayMs)
  }

  async #callWithTimeout<T>(leaseSignal: AbortSignal, call: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const timeoutController = new AbortController()
    const timer = setTimeout(
      () => timeoutController.abort(new DOMException('Media provider request timed out', 'TimeoutError')),
      this.services.timeoutMs,
    )
    const signal = AbortSignal.any([leaseSignal, timeoutController.signal])
    try {
      return await call(signal)
    } finally {
      clearTimeout(timer)
    }
  }

  async #advance(id: string, leaseVersion: bigint): Promise<void> {
    const { db, settlements, transfer } = this.services
    // Consume the worker version once. Only the winner can renew, call the provider or settle.
    const [row] = await db.execute<TaskRow>(sql`
      WITH locked AS MATERIALIZED (
        SELECT id, lease_until FROM gateway.gateway_tasks
        WHERE id = ${id} AND lease_version = ${leaseVersion}
          AND status NOT IN ('succeeded', 'failed', 'cancelled')
        FOR UPDATE
      )
      UPDATE gateway.gateway_tasks
      SET lease_version = lease_version + 1, updated_at = clock_timestamp()
      WHERE id IN (SELECT id FROM locked WHERE lease_until > clock_timestamp())
      RETURNING id, kind, model_key, status, channel_id, channel_revision::text AS channel_revision,
                submission_id, provider_task_id, cardinality(output_object_keys) AS stored_outputs,
                cardinality(output_object_keys) > 0 AND cardinality(output_object_keys) = (
                  SELECT count(*) FROM gateway.gateway_temp_objects o WHERE o.task_id = gateway_tasks.id
                    AND o.object_key = ANY(gateway_tasks.output_object_keys)
                    AND o.purpose = 'output' AND o.verified_at IS NOT NULL AND o.deleted_at IS NULL
                ) AS all_verified,
                cancel_requested_at IS NOT NULL AS cancel_requested, lease_version::text AS version`)
    if (!row) return
    const lease: WorkLease = { kind: 'media', id, version: BigInt(row.version) }
    const currentStatus = row.status

    if (currentStatus === 'held') {
      const end = row.cancel_requested
        ? { from: 'held', to: 'cancelled' } as const
        : { from: 'held', to: 'failed', errorCode: 'HUA_GW_DELIVERY_FAILED' } as const
      const closed = await settlements.release(lease, end)
      if (closed.outcome === 'reconciling') {
        await rescheduleMedia(db, lease, this.#nextCheck(), row.cancel_requested)
      }
      return
    }

    if (currentStatus === 'submitting' && (!row.provider_task_id || !row.channel_id)) {
      if (await beginReconciliation(db, lease, 'submitting')) {
        await rescheduleMedia(db, lease, this.#nextCheck(this.#maxPollMs), row.cancel_requested)
      }
      return
    }

    if (currentStatus === 'transferring' && (!row.provider_task_id || row.all_verified)) {
      if (row.stored_outputs > 0) {
        await this.#runTransferOnly(lease)
        return
      }
      // Synchronous response was lost before outputs were persisted and no provider task ID exists to re-fetch.
      const closed = await settlements.release(lease, {
        from: 'transferring',
        to: 'failed',
        errorCode: 'HUA_GW_DELIVERY_FAILED',
      })
      if (closed.outcome === 'reconciling') {
        await rescheduleMedia(db, lease, this.#nextCheck(), true)
      }
      return
    }

    if (!row.provider_task_id || !row.channel_id) {
      await rescheduleMedia(db, lease, this.#nextCheck(this.#maxPollMs), row.cancel_requested)
      return
    }

    await this.#pollPinnedChannel(lease, row, currentStatus, row.provider_task_id, transfer)
  }

  async #runTransferOnly(lease: WorkLease): Promise<void> {
    const { db, transfer } = this.services
    const { signal, stop } = watchLease(this.services, lease)
    try {
      await transfer(lease, [], undefined, signal)
    } catch (transferErr: unknown) {
      void transferErr
      if (!signal.aborted) {
        await rescheduleMedia(db, lease, this.#nextCheck(), true)
      }
    } finally {
      await stop()
    }
  }

  async #pollPinnedChannel(
    lease: WorkLease,
    row: TaskRow,
    currentStatus: Exclude<ActiveStatus, 'held'>,
    providerTaskId: string,
    transfer: MediaPollServices['transfer'],
  ): Promise<void> {
    const { db, channels, settlements, resolvePoller, transport } = this.services
    const { signal, stop } = watchLease(this.services, lease)
    try {
      let outcome: ChannelOutcome | null
      try {
        outcome = await channels.withCredential(lease, async (route, key): Promise<ChannelOutcome> => {
          if (signal.aborted) return { action: 'lease_lost' }
          const upstreamModel = Object.hasOwn(route.modelAliases, row.model_key)
            ? route.modelAliases[row.model_key]!
            : row.model_key
          const poller = resolvePoller({ kind: row.kind, model: row.model_key, upstreamModel, route })
          if (!poller) return { action: 'missing_poller' }
          const attempt: PinnedMediaAttempt = {
            id: row.id,
            kind: row.kind,
            model: row.model_key,
            upstreamModel,
            submissionId: row.submission_id,
            providerTaskId,
            route,
            key,
            lease,
          }

          if (row.cancel_requested && currentStatus !== 'transferring' && poller.cancel) {
            try {
              await this.#callWithTimeout(signal, requestSignal =>
                poller.cancel!(attempt, transport, requestSignal))
              return signal.aborted ? { action: 'lease_lost' } : { action: 'cancelled' }
            } catch (cancelErr: unknown) {
              void cancelErr
              if (signal.aborted) return { action: 'lease_lost' }
              // Unsupported or unconfirmed cancellation falls through to poll so completed deliverables still settle.
            }
          }

          try {
            const poll = await this.#callWithTimeout(signal, requestSignal =>
              poller.poll(attempt, transport, requestSignal))
            return signal.aborted ? { action: 'lease_lost' } : { action: 'polled', poll }
          } catch (pollErr: unknown) {
            if (signal.aborted) return { action: 'lease_lost' }
            const { retryable, retryAfterMs } = classifyPollError(pollErr)
            return retryable
              ? { action: 'retry_poll', ...(retryAfterMs !== undefined && { retryAfterMs }) }
              : { action: 'reconcile', ...(retryAfterMs !== undefined && { retryAfterMs }) }
          }
        })
      } catch (credentialErr: unknown) {
        void credentialErr
        outcome = signal.aborted ? { action: 'lease_lost' } : { action: 'reconcile' }
      }

      if (signal.aborted || outcome === null || outcome.action === 'lease_lost') return

      switch (outcome.action) {
        case 'missing_poller': {
          if (currentStatus === 'transferring' && row.stored_outputs === 0) {
            const closed = await settlements.release(lease, {
              from: 'transferring',
              to: 'failed',
              errorCode: 'HUA_GW_DELIVERY_FAILED',
            })
            if (closed.outcome === 'reconciling' && !signal.aborted) {
              await rescheduleMedia(db, lease, this.#nextCheck(), true)
            }
            return
          }
          await this.#reconcile(lease, signal, currentStatus, this.#maxPollMs, row.cancel_requested)
          return
        }
        case 'cancelled': {
          const closed = await settlements.release(lease, { from: currentStatus, to: 'cancelled' })
          if (closed.outcome === 'reconciling' && !signal.aborted) {
            await rescheduleMedia(db, lease, this.#nextCheck(), true)
          }
          return
        }
        case 'retry_poll':
          await rescheduleMedia(db, lease, this.#nextCheck(outcome.retryAfterMs), row.cancel_requested)
          return
        case 'reconcile':
          await this.#reconcile(lease, signal, currentStatus, outcome.retryAfterMs ?? this.#maxPollMs, row.cancel_requested)
          return
        case 'polled':
          await this.#handlePoll(
            lease,
            row,
            currentStatus,
            providerTaskId,
            outcome.poll,
            signal,
            transfer,
          )
          return
        default:
          return outcome satisfies never
      }
    } finally {
      await stop()
    }
  }

  async #handlePoll(
    lease: WorkLease,
    row: TaskRow,
    currentStatus: Exclude<ActiveStatus, 'held'>,
    providerTaskId: string,
    poll: ProviderPoll,
    signal: AbortSignal,
    transfer: MediaPollServices['transfer'],
  ): Promise<void> {
    const { db, settlements } = this.services
    if (poll.providerTaskId !== providerTaskId) {
      await this.#reconcile(lease, signal, currentStatus, this.#maxPollMs, row.cancel_requested)
      return
    }
    if (poll.reconciling) {
      await this.#reconcile(lease, signal, currentStatus, poll.retryAfterMs, row.cancel_requested)
      return
    }
    switch (poll.status) {
      case 'queued':
      case 'running':
        await rescheduleMedia(db, lease, this.#nextCheck(poll.retryAfterMs), row.cancel_requested, true)
        return
      case 'cancelled': {
        const closed = await settlements.release(lease, { from: currentStatus, to: 'cancelled' })
        if (closed.outcome === 'reconciling' && !signal.aborted) {
          await rescheduleMedia(db, lease, this.#nextCheck(), true)
        }
        return
      }
      case 'failed': {
        const closed = await settlements.release(lease, {
          from: currentStatus,
          to: 'failed',
          errorCode: 'HUA_GW_UPSTREAM_REJECTED',
        })
        if (closed.outcome === 'reconciling' && !signal.aborted) {
          await rescheduleMedia(db, lease, this.#nextCheck(), row.cancel_requested)
        }
        return
      }
      case 'succeeded': {
        if (!poll.outputs?.length) {
          await this.#reconcile(lease, signal, currentStatus, poll.retryAfterMs ?? this.#maxPollMs, row.cancel_requested)
          return
        }
        if (currentStatus === 'submitting') {
          // Submitting tasks without a prior running transition move through reconciliation before transfer.
          if (!await beginReconciliation(db, lease, 'submitting') || signal.aborted) return
        }
        if (!await beginMediaTransfer(db, lease) || signal.aborted) return
        try {
          await transfer(lease, poll.outputs, poll.usage, signal)
        } catch (transferErr: unknown) {
          void transferErr
          if (!signal.aborted) {
            await rescheduleMedia(db, lease, this.#nextCheck(), true)
          }
        }
        return
      }
      default:
        return poll.status satisfies never
    }
  }

  async #reconcile(
    lease: WorkLease,
    signal: AbortSignal,
    from: Completion['from'],
    retryAfterMs: number | undefined,
    sawCancel: boolean,
  ): Promise<void> {
    const { db } = this.services
    if (from !== 'reconciling') {
      if (!await beginReconciliation(db, lease, from)) return
    }
    if (!signal.aborted) await rescheduleMedia(db, lease, this.#nextCheck(retryAfterMs), sawCancel)
  }
}
