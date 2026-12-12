/** The platform price book: what each image, video and language model charges. */
import {
  AdminPricingCatalogResponseSchema,
  AdminPricingRuleListQuerySchema,
  AdminPricingRuleListResponseSchema,
  AdminPricingRuleParamsSchema,
  AdminPricingRuleResponseSchema,
  CreateAdminPricingRuleSchema,
  UpdateAdminPricingRuleSchema,
} from '@mina/contracts/modules/admin'
import { Hono } from 'hono'

import { apiValidator } from '../../lib/http/validation'
import type { AccountsService } from '../accounts/accounts.service'
import { requireAuthActor } from '../accounts/auth-middleware'
import type { AdminPricingService } from './admin-pricing.service'

export const createAdminPricingRoutes = (
  pricingService: AdminPricingService,
  accountsService: AccountsService,
): Hono =>
  new Hono()
    // A price is live configuration, never a cached read: an operator who just
    // changed one has to see the change, not the copy a proxy kept.
    .use('*', async (c, next) => {
      c.header('Cache-Control', 'no-store')
      await next()
    })
    // Declared before `/rules` would swallow it as a rule id.
    .get('/models', async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(AdminPricingCatalogResponseSchema.parse(await pricingService.listCatalog(actor)))
    })
    .get('/rules', apiValidator('query', AdminPricingRuleListQuerySchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(AdminPricingRuleListResponseSchema.parse(
        await pricingService.listRules(actor, c.req.valid('query')),
      ))
    })
    .post('/rules', apiValidator('json', CreateAdminPricingRuleSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(
        AdminPricingRuleResponseSchema.parse({
          item: await pricingService.createRule(actor, c.req.valid('json')),
        }),
        201,
      )
    })
    .patch(
      '/rules/:ruleId',
      apiValidator('param', AdminPricingRuleParamsSchema),
      apiValidator('json', UpdateAdminPricingRuleSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        return c.json(AdminPricingRuleResponseSchema.parse({
          item: await pricingService.updateRule(
            actor,
            c.req.valid('param').ruleId,
            c.req.valid('json'),
          ),
        }))
      },
    )
    .delete('/rules/:ruleId', apiValidator('param', AdminPricingRuleParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      await pricingService.deleteRule(actor, c.req.valid('param').ruleId)
      return c.json({ deleted: true })
    })
