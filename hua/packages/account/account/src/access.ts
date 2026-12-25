/** Host-only account identity, restricted cloud operations and structured error decoding. */
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { AccountErrorCode } from './types.ts'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const UUID_V7_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const UNSIGNED_DECIMAL = /^(0|[1-9][0-9]*)$/
const POSITIVE_DECIMAL = /^[1-9][0-9]*$/
const SHA256_HEX = /^[0-9a-f]{64}$/
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
const HEADER_VALUE = /^[\t !-~]+$/
const UPPER_ERROR_CODE = /^[A-Z][A-Z0-9_]{1,99}$/
const MAX_RETRY_AFTER_MS = 3_600_000

const FORBIDDEN_ATTRIBUTION_HEADERS = new Set([
  'authorization',
  'cookie',
  'content-length',
  'content-type',
  'host',
  'idempotency-key',
  'x-client-platform',
  'x-client-version',
  'x-hua-device-id',
])

/** Stable account failure with a localizable code. */
export class AccountError extends HarnessError {
  override readonly code: AccountErrorCode
  constructor(code: AccountErrorCode, message: string, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'AccountError'
    this.code = code
  }
}

/** Safe details parsed from a Cloud API or Gateway error payload. */
export interface CloudErrorDetails {
  readonly id?: string
  readonly status?: string
}

/** Structured Cloud API or Gateway HTTP error without raw response bodies. */
export class CloudHttpError extends HarnessError {
  override readonly code: string
  readonly status: number
  /** The response body carried no error code, so `code` was derived from the status and may not come from Hua Cloud. */
  readonly codeInferred: boolean
  readonly retryable: boolean
  readonly retryAfterMs?: number
  readonly details?: CloudErrorDetails

  /**
   * @param code - Stable uppercase machine error code (`HUA_*`).
   * @param status - HTTP status code (100..599).
   * @param options - Retryability, Retry-After delay, safe details, whether the code was inferred, and optional cause.
   */
  constructor(
    code: string,
    status: number,
    options: {
      readonly retryable?: boolean
      readonly retryAfterMs?: number
      readonly details?: CloudErrorDetails
      readonly codeInferred?: boolean
      readonly cause?: unknown
    } = {},
  ) {
    super(code, code, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'CloudHttpError'
    this.code = code
    this.status = status
    this.codeInferred = options.codeInferred ?? false
    this.retryable = options.retryable ?? false
    if (options.retryAfterMs !== undefined) this.retryAfterMs = options.retryAfterMs
    if (options.details !== undefined) this.details = options.details
  }
}

/**
 * Whether a failed request certainly never reached the server. Only DNS and connection establishment failures qualify.
 * After any other failure the server may have accepted the request, so its outcome is unknown.
 * @param error - Failure raised by `fetch`, also available as the cause of `HUA_ACCOUNT_UNAVAILABLE`.
 * @returns True when sending the request again cannot repeat its effect.
 */
export function failedBeforeDelivery(error: unknown): boolean {
  if (error instanceof TypeError) return failedBeforeDelivery(error.cause)
  if (error instanceof AggregateError) return error.errors.length > 0 && error.errors.every(failedBeforeDelivery)
  if (typeof error !== 'object' || error === null || !('code' in error) || typeof error.code !== 'string') return false
  return ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT'].includes(error.code)
    || ('syscall' in error && error.syscall === 'connect'
      && ['ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN', 'ETIMEDOUT'].includes(error.code))
}

function parseRetryAfterHeader(header: string | null, now: number): number | undefined {
  if (!header) return undefined
  const trimmed = header.trim()
  if (/^[0-9]+$/.test(trimmed)) {
    const seconds = Number(trimmed)
    return Number.isFinite(seconds) ? Math.min(MAX_RETRY_AFTER_MS, Math.max(0, seconds * 1000)) : MAX_RETRY_AFTER_MS
  }
  const dateMs = Date.parse(trimmed)
  if (!Number.isNaN(dateMs)) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, dateMs - now))
  }
  return undefined
}

