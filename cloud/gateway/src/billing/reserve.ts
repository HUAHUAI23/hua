import { uuidv7 } from '@hua/ids'
import { sql, type SQL } from 'drizzle-orm'
import { BillingError } from '../../../api/src/billing/reserve.ts'
import type { CloudDatabase } from '../../../api/src/db/client.ts'
import { PricingError } from '../../../api/src/pricing/quote.ts'
import { GatewayClientDisconnectedError, GatewayHttpError } from '../admission/errors.ts'
import type { AdmittedChatInput, AdmittedMediaTaskInput } from '../app.ts'
import type { CallRef, GatewayCloudApi, GatewayKind, PriceSpec, Reservation, Usage } from '../contracts/cloud-api.ts'
import type { ChatCall, MediaTask } from '../contracts/http.ts'
import { chatLimits, mediaLimits, mediaSpec, type LlmBilling, type MediaBilling } from './limits.ts'

export type GatewayTransaction = Parameters<Parameters<CloudDatabase['transaction']>[0]>[0]

export interface ReservationServices {
  readonly db: CloudDatabase
  readonly api: Pick<GatewayCloudApi<GatewayTransaction>, 'reserve'>
  /** Return undefined for a model without price settings. The call is then rejected before any write. */
  readonly llmBilling: (model: string) => LlmBilling | undefined
  readonly mediaBilling: (kind: 'image' | 'video', model: string) => MediaBilling | undefined
  /**
   * Verify the ordered inputs belong to this account and task key, then bind them to the new task in `tx`.
   * Called only when the request has inputs. Throwing rolls back the task and prevents the freeze.
   */
  readonly bindInputs: (tx: GatewayTransaction, input: AdmittedMediaTaskInput, taskId: string) => Promise<void>
}

export type RecordStatus = ChatCall['status'] | MediaTask['status']
export type AcceptedCall = { readonly outcome: 'accepted'; readonly ref: CallRef; readonly reservation: Reservation }
/** The key was accepted earlier with the same parameters. The caller must not submit to a provider. */
export type ReplayedCall = { readonly outcome: 'replayed'; readonly ref: CallRef; readonly status: RecordStatus }

type Prior = { id: string; status: RecordStatus; same: boolean }
type Admission = {
  kind: GatewayKind
  model: string
  provider: string
  spec?: PriceSpec
  limits: Usage
  /** Insert the record unless its key exists. Waits for a concurrent insert of the same key to end. */
  insert: (id: string) => SQL
  prior: SQL
  bind?: (tx: GatewayTransaction, id: string) => Promise<void>
}

function digest(paramsHash: string) {
  return sql`decode(${paramsHash}, 'hex')`
}

function priceUnavailable() {
  return new GatewayHttpError('HUA_GW_PRICE_UNAVAILABLE', 'The model has no valid price')
}

function requirePrice<T>(billing: T | undefined): T {
  if (!billing) throw priceUnavailable()
  return billing
}

/** Translate failures CLD-API confirmed before the freeze. Anything else keeps an unknown outcome. */
function toGatewayError(error: unknown) {
  if (error instanceof PricingError) {
    return error.code === 'HUA_API_BAD_REQUEST'
      ? new GatewayHttpError('HUA_GW_INVALID_REQUEST', 'The requested usage cannot be priced')
      : priceUnavailable()
  }
  if (error instanceof BillingError) {
    switch (error.code) {
      case 'HUA_BILLING_INSUFFICIENT':
        return new GatewayHttpError('HUA_GW_INSUFFICIENT_CREDITS', 'Insufficient available credits')
      case 'HUA_ENTITLEMENT_REQUIRED':
        // Access changed after authorization. Repeating the original key runs admission again.
        return new GatewayHttpError('HUA_GW_NOT_ENTITLED', 'The account entitlement changed', { retryable: true })
      case 'HUA_API_BAD_REQUEST':
      case 'HUA_BILLING_HOLD_CONFLICT':
        return error
      default:
        return error.code satisfies never
    }
  }
  return error
}

/**
 * Accept a call by writing its record and freezing its upper-bound price in one transaction.
 * The unique client key elects one winner, so a key holds credits at most once.
 * Provider requests belong after these methods return `accepted`.
 */
export class GatewayReservations {
  constructor(private readonly services: ReservationServices) {}

