import {
  CreateCreditTopUpSchema,
  CreditTopUpCatalogResponseSchema,
  CreditTopUpConfigViewResponseSchema,
  CreditTopUpOrderParamsSchema,
  CreditTopUpOrderQuerySchema,
  CreditTopUpOrderResponseSchema,
  SaveCreditTopUpConfigSchema,
} from '@mina/contracts/modules/billing'
import { Hono } from 'hono'

import { apiValidator } from '../../lib/http/validation'
import type { AccountsService } from '../accounts/accounts.service'
import { requireAuthActor } from '../accounts/auth-middleware'
import type { CreditTopUpService } from './credit-top-up.service'

/** Mounted at `/billing/credits`: the packs on sale and the buyer's own orders. */
export const createCreditTopUpRoutes = (service: CreditTopUpService, accountsService: AccountsService): Hono => new Hono()
  .get('/catalog', async c => {
    const actor = await requireAuthActor(c, accountsService)
    return c.json(CreditTopUpCatalogResponseSchema.parse({ item: await service.catalog(actor.accountId) }))
  })
  .post('/orders', apiValidator('json', CreateCreditTopUpSchema), async c => {
    const actor = await requireAuthActor(c, accountsService)
    return c.json(CreditTopUpOrderResponseSchema.parse({ item: await service.createOrder(actor, c.req.valid('json')) }), 201)
  })
  .get('/orders/:orderId', apiValidator('param', CreditTopUpOrderParamsSchema), apiValidator('query', CreditTopUpOrderQuerySchema), async c => {
    const actor = await requireAuthActor(c, accountsService)
    return c.json(CreditTopUpOrderResponseSchema.parse({ item: await service.order(actor.accountId, c.req.valid('param').orderId, c.req.valid('query').sync) }))
  })
  .post('/orders/:orderId/cancel', apiValidator('param', CreditTopUpOrderParamsSchema), async c => {
    const actor = await requireAuthActor(c, accountsService)
    return c.json(CreditTopUpOrderResponseSchema.parse({ item: await service.cancelOrder(actor.accountId, c.req.valid('param').orderId) }))
  })

/** Mounted at `/admin/billing/credit-top-up`: the packs administrators sell. */
export const createAdminCreditTopUpRoutes = (service: CreditTopUpService, accountsService: AccountsService): Hono => new Hono()
  .get('/', async c => {
    const actor = await requireAuthActor(c, accountsService)
    return c.json(CreditTopUpConfigViewResponseSchema.parse({ item: await service.configView(actor) }))
  })
  .put('/', apiValidator('json', SaveCreditTopUpConfigSchema), async c => {
    const actor = await requireAuthActor(c, accountsService)
    return c.json(CreditTopUpConfigViewResponseSchema.parse({ item: await service.saveConfig(actor, c.req.valid('json')) }))
  })