function fallbackCloudCode(status: number, gateway: boolean): string {
  if (gateway) {
    if (status === 401) return 'HUA_GW_AUTH_REQUIRED'
    if (status === 402) return 'HUA_GW_INSUFFICIENT_CREDITS'
    if (status === 403) return 'HUA_GW_NOT_ENTITLED'
    if (status === 404) return 'HUA_GW_NOT_FOUND'
    if (status === 409) return 'HUA_GW_KEY_CONFLICT'
    if (status === 410) return 'HUA_GW_EXPIRED'
    if (status === 413) return 'HUA_GW_INPUT_TOO_LARGE'
    if (status === 429) return 'HUA_GW_RATE_LIMITED'
    if (status >= 500) return 'HUA_GW_ADMISSION_UNAVAILABLE'
    return 'HUA_GW_INVALID_REQUEST'
  }
  if (status === 401) return 'AUTH_REQUIRED'
  if (status === 403) return 'NOT_ENTITLED'
  if (status === 404) return 'HUA_NOT_FOUND'
  if (status === 409) return 'KEY_CONFLICT'
  if (status === 410) return 'EXPIRED'
  if (status === 429) return 'RATE_LIMITED'
  return status >= 500 ? 'HUA_ACCOUNT_UNAVAILABLE' : 'HUA_INVALID_REQUEST'
}

/**
 * Decode an error Response into {@link CloudHttpError} without retaining untrusted body text.
 * @param response - Non-2xx HTTP response from Cloud API or AI Gateway.
 * @param options - Clock and whether the endpoint belongs to the AI Gateway.
 * @returns Structured {@link CloudHttpError} with localized-routing code and Retry-After hint.
 */
export async function readCloudHttpError(
  response: Response,
  options: { readonly now?: number; readonly gateway?: boolean } = {},
): Promise<CloudHttpError> {
  const now = options.now ?? Date.now()
  const gateway = options.gateway ?? false
  const retryAfterMs = parseRetryAfterHeader(response.headers.get('Retry-After'), now)
  let parsed: unknown = null
  try {
    const raw = await response.text()
    parsed = raw ? JSON.parse(raw) : null
  } catch (_unreadableOrNonJsonBody) {
    parsed = null
  }
  const obj = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
    ? parsed as Record<string, unknown>
    : null
  const bodyCode = typeof obj?.code === 'string' && UPPER_ERROR_CODE.test(obj.code) ? obj.code : undefined
  const code = bodyCode ?? fallbackCloudCode(response.status, gateway)
  const retryable = typeof obj?.retryable === 'boolean'
    ? obj.retryable
    : response.status === 429 || response.status === 503
  const rawDetails = typeof obj?.details === 'object' && obj.details !== null && !Array.isArray(obj.details)
    ? obj.details as Record<string, unknown>
    : null
  const id = typeof rawDetails?.id === 'string' && UUID_V7_PATTERN.test(rawDetails.id) ? rawDetails.id : undefined
  const detailStatus = typeof rawDetails?.status === 'string' && rawDetails.status.length <= 64
    ? rawDetails.status
    : undefined
  const details = id !== undefined || detailStatus !== undefined
    ? { ...(id === undefined ? {} : { id }), ...(detailStatus === undefined ? {} : { status: detailStatus }) }
    : undefined
  return new CloudHttpError(code, response.status, {
    codeInferred: bodyCode === undefined,
    retryable,
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    ...(details === undefined ? {} : { details }),
  })
}

/** Identity confirmed by /me, scoped to one login in one cloud environment. */
export interface AccountBinding {
  readonly userId: Branded<'HuaCloudUserId'>
  readonly accountId: Branded<'HuaCloudAccountId'>
  readonly environment: string
  readonly generation: number
}

/** Payment channels accepted by order creation. */
export type CloudPaymentMethod = 'alipay' | 'wechat'

/** Known server order status filter values. */
export type CloudOrderStatusFilter = 'pending' | 'cancel_requested' | 'paid' | 'cancelled' | 'closed'

/** Public catalog artifact kinds requested during incremental sync. */
export type CloudCatalogKind = 'models' | 'pricing' | 'prompts' | 'templates'

/** Chat message payload forwarded to `POST /v1/chat/completions`. */
export interface CloudChatMessagePayload {
  readonly role: 'system' | 'developer' | 'user' | 'assistant' | 'tool'
  readonly content: string | readonly Readonly<Record<string, unknown>>[] | null
  readonly tool_call_id?: string
  readonly tool_calls?: readonly Readonly<Record<string, unknown>>[]
}

