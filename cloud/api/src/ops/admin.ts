import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { hashOpaqueToken } from '../auth/crypto.ts'
import { platformSchemas as schemas } from '../contracts/platform.ts'
import type { CloudDatabase } from '../db/client.ts'
import { executeOnce, hasResult, OpsError, type OpsTransaction } from './commands.ts'

type AdminEnv = { Bindings: { internal: boolean } }
type Operator = { id: string; role: 'finance' | 'publisher' | 'operator' }
type Configure<Input extends z.ZodType, Output extends z.ZodType> =
  (tx: OpsTransaction, id: string, input: z.infer<Input>) => Promise<z.infer<Output>>

interface Publish<Input, Output> {
  /** Store an immutable result and return its reference. */
  execute(tx: OpsTransaction, input: Input): Promise<string>
  read(tx: OpsTransaction, ref: string): Promise<Output>
}

/** An operation that contacts another service, such as storage or a payment provider, before its result commits. */
interface StagedPublish<Input, Output> {
  /**
   * Runs outside any transaction, and again if a request is retried before a result commits, so it
   * must be repeatable. Returns the write that records the result.
   */
  prepare(input: Input): Promise<(tx: OpsTransaction) => Promise<string>>
  read(tx: OpsTransaction, ref: string): Promise<Output>
}

const paymentId = z.strictObject({ id: z.uuid() })

export interface AdminOperations {
  putProduct: Configure<typeof schemas.PutProduct, typeof schemas.ConfigurationVersion>
  putPricingRule: Configure<typeof schemas.PutPricingRule, typeof schemas.ConfigurationVersion>
  putPaymentMethod: Configure<typeof schemas.PutPaymentMethod, typeof schemas.PaymentMethodStatus>
  syncPayment: StagedPublish<z.infer<typeof paymentId>, z.infer<typeof schemas.PaymentSync>>
  publishCatalog: StagedPublish<z.infer<typeof schemas.PublishCatalog>, z.infer<typeof schemas.CatalogManifest>>
  publishClient: Publish<z.infer<typeof schemas.PublishClient>, z.infer<typeof schemas.ClientRelease>>
}

type Operation = keyof AdminOperations

function failure(status: number, code: string, field?: string) {
  return Response.json({
    code, message: 'Request rejected', retryable: status >= 500, ...(field && { details: { field } }),
  }, { status })
}

function reject(error: unknown) {
  if (error instanceof OpsError) return failure(error.status, error.code, error.field)
  return failure(500, 'HUA_API_INTERNAL')
}

async function parse<T>(c: Context<AdminEnv>, schema: z.ZodType<T>): Promise<T> {
  const result = schema.safeParse(await c.req.json().catch(() => null))
  if (!result.success) throw new OpsError('HUA_API_BAD_REQUEST')
  return result.data
}

/**
 * Mount only on the private listener. Set internal from trusted transport metadata.
 * Resolve the token digest against the operator directory, never a desktop session.
 */
