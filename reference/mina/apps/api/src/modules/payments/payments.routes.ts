/** Payment methods for administrators, payment journals, and the providers' notification endpoint. */
import {
  AdminPaymentResponseSchema,
  PaymentMethodListResponseSchema,
  PaymentMethodParamsSchema,
  PaymentMethodResponseSchema,
  PaymentParamsSchema,
  PaymentProviderSchema,
  SavePaymentMethodSchema,
  SetPaymentMethodEnabledSchema,
  TestPaymentMethodResponseSchema,
  UpdatePaymentMethodSchema,
} from '@mina/contracts/modules/payments'
import { Hono } from 'hono'
import { z } from 'zod'

import { apiValidator } from '../../lib/http/validation'
import type { AccountsService } from '../accounts/accounts.service'
import { requireAuthActor } from '../accounts/auth-middleware'
import { assertAdmin } from '../accounts/authorization'
import type { PaymentMethodsService } from './payment-methods.service'
import type { PaymentsService } from './payments.service'

/** Notifications are small form (Alipay) or encrypted JSON (WeChat) posts. */
const MAX_NOTIFICATION_BYTES = 64 * 1024
const RevisionQuerySchema = z.object({ revision: z.coerce.number().int().positive() })

const NotifyParamsSchema = z.object({ provider: PaymentProviderSchema })

/**
 * Mounted under `/api/payments/notify`, without authentication: the provider's signature is the
 * authentication, checked with the keys of that provider's methods.
 */
export const createPaymentNotifyRoutes = (payments: PaymentsService) => new Hono()
  .post('/:provider', apiValidator('param', NotifyParamsSchema), async c => {
    const length = Number(c.req.header('content-length') ?? 0)
    if (length > MAX_NOTIFICATION_BYTES) return c.text('fail', 413)
    const body = await c.req.text()
    if (new TextEncoder().encode(body).length > MAX_NOTIFICATION_BYTES) return c.text('fail', 413)
    const headers = c.req.header()
    const result = await payments.notify(c.req.valid('param').provider, body, headers)
    if (result.contentType) return new Response(result.body, { status: result.status, headers: { 'content-type': result.contentType } })
    return c.text(result.body, result.status)
  })

/** Mounted under `/api/admin/payments`. */
export const createAdminPaymentRoutes = (methods: PaymentMethodsService, payments: PaymentsService, accounts: AccountsService) => new Hono()
  .use('*', async (c, next) => { assertAdmin(await requireAuthActor(c, accounts)); await next() })
  .get('/methods', async c => c.json(PaymentMethodListResponseSchema.parse(await methods.list(await requireAuthActor(c, accounts)))))
  .post('/methods', apiValidator('json', SavePaymentMethodSchema), async c =>
    c.json(PaymentMethodResponseSchema.parse({ item: await methods.create(await requireAuthActor(c, accounts), c.req.valid('json')) }), 201))
  .put('/methods/:methodId', apiValidator('param', PaymentMethodParamsSchema), apiValidator('json', UpdatePaymentMethodSchema), async c =>
    c.json(PaymentMethodResponseSchema.parse({ item: await methods.update(await requireAuthActor(c, accounts), c.req.valid('param').methodId, c.req.valid('json')) })))
  .put('/methods/:methodId/enabled', apiValidator('param', PaymentMethodParamsSchema), apiValidator('json', SetPaymentMethodEnabledSchema), async c =>
    c.json(PaymentMethodResponseSchema.parse({ item: await methods.setEnabled(await requireAuthActor(c, accounts), c.req.valid('param').methodId, c.req.valid('json')) })))
  .post('/methods/:methodId/test', apiValidator('param', PaymentMethodParamsSchema), async c =>
    c.json(TestPaymentMethodResponseSchema.parse(await methods.test(await requireAuthActor(c, accounts), c.req.valid('param').methodId))))
  .delete('/methods/:methodId', apiValidator('param', PaymentMethodParamsSchema), apiValidator('query', RevisionQuerySchema), async c => {
    await methods.remove(await requireAuthActor(c, accounts), c.req.valid('param').methodId, c.req.valid('query').revision)
    return c.json({ success: true as const })
  })
  .get('/:paymentId', apiValidator('param', PaymentParamsSchema), async c =>
    c.json(AdminPaymentResponseSchema.parse({ item: await payments.adminDetail(c.req.valid('param').paymentId) })))
  .post('/:paymentId/sync', apiValidator('param', PaymentParamsSchema), async c => {
    const { paymentId } = c.req.valid('param')
    await payments.sync(paymentId, 'admin')
    return c.json(AdminPaymentResponseSchema.parse({ item: await payments.adminDetail(paymentId) }))
  })
