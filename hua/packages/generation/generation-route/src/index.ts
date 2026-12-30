/** Host-only resolution of a pinned BYOK or Hua Cloud generation connection and its restricted transport. */

import type { Context } from '@deepseek-ai/cordis'
import { credentialRef, type CredentialProvider } from '@deepseek-ai/dsh-credentials'
import {
  AccountError,
  type AccountBinding,
  type CloudAccess,
  type CloudMediaInputRequestBody,
  type CloudMediaTaskRequestBody,
  type CloudOperation,
} from '@hua/account'
import { isDeepStrictEqual } from 'node:util'
import { byokTransport, HUA_CLOUD_CONNECTION_FORMAT, savedKey, type ConnectionRecord, type ConnectionsService } from '@hua/connections'
import { GenerationError, type ConnectionRoute } from '@hua/generation'
import type { GenTaskId } from '@hua/ids'
import { createHttpTransport, type HttpTransport } from '@hua/provider-callers'

/** Cloud account and environment pinned on a task at creation time. */
export interface PinnedCloudTaskBinding {
  readonly accountId: string
  readonly environment: string
}

/** Optional cloud gateway configuration supplied to {@link createGenerationRouteResolver}. */
export interface CloudGenerationRouteOptions {
  readonly account: CloudAccess
  readonly trustedGatewayOrigin: string
  /** Permit loopback media endpoints in development only. */
  readonly allowLoopback?: boolean
  /** HTTPS object-storage origins permitted for presigned input uploads and output downloads without auth headers. */
  readonly trustedUploadOrigins?: readonly string[]
  /** Optional transport used exclusively for presigned PUT uploads when `trustedUploadOrigins` matches. */
  readonly uploadTransport?: HttpTransport
}

/** Host 在 BYOK 请求签名并复核连接后、调用 HTTP 客户端前同步检查首次提交。 */
export interface ResolvedRoute extends ConnectionRoute {
  /** 未提供时由提交方在进入调用器时保守地认定请求已发出。 */
  readonly onBeforeSend?: (check: () => void) => void
}

/** Resolves one operation without selecting another connection or reading ambient secrets. */
export interface GenerationRouteResolver {
  /**
   * @param connection - Fixed snapshot selected at task creation, reused for poll and cancel.
   * @param taskId - Local task that owns the operation.
   * @param submissionToken - Stable token for this submission attempt.
   * @param signal - Cancels credential lookup and all requests through the route.
   * @param cloudBinding - Account and environment persisted on the task when `connection.source === 'cloud'`.
   * @returns An operation-scoped route for GEN. Never persist, log or reuse it.
   * @throws GenerationError with HUA_GEN_CONNECTION_MISSING for stale bindings or unavailable keychain credentials.
   * @throws The abort reason when the operation or provider is cancelled.
   */
  resolve(
    connection: ConnectionRecord,
    taskId: GenTaskId,
    submissionToken: string,
    signal: AbortSignal,
    cloudBinding?: PinnedCloudTaskBinding,
  ): Promise<ResolvedRoute>
}

declare module '@deepseek-ai/cordis' {
  interface Context { generationRouteResolver: GenerationRouteResolver }
}

/** Host plugin owning the lifetime of resolved routes. */
export const name = 'hua-generation-route'

/** Require both services so a missing store cannot trigger ambient credential resolution. */
export const inject = ['connections', 'credentials']

/** Host deployment allowlist for credential-free presigned object-storage requests. */
export type Config = Pick<CloudGenerationRouteOptions, 'trustedUploadOrigins' | 'allowLoopback'>

function uploadOrigin(value: string, allowLoopback = false): string {
  const url = new URL(value)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (value !== url.origin || url.hostname.includes('*') || !isAllowedGatewayUrl(url) || (local && !allowLoopback)) {
    throw unavailable()
  }
  return url.origin
}