export function createAdminApp(
  db: CloudDatabase,
  lookup: (digest: string) => Promise<Operator | undefined>,
  operations: Partial<AdminOperations>,
) {
  const app = new Hono<AdminEnv>()
  app.onError(() => failure(500, 'HUA_API_INTERNAL'))

  function guard(
    operation: Operation,
    /** Checks the request before the transaction opens and returns the work to run inside it. */
    run: (c: Context<AdminEnv>, actor: Operator) =>
      Promise<(tx: OpsTransaction) => Promise<{ result: { version?: string }; fields: string[] }>>,
  ) {
    return async (c: Context<AdminEnv>) => {
      c.header('Cache-Control', 'no-store')
      const id = c.req.param('id')
      const target = id ? hashOpaqueToken(id) : null
      let actor: Operator | undefined
      async function audit(store: Pick<CloudDatabase, 'execute'>, status: number, fields: string[], version?: string) {
        const client = operation === 'publishClient'
        await store.execute(sql`
          INSERT INTO ops.admin_audit_events (id, actor_id, operation, target, status, fields, version, client_version)
          VALUES (${uuidv7()}, ${actor?.id ?? null}, ${operation}, ${target}, ${status}, ${JSON.stringify(fields)}::jsonb,
                  ${client ? null : version ?? null}, ${client ? version ?? null : null})`)
      }

      let response: Response
      try {
        const token = c.req.header('Authorization')?.match(/^Bearer (\S+)$/i)?.[1]
        const required = operation === 'publishCatalog' || operation === 'publishClient' ? 'publisher' : 'finance'
        if (c.env?.internal !== true) {
          response = failure(403, 'HUA_ADMIN_FORBIDDEN')
        } else if (!token || !(actor = await lookup(hashOpaqueToken(token)))) {
          response = failure(401, 'HUA_AUTH_TOKEN_INVALID')
        } else if (actor.role !== 'operator' && actor.role !== required) {
          response = failure(403, 'HUA_ADMIN_FORBIDDEN')
        } else {
          const write = await run(c, actor)
          return await db.transaction(async tx => {
            const { result, fields } = await write(tx)
            await audit(tx, 200, fields, result.version)
            return Response.json(result)
          })
        }
      } catch (error) {
        response = reject(error)
      }
      await audit(db, response.status, [])
      return response
    }
  }

  function configure<T extends object, R extends { version: string }>(
    path: string, operation: 'putProduct' | 'putPricingRule' | 'putPaymentMethod',
    schema: z.ZodType<T>, output: z.ZodType<R>,
    write?: (tx: OpsTransaction, id: string, input: T) => Promise<R>,
  ) {
    if (!write) return
    app.put('/v1/admin/' + path + '/:id', guard(operation, async c => {
      const data = await parse(c, schema)
      const id = c.req.param('id')
      if (!id) throw new OpsError('HUA_API_BAD_REQUEST')
      return async tx => ({
        result: output.parse(await write(tx, id, data)),
        fields: Object.keys(data).filter(key => key !== 'expected_version'),
      })
    }))
  }

  function publish<T extends object, R extends object>(
    path: string, operation: 'syncPayment' | 'publishCatalog' | 'publishClient',
    input: (c: Context<AdminEnv>) => Promise<T>, output: z.ZodType<R>, handler?: Publish<T, R> | StagedPublish<T, R>,
  ) {
    if (!handler) return
    app.post('/v1/admin/' + path, guard(operation, async (c, actor) => {
      const request = await input(c)
      const command = { subjectId: actor.id, operation, key: c.req.header('Idempotency-Key'), request }
      let execute: ((tx: OpsTransaction) => Promise<string>) | undefined
      if ('execute' in handler) execute = tx => handler.execute(tx, request)
      else if (!await hasResult(db, command)) execute = await handler.prepare(request)
      return async tx => {
        const ref = await executeOnce(tx, command, async () => {
          if (!execute) throw new Error('Missing idempotency result')
          return execute(tx)
        })
        return { result: output.parse(await handler.read(tx, ref)), fields: [] }
      }
    }))
  }

  configure('products', 'putProduct', schemas.PutProduct, schemas.ConfigurationVersion, operations.putProduct)
  configure('pricing-rules', 'putPricingRule', schemas.PutPricingRule, schemas.ConfigurationVersion, operations.putPricingRule)
  configure('payment-methods', 'putPaymentMethod', schemas.PutPaymentMethod, schemas.PaymentMethodStatus, operations.putPaymentMethod)
  publish('payments/:id/sync', 'syncPayment', async c => {
    const parsed = paymentId.safeParse({ id: c.req.param('id') })
    if (!parsed.success) throw new OpsError('HUA_API_BAD_REQUEST')
    return parsed.data
  }, schemas.PaymentSync, operations.syncPayment)
  publish('catalog/releases', 'publishCatalog', c => parse(c, schemas.PublishCatalog), schemas.CatalogManifest, operations.publishCatalog)
  publish('client/releases', 'publishClient', c => parse(c, schemas.PublishClient), schemas.ClientRelease, operations.publishClient)
  return app
}