  /**
   * Freeze credits for a chat call. An existing key is rejected with 409 because streams cannot be replayed.
   * @param input - Authorized request holding a concurrency slot.
   * @returns The new record in `held` state and its reservation.
   */
  async acceptChat(input: AdmittedChatInput): Promise<AcceptedCall> {
    const { client, idempotencyKey, paramsHash, request } = input
    const billing = requirePrice(this.services.llmBilling(request.model))
    const result = await this.accept(input, {
      kind: 'llm', model: request.model, provider: billing.provider, limits: chatLimits(request, billing),
      // The record ID stands in for hold_id until the freeze succeeds in the same transaction.
      insert: id => sql`
        INSERT INTO gateway.gateway_llm_calls
          (id, account_id, device_id, client_call_id, hold_id, model_key, params_hash, price_version, status)
        VALUES (${id}, ${client.accountId}, ${client.deviceId}, ${idempotencyKey}, ${id}, ${request.model},
          ${digest(paramsHash)}, '', 'held')
        ON CONFLICT (account_id, client_call_id) DO NOTHING RETURNING id`,
      prior: sql`
        SELECT id, status, params_hash = ${digest(paramsHash)} AS same FROM gateway.gateway_llm_calls
        WHERE account_id = ${client.accountId} AND client_call_id = ${idempotencyKey}`,
    })
    if (result.outcome === 'accepted') return result
    throw new GatewayHttpError('HUA_GW_STREAM_NOT_REPLAYABLE', 'Chat stream cannot be replayed', {
      details: { id: result.ref.id, status: result.status },
    })
  }

  /**
   * Freeze credits for a media task and bind its uploaded inputs.
   * @param input - Authorized request holding a concurrency slot.
   * @returns The new `held` task, or the task already accepted for this key and parameters.
   */
  async acceptMedia(input: AdmittedMediaTaskInput): Promise<AcceptedCall | ReplayedCall> {
    const { client, paramsHash, request } = input
    const { client_task_id: key, kind, model, params, inputs } = request
    const billing = requirePrice(this.services.mediaBilling(kind, model))
    const spec = mediaSpec(request, billing)
    const promptLength = typeof params.prompt === 'string' ? params.prompt.length : 0
    return this.accept(input, {
      kind, model, provider: billing.provider, limits: mediaLimits(request, billing),
      ...(spec && { spec }),
      insert: id => sql`
        INSERT INTO gateway.gateway_tasks
          (id, account_id, device_id, client_task_id, hold_id, kind, model_key, params_hash, prompt_len,
           price_version, status)
        VALUES (${id}, ${client.accountId}, ${client.deviceId}, ${key}, ${id}, ${kind}, ${model},
          ${digest(paramsHash)}, ${promptLength}, '', 'held')
        ON CONFLICT (account_id, client_task_id) DO NOTHING RETURNING id`,
      prior: sql`
        SELECT id, status, params_hash = ${digest(paramsHash)} AS same FROM gateway.gateway_tasks
        WHERE account_id = ${client.accountId} AND client_task_id = ${key}`,
      ...(inputs.length > 0 && { bind: (tx, id) => this.services.bindInputs(tx, input, id) }),
    })
  }

  private async accept(input: AdmittedChatInput | AdmittedMediaTaskInput, admission: Admission):
  Promise<AcceptedCall | ReplayedCall> {
    const { client, authorization, signal } = input
    const { kind, model, provider, spec, limits } = admission
    // Nothing is frozen for a client that left while waiting for a slot.
    if (signal.aborted) throw new GatewayClientDisconnectedError()
    const ref: CallRef = { kind: kind === 'llm' ? 'llm' : 'media', id: uuidv7() }
    const table = kind === 'llm' ? sql`gateway.gateway_llm_calls` : sql`gateway.gateway_tasks`
    try {
      return await this.services.db.transaction(async tx => {
        const inserted = await tx.execute(admission.insert(ref.id))
        if (inserted.length === 0) {
          const [prior] = await tx.execute<Prior>(admission.prior)
          if (!prior) throw new Error('The accepted record disappeared')
          if (!prior.same) {
            throw new GatewayHttpError('HUA_GW_KEY_CONFLICT', 'The key was already used with different parameters')
          }
          return { outcome: 'replayed' as const, ref: { ...ref, id: prior.id }, status: prior.status }
        }
        await admission.bind?.(tx, ref.id)
        const reservation = await this.services.api.reserve(tx, client.accountId, ref,
          authorization.entitlementVersion, { model, provider, taskKind: kind, ...(spec && { spec }) }, limits)
        // A record nobody submits becomes due when its hold expires, so the worker can release it.
        await tx.execute(sql`
          UPDATE ${table} SET hold_id = ${reservation.holdId}, price_version = ${String(reservation.priceVersion)},
            next_check_at = ${reservation.expiresAt.toISOString()}
          WHERE id = ${ref.id}`)
        return { outcome: 'accepted' as const, ref, reservation }
      })
    } catch (error) {
      throw toGatewayError(error)
    }
  }
}