/** Chat completion stream request body accepted by the AI Gateway. */
export interface CloudChatRequestBody {
  readonly model: string
  readonly messages: readonly CloudChatMessagePayload[]
  readonly stream: true
  readonly max_tokens: number
  readonly temperature?: number
  readonly top_p?: number
  readonly tools?: readonly Readonly<Record<string, unknown>>[]
  readonly tool_choice?: string | Readonly<Record<string, unknown>>
  readonly stream_options?: { readonly include_usage: boolean }
}

/** Media upload slot request body accepted by `POST /v1/media/inputs`. */
export interface CloudMediaInputRequestBody {
  readonly client_task_id: string
  readonly kind: 'image' | 'video'
  readonly model: string
  readonly slot: string
  readonly mime: string
  readonly bytes: string
  readonly sha256: string
}

/** Media generation task request body accepted by `POST /v1/media/tasks`. */
export interface CloudMediaTaskRequestBody {
  readonly client_task_id: string
  readonly kind: 'image' | 'video'
  readonly model: string
  readonly params: Readonly<Record<string, unknown>>
  readonly inputs: readonly string[]
}

/** Named operations accepted by {@link CloudAccess.request}. The Host owns targets, headers and credentials. */
export type CloudOperation =
  | { readonly name: 'getCurrentAccount' }
  | { readonly name: 'getEntitlements' }
  | { readonly name: 'getBillingOverview' }
  | { readonly name: 'getMembership' }
  | { readonly name: 'listPlans'; readonly cursor?: string; readonly limit?: number }
  | { readonly name: 'listOrders'; readonly cursor?: string; readonly limit?: number; readonly status?: CloudOrderStatusFilter }
  | { readonly name: 'getOrder'; readonly orderId: string }
  | {
    readonly name: 'createOrder'
    readonly idempotencyKey: string
    readonly body: {
      readonly product_id: string
      readonly product_version: string
      readonly method_id: CloudPaymentMethod
    }
  }
  | { readonly name: 'cancelOrder'; readonly orderId: string; readonly idempotencyKey: string }
  | {
    readonly name: 'listTransactions'
    readonly cursor?: string
    readonly limit?: number
    readonly from?: string
    readonly to?: string
    readonly model?: string
    readonly type?: 'grant' | 'settle'
  }
  | {
    readonly name: 'estimatePricing'
    readonly body: {
      readonly model: string
      readonly task_kind: 'llm' | 'image' | 'video'
      readonly usage: readonly { readonly metric: string; readonly quantity: string }[]
      /** Generation parameters that affect the unit price, such as `{ resolution: '1080p' }`. */
      readonly spec?: Readonly<Record<string, string>>
    }
  }
  | {
    readonly name: 'getLatestCatalog'
    readonly kinds: readonly CloudCatalogKind[]
    readonly since: string
  }
  | {
    readonly name: 'streamChat'
    readonly idempotencyKey: string
    readonly attributionHeaders?: Readonly<Record<string, string>>
    readonly body: CloudChatRequestBody
  }
  | { readonly name: 'getChatCall'; readonly idempotencyKey: string }
  | { readonly name: 'prepareMediaInput'; readonly body: CloudMediaInputRequestBody }
  | {
    readonly name: 'submitMediaTask'
    readonly idempotencyKey: string
    readonly body: CloudMediaTaskRequestBody
  }
  | { readonly name: 'getMediaTaskByKey'; readonly clientTaskId: string }
  | { readonly name: 'getMediaTask'; readonly taskId: string }
  | { readonly name: 'cancelMediaTask'; readonly taskId: string }

/** Public read-only operations that do not require an authenticated account session. */
export type PublicCloudOperation = Extract<CloudOperation, { readonly name: 'listPlans' | 'getLatestCatalog' }>

/** Fixed base paths for zero-parameter account reads. */
export const cloudPaths = Object.freeze({
  getCurrentAccount: '/v1/me',
  getEntitlements: '/v1/entitlements',
  getBillingOverview: '/v1/billing/overview',
} as const)