/**
 * Mount the resolver. Only explicit real mode permits outbound requests.
 * @param ctx - Host providing the connection registry and credential service.
 * @param config - Trusted object-storage origins. Only development may explicitly enable loopback origins.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const { allowLoopback = false } = config
  const trustedUploadOrigins = (config.trustedUploadOrigins ?? []).map(value => uploadOrigin(value, allowLoopback))
  const real = process.env.HUA_MODEL_MODE === 'real'
  const transport = createHttpTransport(real ? fetch : () => {
    return Promise.reject(new GenerationError('Mock mode requires an offline generation fixture', 'HUA_GEN_UNSUPPORTED'))
  })
  ctx.effect(() => {
    const lifetime = new AbortController()
    const resolver = createGenerationRouteResolver(ctx.connections, ctx.credentials, transport, lifetime.signal, () => {
      const account = real ? ctx.get('huaAccount') : undefined
      if (account?.state().phase !== 'signed-in') return undefined
      return { account, trustedGatewayOrigin: account.gatewayBaseUrl, trustedUploadOrigins, allowLoopback, uploadTransport: transport }
    })
    ctx.provide('generationRouteResolver', resolver)
    return () => { lifetime.abort() }
  }, 'hua-generation-route.lifecycle')
}

function unavailable(): GenerationError {
  return new GenerationError('The bound generation connection or its credential is unavailable', 'HUA_GEN_CONNECTION_MISSING')
}

function checkBinding(connections: Pick<ConnectionsService, 'list'>, snapshot: ConnectionRecord): void {
  const current = connections.list(snapshot.kind).find(entry => entry.id === snapshot.id)
  if (!current?.enabled || current.vendor !== snapshot.vendor || current.source !== snapshot.source || current.format !== snapshot.format
    || current.upstream !== snapshot.upstream || (current.baseUrl !== snapshot.baseUrl
      && (snapshot.source !== 'byok' || snapshot.kind !== 'video' || new URL(current.baseUrl).origin !== new URL(snapshot.baseUrl).origin))
    || current.secretRef !== snapshot.secretRef || !isDeepStrictEqual(current.settings, snapshot.settings)) throw unavailable()
}

function isAllowedGatewayUrl(url: URL): boolean {
  const loopback = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  return (url.protocol === 'https:' || loopback) && !url.username && !url.password && !url.search && !url.hash
}

async function readKey(credentials: Pick<CredentialProvider, 'resolve'>, ref: string, signal: AbortSignal): Promise<string> {
  // CredentialProvider has no cancellation parameter. Stop waiting even if the store stays locked.
  const cancelled = Promise.withResolvers<never>()
  const abort = (): void => { cancelled.reject(signal.reason) }
  signal.addEventListener('abort', abort, { once: true })
  try {
    const credential = await Promise.race([credentials.resolve(credentialRef(ref)), cancelled.promise])
    signal.throwIfAborted()
    const key = savedKey(credential)
    if (key === undefined) throw unavailable()
    return key
  } catch {
    signal.throwIfAborted()
    // Neither keychain exceptions nor invalid reference names are safe diagnostics.
    throw unavailable()
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

async function parseGatewayMediaOperation(request: Request, method: string, pathname: string, token: string): Promise<CloudOperation> {
  if (method === 'POST' && pathname === '/v1/media/inputs') {
    const body = await request.json().catch(() => { throw unavailable() }) as CloudMediaInputRequestBody | null
    if (body?.client_task_id !== token) throw unavailable()
    return { name: 'prepareMediaInput', body }
  }
  if (method === 'POST' && pathname === '/v1/media/tasks') {
    const idempotencyKey = request.headers.get('Idempotency-Key')
    if (idempotencyKey !== token) throw unavailable()
    const body = await request.json().catch(() => { throw unavailable() }) as CloudMediaTaskRequestBody | null
    if (body?.client_task_id !== token) throw unavailable()
    return { name: 'submitMediaTask', idempotencyKey, body }
  }
  const byKey = method === 'GET' ? /^\/v1\/media\/tasks\/by-key\/([^/]+)$/.exec(pathname) : null
  if (byKey?.[1]) {
    if (byKey[1] !== encodeURIComponent(token)) throw unavailable()
    return { name: 'getMediaTaskByKey', clientTaskId: token }
  }
  const cancelMatch = method === 'POST' ? /^\/v1\/media\/tasks\/([^/]+)\/cancel$/.exec(pathname) : null
  if (cancelMatch?.[1]) {
    return { name: 'cancelMediaTask', taskId: decodeURIComponent(cancelMatch[1]) }
  }
  const pollMatch = method === 'GET' ? /^\/v1\/media\/tasks\/([^/]+)$/.exec(pathname) : null
  if (pollMatch?.[1]) {
    return { name: 'getMediaTask', taskId: decodeURIComponent(pollMatch[1]) }
  }
  throw unavailable()
}

function resolveActiveCloudBinding(account: CloudAccess, pinned: PinnedCloudTaskBinding): AccountBinding {
  const active = account.current()
  if (!active || String(active.accountId) !== pinned.accountId || active.environment !== pinned.environment) {
    throw unavailable()
  }
  return active
}

function resolveCloudRoute(
  connections: Pick<ConnectionsService, 'list'>,
  snapshot: ConnectionRecord,
  taskId: GenTaskId,
  submissionToken: string,
  operation: AbortSignal,
  cloud: CloudGenerationRouteOptions | undefined,
  pinned: PinnedCloudTaskBinding | undefined,
): ConnectionRoute {
  if (!cloud || !pinned || (snapshot.kind !== 'image' && snapshot.kind !== 'video')
    || !snapshot.enabled || snapshot.secretRef !== undefined || snapshot.format !== HUA_CLOUD_CONNECTION_FORMAT) {
    throw unavailable()
  }
  checkBinding(connections, snapshot)
  let base: URL
  let trusted: URL
  try {
    base = new URL(snapshot.baseUrl)
    trusted = new URL(cloud.trustedGatewayOrigin)
  } catch {
    throw unavailable()
  }
  if (!isAllowedGatewayUrl(base) || !isAllowedGatewayUrl(trusted) || base.origin !== trusted.origin) {
    throw unavailable()
  }
  const allowedUploads = new Set((cloud.trustedUploadOrigins ?? []).map(value => uploadOrigin(value, cloud.allowLoopback)))
  allowedUploads.add(trusted.origin)
  const acceptsMedia = (url: URL) => (url.protocol === 'https:' || url.protocol === 'http:')
    && allowedUploads.has(url.origin) && !url.username && !url.password
  const activeBinding = resolveActiveCloudBinding(cloud.account, pinned)
  return {
    connectionId: snapshot.id,
    source: 'cloud',
    format: snapshot.format,
    baseUrl: snapshot.baseUrl,
    taskId,
    submissionToken,
    cloudAccountId: pinned.accountId,
    cloudEnvironment: pinned.environment,
    signal: operation,
    acceptsDownload(value) {
      const url = URL.parse(value)
      return url !== null && acceptsMedia(url)
    },
    transport: {
      async request(input, init) {
        operation.throwIfAborted()
        const request = new Request(input, { ...init, redirect: 'error' })
        const requestSignal = AbortSignal.any([operation, request.signal])
        requestSignal.throwIfAborted()
        checkBinding(connections, snapshot)
        const currentBinding = resolveActiveCloudBinding(cloud.account, pinned)
        if (currentBinding !== activeBinding) throw unavailable()
        const target = new URL(request.url)
        if (request.method !== 'PUT' && target.origin === trusted.origin && acceptsMedia(target)) {
          const cloudOp = await parseGatewayMediaOperation(request, request.method.toUpperCase(), target.pathname, submissionToken)
          requestSignal.throwIfAborted()
          if (resolveActiveCloudBinding(cloud.account, pinned) !== activeBinding) throw unavailable()
          try {
            return await cloud.account.request(currentBinding, cloudOp, requestSignal)
          } catch (error) {
            if (error instanceof AccountError && error.code === 'HUA_ACCOUNT_PROTOCOL_ERROR') {
              throw unavailable()
            }
            throw error
          }
        }
        if (request.method === 'PUT' && acceptsMedia(target) && cloud.uploadTransport) {
          request.headers.delete('Authorization')
          request.headers.delete('Cookie')
          const response = await cloud.uploadTransport.request(request, { signal: requestSignal, redirect: 'error' })
          if (response.redirected || [301, 302, 303, 307, 308].includes(response.status)) {
            throw unavailable()
          }
          return response
        }
        throw unavailable()
      },
    },
  }
}

type RouteConnections = Pick<ConnectionsService, 'list'> & Partial<Pick<ConnectionsService, 'selector'>>

/**
 * Create a source-isolated route resolver supporting BYOK keychain routes and optional pinned Hua Cloud routes.
 * @param connections - Live connection registry for checking the pinned snapshot.
 * @param credentials - Host credential service, accepting only keychain results for BYOK.
 * @param transport - HTTP implementation supplied by the Host or a test for BYOK requests.
 * @param lifetime - Aborted when the provider is unloaded.
 * @param cloud - Host configuration or a live lookup used only for `source === 'cloud'` tasks.
 * @returns The resolver for this Host instance.
 */
