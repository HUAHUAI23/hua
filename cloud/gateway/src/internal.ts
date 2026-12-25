/**
 * Internal worker-only HTTP routes for the AI gateway.
 * Authenticates background workers with a shared service token and never exposes platform credentials.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'
import { z } from 'zod'
import { positive } from '../../api/src/contracts/commerce.ts'
import { GatewayHttpError } from './admission/errors.ts'
import { uuid } from './contracts/http.ts'

const advanceBodySchema = z.strictObject({
  lease_version: positive,
  expires_at: z.iso.datetime().optional(),
})

/** Dependencies for the worker-only internal gateway router. */
export interface InternalGatewayDependencies {
  /** Shared service bearer token presented only by `cloud/worker`. */
  readonly token: string
  /** Internal processor driving one claimed media task lease. */
  readonly advanceMediaTask: (id: string, leaseVersion: bigint) => Promise<void>
}

function digestToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest()
}

/**
 * Create the internal Hono sub-application handling worker-dispatched lease advances.
 * @param dependencies - Service bearer token and internal lease processor.
 * @returns Configured Hono application serving `/internal/media/tasks/:id/advance`.
 */
export function createInternalGatewayApp(dependencies: InternalGatewayDependencies): Hono {
  if (dependencies.token.trim().length === 0 || /\s/.test(dependencies.token)) {
    throw new Error('Internal worker token must be a non-empty token without whitespace')
  }
  const expectedDigest = digestToken(dependencies.token)
  const app = new Hono()

  app.use('*', async (context, next) => {
    context.header('X-Content-Type-Options', 'nosniff')
    context.header('Cache-Control', 'no-store')
    await next()
  })

  app.onError((error) => {
    if (error instanceof GatewayHttpError) {
      return error.toResponse()
    }
    return new GatewayHttpError(
      'HUA_GW_OUTCOME_UNKNOWN',
      'The internal advance outcome could not be verified',
      { retryable: true },
    ).toResponse()
  })

  app.post('/internal/media/tasks/:id/advance', async (context) => {
    const bearer = /^Bearer (\S+)$/.exec(context.req.header('Authorization') ?? '')?.[1]
    if (!bearer || !timingSafeEqual(digestToken(bearer), expectedDigest)) {
      throw new GatewayHttpError('HUA_GW_AUTH_REQUIRED', 'Valid worker service credentials are required')
    }
    const id = uuid.safeParse(context.req.param('id'))
    if (!id.success) {
      throw new GatewayHttpError('HUA_GW_INVALID_REQUEST', 'Invalid media task identifier')
    }
    let rawBody: unknown
    try {
      rawBody = await context.req.json()
    } catch {
      throw new GatewayHttpError('HUA_GW_INVALID_REQUEST', 'Malformed JSON request body')
    }
    const body = advanceBodySchema.safeParse(rawBody)
    if (!body.success) {
      throw new GatewayHttpError('HUA_GW_INVALID_REQUEST', 'Invalid lease advance payload')
    }
    await dependencies.advanceMediaTask(id.data, BigInt(body.data.lease_version))
    return context.json({ ok: true })
  })

  return app
}