/** Validated HTTP dispatch specification derived exclusively from a named {@link CloudOperation}. */
export interface ResolvedCloudOperation {
  readonly operation: CloudOperation
  readonly service: 'api' | 'gateway'
  readonly method: 'GET' | 'POST'
  readonly path: string
  readonly headers: Readonly<Record<string, string>>
  readonly body?: string
  readonly streaming: boolean
}

function protocolError(detail: string): AccountError {
  return new AccountError('HUA_ACCOUNT_PROTOCOL_ERROR', detail)
}

/** JSON bodies can reach this module from a parsed request, so their static types are not evidence. */
function requireRecord(value: unknown, detail: string): Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw protocolError(detail)
  return value as Readonly<Record<string, unknown>>
}

function requireArray(value: unknown, detail: string): readonly unknown[] {
  if (!Array.isArray(value)) throw protocolError(detail)
  return value
}

function requireOneOf<const T>(value: unknown, allowed: readonly T[], detail: string): T {
  const match = allowed.find(item => item === value)
  if (match === undefined) throw protocolError(detail)
  return match
}

function requireNonEmpty(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 256) {
    throw protocolError(`Invalid ${label}`)
  }
  return value.trim()
}

function requireUuid(value: unknown, label: string): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw protocolError(`Invalid ${label}`)
  }
  return value
}

function requireUuidV7(value: unknown, label: string): string {
  if (typeof value !== 'string' || !UUID_V7_PATTERN.test(value)) {
    throw protocolError(`Invalid ${label}`)
  }
  return value
}

function requireDecimal(value: unknown, pattern: RegExp, label: string): string {
  if (typeof value !== 'string' || !pattern.test(value) || value.length > 19) {
    throw protocolError(`Invalid ${label}`)
  }
  return value
}

function buildPaginationQuery(cursor: unknown, limit: unknown, extra: readonly [string, string][] = []): string {
  const params = new URLSearchParams()
  if (cursor !== undefined) params.set('cursor', requireNonEmpty(cursor, 'cursor'))
  if (limit !== undefined) {
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw protocolError('Invalid pagination limit')
    }
    params.set('limit', String(limit))
  }
  for (const [key, value] of extra) params.set(key, value)
  const encoded = params.toString()
  return encoded ? `?${encoded}` : ''
}

function sanitizeAttributionHeaders(raw: unknown): Record<string, string> {
  if (raw === undefined) return {}
  const clean: Record<string, string> = {}
  for (const [name, value] of Object.entries(requireRecord(raw, 'Invalid attribution headers'))) {
    if (!HEADER_NAME.test(name) || FORBIDDEN_ATTRIBUTION_HEADERS.has(name.toLowerCase())) {
      throw protocolError(`Forbidden cloud header: ${name}`)
    }
    if (typeof value !== 'string' || !HEADER_VALUE.test(value)) {
      throw protocolError(`Invalid cloud header value: ${name}`)
    }
    clean[name] = value
  }
  return clean
}

/**
 * Validate a {@link CloudOperation} and derive its fixed service, method, path, headers, and body.
 * Untrusted extra properties on the input object are discarded.
 * @param operation - Caller-supplied cloud operation descriptor.
 * @returns Immutable, sanitized HTTP target specification.
 */