export function createGenerationRouteResolver(
  connections: RouteConnections,
  credentials: Pick<CredentialProvider, 'resolve'>,
  transport: HttpTransport,
  lifetime: AbortSignal,
  cloud?: CloudGenerationRouteOptions | (() => CloudGenerationRouteOptions | undefined),
): GenerationRouteResolver {
  return {
    async resolve(connection, taskId, submissionToken, signal, cloudBinding) {
      const operation = AbortSignal.any([signal, lifetime])
      operation.throwIfAborted()
      const snapshot = { ...connection }
      if (snapshot.source === 'cloud') {
        const options = typeof cloud === 'function' ? cloud() : cloud
        return resolveCloudRoute(connections, snapshot, taskId, submissionToken, operation, options, cloudBinding)
      }
      if (snapshot.kind === 'llm' || !snapshot.enabled || !snapshot.secretRef) throw unavailable()
      checkBinding(connections, snapshot)
      const base = new URL(snapshot.baseUrl)
      if (!isAllowedGatewayUrl(base)) throw unavailable()
      const key = await readKey(credentials, snapshot.secretRef, operation)
      operation.throwIfAborted()
      checkBinding(connections, snapshot)
      let beforeSend: (() => void) | undefined
      const authenticated = byokTransport(snapshot, key, operation, {
        request(input, init) {
          beforeSend?.()
          return transport.request(input, init)
        },
      }, () => { checkBinding(connections, snapshot) }, connections.selector?.vendors)
      return {
        connectionId: snapshot.id, source: snapshot.source, format: snapshot.format, baseUrl: snapshot.baseUrl,
        ...(snapshot.settings && { settings: { ...snapshot.settings } }),
        ...(snapshot.modelAliases === undefined ? {} : { modelAliases: snapshot.modelAliases }),
        taskId, submissionToken, signal: operation,
        onBeforeSend(check) { beforeSend = check },
        transport: authenticated,
        ...(snapshot.endpoints && { customEndpoint: authenticated.customEndpoint }),
      }
    },
  }
}

