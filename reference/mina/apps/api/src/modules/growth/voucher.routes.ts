import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import {
  CreateVoucherBatchSchema, RedeemVoucherSchema, VoucherBatchParamsSchema,
  VoucherBatchListQuerySchema, VoucherBatchListSchema, VoucherBatchResponseSchema,
  VoucherBatchDetailsResponseSchema, VoucherBatchRevokeResponseSchema,
  VoucherRedemptionQuerySchema, VoucherRedemptionListSchema, VoucherRedemptionResponseSchema,
  AccountVoucherRedemptionListSchema,
} from '@mina/contracts/modules/growth'
import { HttpError } from '../../lib/http/http-error'
import { apiValidator } from '../../lib/http/validation'
import type { AccountsService } from '../accounts/accounts.service'
import type { AuthActor } from '../accounts/auth-context'
import { assertAdmin } from '../accounts/authorization'
import { requireAuthActor } from '../accounts/auth-middleware'
import type { VoucherService } from './voucher.service'

const voucherBodyInvalid = () => new HttpError(422, 'VALIDATION_FAILED', { fallbackMessage: 'The voucher request is invalid.', messageKey: 'api_error_validation_failed' })

/** Member-facing redemption and history. */
export const createVoucherRoutes = (service: VoucherService, accounts: AccountsService) => new Hono()
  .post('/redeem', bodyLimit({ maxSize: 2 * 1024, onError: () => { throw voucherBodyInvalid() } }), apiValidator('json', RedeemVoucherSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    c.header('Cache-Control', 'private, no-store')
    return c.json(VoucherRedemptionResponseSchema.parse(await service.redeem(actor, c.req.valid('json'))))
  })
  .get('/redemptions', async c => {
    const actor = await requireAuthActor(c, accounts)
    const query = VoucherBatchListQuerySchema.pick({ cursor: true }).parse(c.req.query())
    c.header('Cache-Control', 'private, no-store')
    return c.json(AccountVoucherRedemptionListSchema.parse(await service.accountRedemptions(actor, query.cursor)))
  })

/** Administrator-only batch creation, revocation, inventory and redemption ledger. */
export const createAdminVoucherRoutes = (service: VoucherService, accounts: AccountsService) => new Hono<{ Variables: { voucherActor: AuthActor } }>()
  .use('*', async (c, next) => {
    const actor = await requireAuthActor(c, accounts)
    assertAdmin(actor)
    c.set('voucherActor', actor)
    c.header('Cache-Control', 'private, no-store')
    await next()
  })
  .post('/batches', bodyLimit({ maxSize: 64 * 1024, onError: () => { throw voucherBodyInvalid() } }), apiValidator('json', CreateVoucherBatchSchema), async c =>
    c.json(VoucherBatchResponseSchema.parse({ item: await service.createBatch(c.var.voucherActor, c.req.valid('json')) }), 201))
  .get('/batches', apiValidator('query', VoucherBatchListQuerySchema), async c =>
    c.json(VoucherBatchListSchema.parse(await service.listBatches(c.var.voucherActor, c.req.valid('query')))))
  .get('/batches/:batchId', apiValidator('param', VoucherBatchParamsSchema), async c =>
    c.json(VoucherBatchDetailsResponseSchema.parse({ item: await service.batch(c.var.voucherActor, c.req.valid('param').batchId) })))
  .post('/batches/:batchId/revoke', apiValidator('param', VoucherBatchParamsSchema), async c =>
    c.json(VoucherBatchRevokeResponseSchema.parse(await service.revokeBatch(c.var.voucherActor, c.req.valid('param').batchId))))
  .get('/redemptions', apiValidator('query', VoucherRedemptionQuerySchema), async c =>
    c.json(VoucherRedemptionListSchema.parse(await service.listRedemptions(c.var.voucherActor, c.req.valid('query')))))