export function resolveCloudOperation(operation: CloudOperation): ResolvedCloudOperation {
  requireRecord(operation, 'Unknown cloud operation')
  switch (operation.name) {
    case 'getCurrentAccount':
    case 'getEntitlements':
    case 'getBillingOverview': {
      const clean: CloudOperation = Object.freeze({ name: operation.name })
      return {
        operation: clean,
        service: 'api',
        method: 'GET',
        path: cloudPaths[operation.name],
        headers: Object.freeze({}),
        streaming: false,
      }
    }
    case 'getMembership': {
      const clean: CloudOperation = Object.freeze({ name: 'getMembership' })
      return { operation: clean, service: 'api', method: 'GET', path: '/v1/membership', headers: Object.freeze({}), streaming: false }
    }
    case 'listPlans': {
      const query = buildPaginationQuery(operation.cursor, operation.limit)
      const clean: PublicCloudOperation = Object.freeze({
        name: 'listPlans',
        ...(operation.cursor === undefined ? {} : { cursor: operation.cursor.trim() }),
        ...(operation.limit === undefined ? {} : { limit: operation.limit }),
      })
      return { operation: clean, service: 'api', method: 'GET', path: `/v1/membership/plans${query}`, headers: Object.freeze({}), streaming: false }
    }
    case 'listOrders': {
      const extra: [string, string][] = []
      if (operation.status !== undefined) {
        extra.push(['status', requireOneOf(
          operation.status,
          ['pending', 'cancel_requested', 'paid', 'cancelled', 'closed'],
          'Invalid order status filter',
        )])
      }
      const query = buildPaginationQuery(operation.cursor, operation.limit, extra)
      const clean: CloudOperation = Object.freeze({
        name: 'listOrders',
        ...(operation.cursor === undefined ? {} : { cursor: operation.cursor.trim() }),
        ...(operation.limit === undefined ? {} : { limit: operation.limit }),
        ...(operation.status === undefined ? {} : { status: operation.status }),
      })
      return { operation: clean, service: 'api', method: 'GET', path: `/v1/orders${query}`, headers: Object.freeze({}), streaming: false }
    }
    case 'getOrder': {
      const orderId = requireUuid(operation.orderId, 'orderId')
      const clean: CloudOperation = Object.freeze({ name: 'getOrder', orderId })
      return { operation: clean, service: 'api', method: 'GET', path: `/v1/orders/${orderId}`, headers: Object.freeze({}), streaming: false }
    }
    case 'createOrder': {
      const idempotencyKey = requireUuidV7(operation.idempotencyKey, 'idempotencyKey')
      const rawBody = requireRecord(operation.body, 'Invalid createOrder body')
      const product_id = requireNonEmpty(rawBody.product_id, 'product_id')
      const product_version = requireDecimal(rawBody.product_version, POSITIVE_DECIMAL, 'product_version')
      const method_id = requireOneOf(rawBody.method_id, ['alipay', 'wechat'], 'Invalid payment method')
      const body = Object.freeze({ product_id, product_version, method_id })
      const clean: CloudOperation = Object.freeze({ name: 'createOrder', idempotencyKey, body })
      return {
        operation: clean,
        service: 'api',
        method: 'POST',
        path: '/v1/orders',
        headers: Object.freeze({ 'Idempotency-Key': idempotencyKey }),
        body: JSON.stringify(body),
        streaming: false,
      }
    }
    case 'cancelOrder': {
      const orderId = requireUuid(operation.orderId, 'orderId')
      const idempotencyKey = requireUuidV7(operation.idempotencyKey, 'idempotencyKey')
      const clean: CloudOperation = Object.freeze({ name: 'cancelOrder', orderId, idempotencyKey })
      return {
        operation: clean,
        service: 'api',
        method: 'POST',
        path: `/v1/orders/${orderId}/cancel`,
        headers: Object.freeze({ 'Idempotency-Key': idempotencyKey }),
        streaming: false,
      }
    }
    case 'listTransactions': {
      const extra: [string, string][] = []
      if (operation.from !== undefined) {
        if (Number.isNaN(Date.parse(operation.from))) throw protocolError('Invalid from timestamp')
        extra.push(['from', operation.from])
      }
      if (operation.to !== undefined) {
        if (Number.isNaN(Date.parse(operation.to))) throw protocolError('Invalid to timestamp')
        extra.push(['to', operation.to])
      }
      if (operation.model !== undefined) extra.push(['model', requireNonEmpty(operation.model, 'model')])
      if (operation.type !== undefined) {
        extra.push(['type', requireOneOf(operation.type, ['grant', 'settle'], 'Invalid transaction type')])
      }
      const query = buildPaginationQuery(operation.cursor, operation.limit, extra)
      const clean: CloudOperation = Object.freeze({
        name: 'listTransactions',
        ...(operation.cursor === undefined ? {} : { cursor: operation.cursor.trim() }),
        ...(operation.limit === undefined ? {} : { limit: operation.limit }),
        ...(operation.from === undefined ? {} : { from: operation.from }),
        ...(operation.to === undefined ? {} : { to: operation.to }),
        ...(operation.model === undefined ? {} : { model: operation.model.trim() }),
        ...(operation.type === undefined ? {} : { type: operation.type }),
      })
      return { operation: clean, service: 'api', method: 'GET', path: `/v1/billing/transactions${query}`, headers: Object.freeze({}), streaming: false }
    }
    case 'estimatePricing': {
      const rawBody = requireRecord(operation.body, 'Invalid estimatePricing body')
      const rawUsage = requireArray(rawBody.usage, 'Invalid estimatePricing body')
      if (rawUsage.length === 0) throw protocolError('Invalid estimatePricing body')
      const model = requireNonEmpty(rawBody.model, 'model')
      const task_kind = requireOneOf(rawBody.task_kind, ['llm', 'image', 'video'], 'Invalid task_kind')
      const usage = Object.freeze(rawUsage.map(raw => {
        const item = requireRecord(raw, 'Invalid usage item')
        return Object.freeze({
          metric: requireNonEmpty(item.metric, 'metric'),
          quantity: requireDecimal(item.quantity, UNSIGNED_DECIMAL, 'quantity'),
        })
      }))
      const spec = rawBody.spec === undefined ? undefined : Object.freeze(Object.fromEntries(
        Object.entries(requireRecord(rawBody.spec, 'Invalid price specification'))
          .map(([param, value]) => [param, requireNonEmpty(value, 'price specification')])))
      const body = Object.freeze({ model, task_kind, usage, ...(spec && { spec }) })
      const clean: CloudOperation = Object.freeze({ name: 'estimatePricing', body })
      return {
        operation: clean,
        service: 'api',
        method: 'POST',
        path: '/v1/pricing/estimate',
        headers: Object.freeze({}),
        body: JSON.stringify(body),
        streaming: false,
      }
    }
    case 'getLatestCatalog': {
      const rawKinds = requireArray(operation.kinds, 'Invalid catalog kinds')
      if (rawKinds.length === 0) throw protocolError('Invalid catalog kinds')
      const kinds = Object.freeze(rawKinds.map(kind =>
        requireOneOf(kind, ['models', 'pricing', 'prompts', 'templates'], 'Invalid catalog kind')))
      const since = requireDecimal(operation.since, UNSIGNED_DECIMAL, 'since')
      const clean: PublicCloudOperation = Object.freeze({ name: 'getLatestCatalog', kinds, since })
      const params = new URLSearchParams({ kinds: kinds.join(','), since })
      return {
        operation: clean,
        service: 'api',
        method: 'GET',
        path: `/v1/catalog/latest?${params.toString()}`,
        headers: Object.freeze({}),
        streaming: false,
      }
    }
    case 'streamChat': {
      const idempotencyKey = requireUuidV7(operation.idempotencyKey, 'idempotencyKey')
      const attribution = sanitizeAttributionHeaders(operation.attributionHeaders)
      const rawBody = operation.body
      const untrusted = requireRecord(rawBody, 'Invalid streamChat body')
      if (untrusted.stream !== true
        || requireArray(untrusted.messages, 'Invalid streamChat body').length === 0
        || !Number.isInteger(untrusted.max_tokens) || rawBody.max_tokens < 1) {
        throw protocolError('Invalid streamChat body')
      }
      const model = requireNonEmpty(rawBody.model, 'model')
      const body: CloudChatRequestBody = Object.freeze({
        model,
        messages: rawBody.messages,
        stream: true,
        max_tokens: rawBody.max_tokens,
        ...(rawBody.temperature === undefined ? {} : { temperature: rawBody.temperature }),
        ...(rawBody.top_p === undefined ? {} : { top_p: rawBody.top_p }),
        ...(rawBody.tools === undefined ? {} : { tools: rawBody.tools }),
        ...(rawBody.tool_choice === undefined ? {} : { tool_choice: rawBody.tool_choice }),
        ...(rawBody.stream_options === undefined ? {} : { stream_options: { include_usage: rawBody.stream_options.include_usage } }),
      })
      const clean: CloudOperation = Object.freeze({
        name: 'streamChat',
        idempotencyKey,
        ...(Object.keys(attribution).length === 0 ? {} : { attributionHeaders: Object.freeze({ ...attribution }) }),
        body,
      })
      return {
        operation: clean,
        service: 'gateway',
        method: 'POST',
        path: '/v1/chat/completions',
        headers: Object.freeze({ ...attribution, 'Idempotency-Key': idempotencyKey }),
        body: JSON.stringify(body),
        streaming: true,
      }
    }
    case 'getChatCall': {
      const idempotencyKey = requireUuidV7(operation.idempotencyKey, 'idempotencyKey')
      const clean: CloudOperation = Object.freeze({ name: 'getChatCall', idempotencyKey })
      return {
        operation: clean,
        service: 'gateway',
        method: 'GET',
        path: `/v1/chat/calls/${idempotencyKey}`,
        headers: Object.freeze({}),
        streaming: false,
      }
    }
    case 'prepareMediaInput': {
      const rawBody = requireRecord(operation.body, 'Invalid prepareMediaInput body')
      const client_task_id = requireUuidV7(rawBody.client_task_id, 'client_task_id')
      const kind = requireOneOf(rawBody.kind, ['image', 'video'], 'Invalid media kind')
      const model = requireNonEmpty(rawBody.model, 'model')
      const slot = requireNonEmpty(rawBody.slot, 'slot')
      const mime = requireNonEmpty(rawBody.mime, 'mime')
      const bytes = requireDecimal(rawBody.bytes, POSITIVE_DECIMAL, 'bytes')
      if (typeof rawBody.sha256 !== 'string' || !SHA256_HEX.test(rawBody.sha256)) throw protocolError('Invalid sha256')
      const body: CloudMediaInputRequestBody = Object.freeze({
        client_task_id, kind, model, slot, mime, bytes, sha256: rawBody.sha256,
      })
      const clean: CloudOperation = Object.freeze({ name: 'prepareMediaInput', body })
      return {
        operation: clean,
        service: 'gateway',
        method: 'POST',
        path: '/v1/media/inputs',
        headers: Object.freeze({}),
        body: JSON.stringify(body),
        streaming: false,
      }
    }
    case 'submitMediaTask': {
      const idempotencyKey = requireUuidV7(operation.idempotencyKey, 'idempotencyKey')
      const rawBody = requireRecord(operation.body, 'Invalid submitMediaTask body')
      const client_task_id = requireUuidV7(rawBody.client_task_id, 'client_task_id')
      if (client_task_id !== idempotencyKey) throw protocolError('submitMediaTask client_task_id must equal idempotencyKey')
      const kind = requireOneOf(rawBody.kind, ['image', 'video'], 'Invalid media kind')
      const model = requireNonEmpty(rawBody.model, 'model')
      const params = requireRecord(rawBody.params, 'Invalid media params')
      const inputs = Object.freeze(requireArray(rawBody.inputs, 'Invalid media inputs').map(id => requireUuidV7(id, 'inputId')))
      const body: CloudMediaTaskRequestBody = Object.freeze({
        client_task_id,
        kind,
        model,
        params: Object.freeze({ ...params }),
        inputs,
      })
      const clean: CloudOperation = Object.freeze({ name: 'submitMediaTask', idempotencyKey, body })
      return {
        operation: clean,
        service: 'gateway',
        method: 'POST',
        path: '/v1/media/tasks',
        headers: Object.freeze({ 'Idempotency-Key': idempotencyKey }),
        body: JSON.stringify(body),
        streaming: false,
      }
    }
    case 'getMediaTaskByKey': {
      const clientTaskId = requireUuidV7(operation.clientTaskId, 'clientTaskId')
      const clean: CloudOperation = Object.freeze({ name: 'getMediaTaskByKey', clientTaskId })
      return {
        operation: clean,
        service: 'gateway',
        method: 'GET',
        path: `/v1/media/tasks/by-key/${clientTaskId}`,
        headers: Object.freeze({}),
        streaming: false,
      }
    }
    case 'getMediaTask': {
      const taskId = requireUuidV7(operation.taskId, 'taskId')
      const clean: CloudOperation = Object.freeze({ name: 'getMediaTask', taskId })
      return {
        operation: clean,
        service: 'gateway',
        method: 'GET',
        path: `/v1/media/tasks/${taskId}`,
        headers: Object.freeze({}),
        streaming: false,
      }
    }
    case 'cancelMediaTask': {
      const taskId = requireUuidV7(operation.taskId, 'taskId')
      const clean: CloudOperation = Object.freeze({ name: 'cancelMediaTask', taskId })
      return {
        operation: clean,
        service: 'gateway',
        method: 'POST',
        path: `/v1/media/tasks/${taskId}/cancel`,
        headers: Object.freeze({}),
        streaming: false,
      }
    }
    default:
      throw protocolError('Unknown cloud operation')
  }
}