/**
 * Create an in-memory cloud-capable route resolver fake that never touches OS credentials or real sockets.
 * @param options - Live connection list, fake cloud access, trusted gateway origin, and optional upload handler.
 * @returns Controllable {@link GenerationRouteResolver} for contract and recovery tests.
 */
export function createFakeCloudGenerationRouteResolver(options: {
  readonly connections: RouteConnections
  readonly account: CloudAccess
  readonly trustedGatewayOrigin: string
  readonly trustedUploadOrigins?: readonly string[]
  readonly uploadTransport?: HttpTransport
  readonly byokCredentials?: Pick<CredentialProvider, 'resolve'>
  readonly byokTransport?: HttpTransport
  readonly lifetime?: AbortSignal
}): GenerationRouteResolver {
  const noCredentials: Pick<CredentialProvider, 'resolve'> = options.byokCredentials ?? {
    resolve: () => Promise.resolve(undefined),
  }
  const noByokTransport: HttpTransport = options.byokTransport ?? {
    request: () => Promise.reject(new GenerationError('Unexpected BYOK call in cloud fake', 'HUA_GEN_UNSUPPORTED')),
  }
  return createGenerationRouteResolver(
    options.connections,
    noCredentials,
    noByokTransport,
    options.lifetime ?? new AbortController().signal,
    {
      account: options.account,
      trustedGatewayOrigin: options.trustedGatewayOrigin,
      ...(options.trustedUploadOrigins === undefined ? {} : { trustedUploadOrigins: options.trustedUploadOrigins }),
      ...(options.uploadTransport === undefined ? {} : { uploadTransport: options.uploadTransport }),
    },
  )
}

/**
 * 备案请求复核连接快照，独立签名请求只允许 HTTPS。
 * @param connections 当前连接列表。
 * @param credentials Host 凭据服务。
 * @param snapshot 检查备案设置时的连接。
 * @param credential 认证方式。
 * @param transport Host 网络传输。
 * @param signal 适配器停用或请求超时。
 * @returns 仅限本次调用的传输层。
 */
export async function reviewTransport(
  connections: RouteConnections, credentials: Pick<CredentialProvider, 'resolve'>,
  snapshot: ConnectionRecord, credential: 'connection' | 'own', transport: HttpTransport, signal: AbortSignal,
): Promise<HttpTransport> {
  signal.throwIfAborted()
  const check = () => { checkBinding(connections, snapshot) }
  check()
  if (snapshot.source !== 'byok' || snapshot.kind !== 'video' || !isAllowedGatewayUrl(new URL(snapshot.baseUrl))) throw unavailable()
  if (credential === 'connection') {
    if (!snapshot.secretRef) throw unavailable()
    const key = await readKey(credentials, snapshot.secretRef, signal)
    check()
    return byokTransport(snapshot, key, signal, transport, check, connections.selector?.vendors)
  }
  return {
    async request(input, init) {
      signal.throwIfAborted()
      check()
      const request = new Request(input, { ...init, redirect: 'error' })
      if (new URL(request.url).protocol !== 'https:') throw unavailable()
      return transport.request(request, { signal: AbortSignal.any([signal, request.signal]) })
    },
  }
}
