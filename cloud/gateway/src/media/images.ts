import type { HttpTransport, ProviderOutput, ProviderStart } from '@hua/provider-callers'
import type { CloudDatabase } from '../../../api/src/db/client.ts'
import { GatewayHttpError } from '../admission/errors.ts'
import type { AdmittedMediaTaskInput, GatewayHandlers } from '../app.ts'
import type { GatewayReservations } from '../billing/reserve.ts'
import type { GatewaySettlements } from '../billing/settle.ts'
import type { Attempt, ChannelSelector } from '../channels/selection.ts'
import type { GatewayCloudApi } from '../contracts/cloud-api.ts'
import type { MediaTask } from '../contracts/http.ts'
import {
  recordMediaReceipt, releaseProvider, renewLease, type WorkLease,
} from '../db/leases.ts'
import type { ImageSubmission, prepareSeedream } from './image-caller.ts'
import type { GatewayMediaInputs } from './inputs.ts'
import { findMediaTaskByKey } from './lookup.ts'

export interface ImageTaskServices {
  readonly db: CloudDatabase
  readonly ledger: Pick<GatewayCloudApi<never>, 'lookup'>
  readonly inputs: Pick<GatewayMediaInputs, 'verify'>
  readonly reservations: Pick<GatewayReservations, 'acceptMedia'>
  readonly settlements: Pick<GatewaySettlements, 'release' | 'releaseUnsent'>
  readonly selector: Pick<ChannelSelector, 'submit'>
  readonly prepare: typeof prepareSeedream
  readonly transport: HttpTransport
  /** Same term as the channel selection policy. */
  readonly leaseMs: number
  readonly timeoutMs: number
  readonly pollMs: number
  /** Transfer under the live lease. Only delivery can settle and publish verified outputs. */
  readonly transfer: (lease: WorkLease, outputs: readonly ProviderOutput[]) => Promise<void>
  readonly delivered: (id: string) => Promise<MediaTask['outputs']>
}

/** Media task submission keeps running after acceptance even if the desktop connection closes. */
export class GatewayImageTasks {
  constructor(private readonly services: ImageTaskServices) {
    for (const ms of [services.leaseMs, services.timeoutMs, services.pollMs]) {
      if (!Number.isSafeInteger(ms) || ms <= 0) throw new RangeError('Expected a positive duration in milliseconds')
    }
  }

  readonly findMediaTaskByKey: GatewayHandlers['findMediaTaskByKey'] = (account, key) => {
    const { db, ledger, delivered } = this.services
    return findMediaTaskByKey(db, ledger, account, key, delivered)
  }

  /** Only the winner of the key and hold transaction can reach the selector. */
  readonly submitMediaTask: GatewayHandlers['submitMediaTask'] = async input => {
    const { request, client } = input
    const { inputs, prepare, reservations } = this.services
    if (request.kind !== 'image') throw new GatewayHttpError('HUA_GW_INVALID_REQUEST', 'Expected an image task')
    const image = prepare(request, await inputs.verify(input))
    // Keep the hash of the original wire request for replay, including the ordered input IDs.
    const accepted = await reservations.acceptMedia({ ...input, request: { ...request, params: image.params } })
    if (accepted.outcome === 'accepted') await this.dispatch(input, accepted.ref.id, image)
    const record = await this.findMediaTaskByKey(client.accountId, request.client_task_id)
    if (!record) throw new Error('The accepted image task disappeared')
    return record.snapshot
  }

  private async dispatch({ request }: AdmittedMediaTaskInput, id: string, image: ImageSubmission) {
    const { db, selector, settlements } = this.services
    const ref = { kind: 'media' as const, id }
    const result = await selector.submit({
      ref, model: request.model, formats: [image.format], requires: request.inputs.length ? { inputs: 'image' } : {},
    }, attempt => this.send(image, attempt))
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
          throw new GatewayHttpError(errorCode, 'No provider accepted the image task', {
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

  private async send(image: ImageSubmission, attempt: Attempt) {
    const { db, transport, timeoutMs, leaseMs } = this.services
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new DOMException('Image submission timed out', 'TimeoutError')), timeoutMs)
    const renewal = setInterval(() => {
      Promise.all([renewLease(db, attempt.lease, leaseMs), renewLease(db, attempt.slot, leaseMs)])
        .then(([owned, slot]) => {
          if (!owned || !slot) controller.abort()
        }, () => controller.abort())
    }, Math.ceil(leaseMs / 3))
    try {
      return await image.start(attempt, transport, controller.signal)
    } finally {
      clearTimeout(timer)
      clearInterval(renewal)
    }
  }

  /** A receipt never re-enters channel selection, including when storage fails or the lease expires. */
  private async receive(lease: WorkLease, result: ProviderStart) {
    const { db, settlements, pollMs, transfer } = this.services
    const id = result.providerTaskId
    if (id !== undefined && !/^[\w.:-]{1,128}$/.test(id)) return this.reconcile(lease)
    if (result.reconciling) return this.reconcile(lease, id)
    switch (result.status) {
      case 'running': {
        if (!id) return this.reconcile(lease)
        const nextCheck = new Date(Date.now() + Math.max(pollMs, result.retryAfterMs ?? 0))
        if (!Number.isFinite(nextCheck.getTime())) return this.reconcile(lease, id)
        await recordMediaReceipt(db, lease, { status: 'running', id, nextCheck })
        return
      }
      case 'succeeded':
        if (!result.outputs?.length) return this.reconcile(lease, id)
        if (await recordMediaReceipt(db, lease, { status: 'transferring', id: id ?? null })) {
          await transfer(lease, result.outputs)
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

  private async reconcile(lease: WorkLease, id: string | null = null) {
    await recordMediaReceipt(this.services.db, lease, { status: 'reconciling', id })
  }
}