/**
 * Validate a {@link PublicCloudOperation} allowed without an account session.
 * @param operation - Public plans or catalog operation.
 * @returns Sanitized HTTP target specification.
 */
export function resolvePublicCloudOperation(operation: PublicCloudOperation): ResolvedCloudOperation {
  const detail = 'Operation requires an authenticated account binding'
  requireOneOf(requireRecord(operation, detail).name, ['listPlans', 'getLatestCatalog'], detail)
  return resolveCloudOperation(operation)
}

function rejectRedirect(response: Response): Response {
  if (response.redirected || [301, 302, 303, 307, 308].includes(response.status)) {
    throw protocolError('Unexpected cloud redirect')
  }
  return response
}

/** Host-only methods on ctx.huaAccount. Never expose these through Remote. */
export interface CloudAccess {
  /** The last confirmed identity, including during a network outage. */
  current(): AccountBinding | null
  /** Use the exact binding returned by current(). Only an online session can send. */
  request(binding: AccountBinding, operation: CloudOperation, signal: AbortSignal): Promise<Response>
  /** Execute a public read-only operation (`listPlans`, `getLatestCatalog`) without requiring sign-in. */
  requestPublic?(operation: PublicCloudOperation, signal: AbortSignal): Promise<Response>
}

type Responder = (operation: CloudOperation, signal: AbortSignal) => Promise<Response>

