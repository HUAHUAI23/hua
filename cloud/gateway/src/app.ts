import { createHash } from 'node:crypto'
import { Hono, type Context } from 'hono'
import { getConnInfo } from 'hono/bun'
import { z } from 'zod'
import type { Authorization, GatewayCloudApi } from './contracts/cloud-api.ts'
import { gatewaySchemas, uuid, type ChatCall, type MediaTask } from './contracts/http.ts'
import { GatewayClientDisconnectedError, GatewayHttpError } from './admission/errors.ts'
import {
  assertFreshIdempotencyKey,
  authenticateRequest,
  authorizeCapability,
  requireOwnedRecord,
  type AuthenticatedClient,
} from './admission/identity.ts'
import type { AdmissionLease, RedisAdmission } from './admission/redis.ts'
import { createInternalGatewayApp, type InternalGatewayDependencies } from './internal.ts'

export type ChatRequest = z.infer<typeof gatewaySchemas.ChatRequest>
export type MediaInputRequest = z.infer<typeof gatewaySchemas.MediaInputRequest>
export type MediaInput = z.infer<typeof gatewaySchemas.MediaInput>
export type MediaTaskRequest = z.infer<typeof gatewaySchemas.MediaTaskRequest>

/** Stored chat call metadata scoped to an account and request parameter hash. */
export type OwnedChatCall = {
  readonly accountId: string
  readonly paramsHash: string
  readonly snapshot: ChatCall
}

/** Stored media task metadata scoped to an account and request parameter hash. */
export type OwnedMediaTask = {
  readonly accountId: string
  readonly paramsHash: string
  readonly snapshot: MediaTask
}

/** Context passed to the admitted LLM stream executor. */
export type AdmittedChatInput = {
  readonly client: AuthenticatedClient
  readonly authorization: Authorization
  readonly lease: AdmissionLease
  readonly idempotencyKey: string
  readonly paramsHash: string
  readonly request: ChatRequest
  readonly signal: AbortSignal
}

/** Context passed to the admitted media upload-slot signer. */
export type AdmittedMediaInput = {
  readonly client: AuthenticatedClient
  readonly authorization: Authorization
  readonly paramsHash: string
  readonly request: MediaInputRequest
  readonly signal: AbortSignal
}

/** Context passed to the admitted media task submitter. */
export type AdmittedMediaTaskInput = {
  readonly client: AuthenticatedClient
  readonly authorization: Authorization
  readonly lease: AdmissionLease
  readonly paramsHash: string
  readonly request: MediaTaskRequest
  readonly signal: AbortSignal
}

/** Storage and execution callbacks invoked after authentication and admission succeed. */
export interface GatewayHandlers {
  findChatCall(accountId: string, clientCallId: string): Promise<OwnedChatCall | null>
  findMediaTaskByKey(accountId: string, clientTaskId: string): Promise<OwnedMediaTask | null>
  findMediaTaskById(id: string, accountId?: string): Promise<OwnedMediaTask | null>
  streamChat(input: AdmittedChatInput): Promise<Response>
  prepareMediaInput(input: AdmittedMediaInput): Promise<MediaInput>
  submitMediaTask(input: AdmittedMediaTaskInput): Promise<MediaTask>
  cancelMediaTask(record: OwnedMediaTask, client: AuthenticatedClient): Promise<{
    readonly status: 200 | 202
    readonly snapshot: MediaTask
  }>
}

/** Dependencies required to construct the stateless gateway HTTP application. */
export interface GatewayAppDependencies {
  readonly api: Pick<GatewayCloudApi<never>, 'authenticate' | 'authorize'>
  readonly admission: RedisAdmission
  readonly handlers: GatewayHandlers
  readonly retryWindowMs: number
  readonly internal?: InternalGatewayDependencies
  readonly now?: () => number
  readonly clientIp?: (context: Context) => string | undefined
}

/**
 * Compute a deterministic SHA-256 digest over canonicalized request parameters.
 * @param request - Validated request payload excluding credentials, device headers, and signed URLs.
 * @returns Lowercase hex SHA-256 digest.
 */
export function digestGatewayRequest(request: object): string {
  const normalized = JSON.stringify(request, (_, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  })
  return createHash('sha256').update(normalized).digest('hex')
}

function parseUuidParam(raw: string | undefined): string {
  const parsed = uuid.safeParse(raw)
  if (!parsed.success) {
    throw new GatewayHttpError('HUA_GW_INVALID_REQUEST', 'Invalid identifier format')
  }
  return parsed.data
}

