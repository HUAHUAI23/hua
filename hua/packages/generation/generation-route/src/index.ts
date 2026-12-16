/** Host-only resolution of a pinned generation connection and its authenticated transport. */

import type { Context } from '@deepseek-ai/cordis'
import { credentialRef, type CredentialProvider } from '@deepseek-ai/dsh-credentials'
import type { ConnectionRecord, ConnectionsService } from '@hua/connections'
import { GenerationError, type ConnectionRoute } from '@hua/generation'
import type { GenTaskId } from '@hua/ids'
import { createHttpTransport, type HttpTransport } from '@hua/provider-callers'

/** Resolves one operation without selecting another connection or reading ambient secrets. */
export interface GenerationRouteResolver {
  /**
   * @param connection - Fixed snapshot selected at task creation, reused for poll and cancel.
   * @param taskId - Local task that owns the operation.
   * @param submissionToken - Stable token for this submission attempt.
   * @param signal - Cancels credential lookup and all requests through the route.
   * @returns An operation-scoped route for GEN. Never persist, log or reuse it.
   * @throws GenerationError with HUA_GEN_CONNECTION_MISSING for stale bindings or unavailable keychain credentials.
   * @throws The abort reason when the operation or provider is cancelled.
   */
  resolve(connection: ConnectionRecord, taskId: GenTaskId, submissionToken: string, signal: AbortSignal): Promise<ConnectionRoute>
}

declare module '@deepseek-ai/cordis' {
  interface Context { generationRouteResolver: GenerationRouteResolver }
}

/** Host plugin owning the lifetime of resolved routes. */
export const name = 'hua-generation-route'

/** Require both services so a missing store cannot trigger ambient credential resolution. */
export const inject = ['connections', 'credentials']

/**
 * Mount the resolver. Only explicit real mode permits outbound requests.
 * @param ctx - Host providing the connection registry and credential service.
 */
export function apply(ctx: Context): void {
  const transport = createHttpTransport(process.env.HUA_MODEL_MODE === 'real' ? fetch : () => {
    return Promise.reject(new GenerationError('Mock mode requires an offline generation fixture', 'HUA_GEN_UNSUPPORTED'))
  })
  ctx.effect(() => {
    const lifetime = new AbortController()
    ctx.provide('generationRouteResolver', createGenerationRouteResolver(ctx.connections, ctx.credentials, transport, lifetime.signal))
    return () => { lifetime.abort() }
  }, 'hua-generation-route.lifecycle')
}

function unavailable(): GenerationError {
  return new GenerationError('The bound BYOK connection or its keychain credential is unavailable', 'HUA_GEN_CONNECTION_MISSING')
}

function checkBinding(connections: Pick<ConnectionsService, 'list'>, snapshot: ConnectionRecord): void {
  const current = connections.list(snapshot.kind).find(entry => entry.id === snapshot.id)
  if (!current?.enabled || current.source !== snapshot.source || current.format !== snapshot.format
    || current.upstream !== snapshot.upstream || current.baseUrl !== snapshot.baseUrl
    || current.secretRef !== snapshot.secretRef) throw unavailable()
}

async function readKey(credentials: Pick<CredentialProvider, 'resolve'>, ref: string, signal: AbortSignal): Promise<string> {
  // CredentialProvider has no cancellation parameter. Stop waiting even if the store stays locked.
  const cancelled = Promise.withResolvers<never>()
  const abort = (): void => { cancelled.reject(signal.reason) }
  signal.addEventListener('abort', abort, { once: true })
  try {
    const credential = await Promise.race([credentials.resolve(credentialRef(ref)), cancelled.promise])
    signal.throwIfAborted()
    if (credential?.source !== 'keychain' || !/^[!-~]+$/.test(credential.value)) throw unavailable()
    return credential.value
  } catch {
    signal.throwIfAborted()
    // Neither keychain exceptions nor invalid reference names are safe diagnostics.
    throw unavailable()
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

/**
 * Create a BYOK resolver with no shared credential cache.
 * @param connections - Live connection registry for checking the pinned snapshot.
 * @param credentials - Host credential service, accepting only keychain results.
 * @param transport - HTTP implementation supplied by the Host or a test.
 * @param lifetime - Aborted when the provider is unloaded.
 * @returns The resolver for this Host instance.
 */
export function createGenerationRouteResolver(
  connections: Pick<ConnectionsService, 'list'>,
  credentials: Pick<CredentialProvider, 'resolve'>,
  transport: HttpTransport,
  lifetime: AbortSignal,
): GenerationRouteResolver {
  return {
    async resolve(connection, taskId, submissionToken, signal) {
      const operation = AbortSignal.any([signal, lifetime])
      operation.throwIfAborted()
      const snapshot = { ...connection }
      if (snapshot.source !== 'byok' || snapshot.kind === 'llm' || !snapshot.enabled || !snapshot.secretRef) throw unavailable()
      checkBinding(connections, snapshot)
      const base = new URL(snapshot.baseUrl)
      if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) throw unavailable()
      const prefix = base.pathname.replace(/\/+$/, '')
      const key = await readKey(credentials, snapshot.secretRef, operation)
      operation.throwIfAborted()
      checkBinding(connections, snapshot)
      return {
        connectionId: snapshot.id, source: snapshot.source, format: snapshot.format, baseUrl: snapshot.baseUrl,
        taskId, submissionToken, signal: operation,
        transport: {
          async request(input, init) {
            operation.throwIfAborted()
            const request = new Request(input, { ...init, redirect: 'error' })
            const target = new URL(request.url)
            if (target.origin !== base.origin || (target.pathname !== prefix && !target.pathname.startsWith(`${prefix}/`))) {
              throw unavailable()
            }
            const requestSignal = AbortSignal.any([operation, request.signal])
            requestSignal.throwIfAborted()
            checkBinding(connections, snapshot)
            request.headers.set('Authorization', `Bearer ${key}`)
            return transport.request(request, { signal: requestSignal })
          },
        },
      }
    },
  }
}