/** A new binding invalidates requests even when the same user logs in again. */
export class CloudSession implements CloudAccess {
  private binding: AccountBinding | null = null
  private generation = 0
  private online: AbortController | null = null
  private reachable = true

  constructor(private readonly respond: Responder) {}

  current(): AccountBinding | null { return this.binding }

  bind(identity: { userId: string; accountId: string; environment: string }): AccountBinding {
    this.clear()
    this.reachable = true
    this.online = new AbortController()
    this.binding = Object.freeze({
      userId: brandString<AccountBinding['userId']>(identity.userId),
      accountId: brandString<AccountBinding['accountId']>(identity.accountId),
      environment: identity.environment,
      generation: ++this.generation,
    })
    return this.binding
  }

  goOffline(reason?: AccountError): void {
    this.reachable = false
    const previous = this.online
    this.online = null
    previous?.abort(reason)
  }

  clear(reason?: AccountError): void {
    this.binding = null
    this.goOffline(reason)
    this.reachable = true
  }

  async request(binding: AccountBinding, operation: CloudOperation, signal: AbortSignal): Promise<Response> {
    signal.throwIfAborted()
    if (!this.binding || binding !== this.binding) throw new AccountError('HUA_ACCOUNT_NOT_SIGNED_IN', 'The account binding is no longer current')
    if (!this.online) throw new AccountError('HUA_ACCOUNT_UNAVAILABLE', 'The account is offline')
    const resolved = resolveCloudOperation(operation)
    const active = AbortSignal.any([this.online.signal, signal])
    const response = await this.respond(resolved.operation, active)
    active.throwIfAborted()
    return rejectRedirect(response)
  }

  async requestPublic(operation: PublicCloudOperation, signal: AbortSignal): Promise<Response> {
    signal.throwIfAborted()
    if (!this.reachable) throw new AccountError('HUA_ACCOUNT_UNAVAILABLE', 'The cloud service is offline')
    const resolved = resolvePublicCloudOperation(operation)
    const response = await this.respond(resolved.operation, signal)
    signal.throwIfAborted()
    return rejectRedirect(response)
  }
}

/**
 * Create a signed-out fake. Use bind, goOffline and clear to control its identity.
 * @param respond In-memory responses for named operations.
 * @returns A controllable Host session without credentials or network access.
 */
export function createFakeCloudAccess(respond: Responder): CloudSession {
  return new CloudSession(respond)
}