async function parseJsonBody<T>(context: Context, schema: z.ZodType<T>): Promise<T> {
  let body: unknown
  try {
    body = await context.req.json()
  } catch {
    throw new GatewayHttpError('HUA_GW_INVALID_REQUEST', 'Malformed JSON request body')
  }
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    throw new GatewayHttpError('HUA_GW_INVALID_REQUEST', 'Invalid request fields')
  }
  return parsed.data
}

function resolveIp(context: Context, custom?: (context: Context) => string | undefined): string | undefined {
  if (custom) return custom(context)
  try {
    return getConnInfo(context).remote.address
  } catch {
    return undefined
  }
}

/**
 * Build the Hono HTTP router enforcing online desktop authentication, cross-account 404 isolation,
 * replay-before-admission lookup, Redis rate limits, and priority concurrency leases.
 * @param dependencies - Online CLD-API verifier, Redis admission controller, and record handlers.
 * @returns Configured Hono application serving `/v1/*`.
 */
export function createGatewayApp(dependencies: GatewayAppDependencies): Hono {
  if (!Number.isSafeInteger(dependencies.retryWindowMs) || dependencies.retryWindowMs <= 0) {
    throw new RangeError('retryWindowMs must be a positive safe integer')
  }
  const app = new Hono()
  const now = dependencies.now ?? (() => Date.now())
  const authenticate = (token: string, deviceId: string) => dependencies.api.authenticate(token, deviceId)
  const authorize = (accountId: string, kind: 'llm' | 'image' | 'video', model: string) =>
    dependencies.api.authorize(accountId, kind, model)

  app.use('*', async (context, next) => {
    context.header('X-Content-Type-Options', 'nosniff')
    context.header('Cache-Control', 'no-store')
    await next()
  })

  app.onError((error) => {
    if (error instanceof GatewayHttpError) {
      return error.toResponse()
    }
    if (error instanceof GatewayClientDisconnectedError) {
      return new Response(null, { status: 499 })
    }
    return new GatewayHttpError(
      'HUA_GW_OUTCOME_UNKNOWN',
      'The request outcome could not be verified',
      { retryable: true },
    ).toResponse()
  })

  app.post('/v1/chat/completions', async (context) => {
    const client = await authenticateRequest(context.req.raw.headers, authenticate)
    const idempotencyKey = parseUuidParam(context.req.header('Idempotency-Key'))
    const request = await parseJsonBody(context, gatewaySchemas.ChatRequest)
    const paramsHash = digestGatewayRequest(request)

    // Accepted keys replay or report conflict before checking current membership or Redis admission.
    const existing = await dependencies.handlers.findChatCall(client.accountId, idempotencyKey)
    if (existing) {
      const owned = requireOwnedRecord(existing, client.accountId)
      if (owned.paramsHash !== paramsHash) {
        throw new GatewayHttpError('HUA_GW_KEY_CONFLICT', 'Idempotency-Key was already used with different parameters')
      }
      throw new GatewayHttpError('HUA_GW_STREAM_NOT_REPLAYABLE', 'Chat stream cannot be replayed', {
        details: { id: owned.snapshot.id, status: owned.snapshot.status },
      })
    }

    assertFreshIdempotencyKey(idempotencyKey, now(), dependencies.retryWindowMs)
    const ip = resolveIp(context, dependencies.clientIp)
    await dependencies.admission.checkRateLimit({ accountId: client.accountId, deviceId: client.deviceId, ip })
    const authorization = await authorizeCapability(
      authorize,
      client.accountId,
      'llm',
      request.model,
    )
    const signal = context.req.raw.signal
    const lease = await dependencies.admission.acquireSlot({
      accountId: client.accountId,
      concurrency: authorization.concurrency,
      priority: authorization.priority,
      signal,
    })

    return dependencies.admission.runWithLease(lease, async () => {
      const response = await dependencies.handlers.streamChat({
        client,
        authorization,
        lease,
        idempotencyKey,
        paramsHash,
        request,
        signal,
      })
      const isSse = response.status === 200
        && response.body !== null
        && (response.headers.get('Content-Type') ?? '').includes('text/event-stream')
      if (!isSse) return response
      return new Response(lease.bindStream(response.body!, signal), {
        status: response.status,
        headers: response.headers,
      })
    }, signal)
  })

  app.get('/v1/chat/calls/:key', async (context) => {
    const client = await authenticateRequest(context.req.raw.headers, authenticate, {
      mapUnavailable: false,
    })
    const key = parseUuidParam(context.req.param('key'))
    const record = requireOwnedRecord(
      await dependencies.handlers.findChatCall(client.accountId, key),
      client.accountId,
    )
    return context.json(record.snapshot)
  })

  app.post('/v1/media/inputs', async (context) => {
    const client = await authenticateRequest(context.req.raw.headers, authenticate)
    const request = await parseJsonBody(context, gatewaySchemas.MediaInputRequest)
    const existingTask = await dependencies.handlers.findMediaTaskByKey(client.accountId, request.client_task_id)
    if (existingTask && existingTask.accountId === client.accountId) {
      throw new GatewayHttpError('HUA_GW_KEY_CONFLICT', 'Media task already submitted for this client_task_id')
    }
    const ip = resolveIp(context, dependencies.clientIp)
    await dependencies.admission.checkRateLimit({ accountId: client.accountId, deviceId: client.deviceId, ip })
    const authorization = await authorizeCapability(
      authorize,
      client.accountId,
      request.kind,
      request.model,
    )
    const result = await dependencies.handlers.prepareMediaInput({
      client,
      authorization,
      paramsHash: digestGatewayRequest(request),
      request,
      signal: context.req.raw.signal,
    })
    return context.json(result)
  })

  app.post('/v1/media/tasks', async (context) => {
    const client = await authenticateRequest(context.req.raw.headers, authenticate)
    const idempotencyKey = parseUuidParam(context.req.header('Idempotency-Key'))
    const request = await parseJsonBody(context, gatewaySchemas.MediaTaskRequest)
    if (request.client_task_id !== idempotencyKey) {
      throw new GatewayHttpError('HUA_GW_INVALID_REQUEST', 'Idempotency-Key must equal client_task_id')
    }
    const paramsHash = digestGatewayRequest(request)

    const existing = await dependencies.handlers.findMediaTaskByKey(client.accountId, request.client_task_id)
    if (existing) {
      const owned = requireOwnedRecord(existing, client.accountId)
      if (owned.paramsHash !== paramsHash) {
        throw new GatewayHttpError('HUA_GW_KEY_CONFLICT', 'client_task_id was already used with different parameters')
      }
      return context.json(owned.snapshot, 202)
    }

    assertFreshIdempotencyKey(request.client_task_id, now(), dependencies.retryWindowMs)
    const ip = resolveIp(context, dependencies.clientIp)
    await dependencies.admission.checkRateLimit({ accountId: client.accountId, deviceId: client.deviceId, ip })
    const authorization = await authorizeCapability(
      authorize,
      client.accountId,
      request.kind,
      request.model,
    )
    const signal = context.req.raw.signal
    const lease = await dependencies.admission.acquireSlot({
      accountId: client.accountId,
      concurrency: authorization.concurrency,
      priority: authorization.priority,
      signal,
    })

    return dependencies.admission.runWithLease(lease, async () => {
      const snapshot = await dependencies.handlers.submitMediaTask({
        client,
        authorization,
        lease,
        paramsHash,
        request,
        signal,
      })
      return context.json(snapshot, 202)
    }, signal)
  })

  app.get('/v1/media/tasks/by-key/:client_task_id', async (context) => {
    const client = await authenticateRequest(context.req.raw.headers, authenticate, {
      mapUnavailable: false,
    })
    const clientTaskId = parseUuidParam(context.req.param('client_task_id'))
    const record = requireOwnedRecord(
      await dependencies.handlers.findMediaTaskByKey(client.accountId, clientTaskId),
      client.accountId,
    )
    return context.json(record.snapshot)
  })

  app.get('/v1/media/tasks/:id', async (context) => {
    const client = await authenticateRequest(context.req.raw.headers, authenticate, {
      mapUnavailable: false,
    })
    const id = parseUuidParam(context.req.param('id'))
    const record = requireOwnedRecord(
      await dependencies.handlers.findMediaTaskById(id, client.accountId),
      client.accountId,
    )
    return context.json(record.snapshot)
  })

  app.post('/v1/media/tasks/:id/cancel', async (context) => {
    const client = await authenticateRequest(context.req.raw.headers, authenticate, {
      mapUnavailable: false,
    })
    const id = parseUuidParam(context.req.param('id'))
    const record = requireOwnedRecord(
      await dependencies.handlers.findMediaTaskById(id, client.accountId),
      client.accountId,
    )
    const cancelled = await dependencies.handlers.cancelMediaTask(record, client)
    return context.json(cancelled.snapshot, cancelled.status)
  })

  if (dependencies.internal) {
    app.route('/', createInternalGatewayApp(dependencies.internal))
  }

  app.all('*', () => new GatewayHttpError('HUA_GW_NOT_FOUND', 'Route not found').toResponse())

  return app
}
