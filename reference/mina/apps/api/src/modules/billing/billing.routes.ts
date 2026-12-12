import {
  BillingOverviewResponseSchema,
  BillingTransactionDetailResponseSchema,
  BillingTransactionListResponseSchema,
  BillingTransactionParamsSchema,
  BillingTransactionsQuerySchema,
  BillingTrendQuerySchema,
  BillingTrendResponseSchema,
} from '@mina/contracts/modules/billing'
import { Hono } from 'hono'

import { apiValidator } from '../../lib/http/validation'
import { requireAuthActor } from '../accounts/auth-middleware'
import type { AccountsService } from '../accounts/accounts.service'
import type { BillingService } from './billing.service'

export const createBillingRoutes = (
  billingService: BillingService,
  accountsService: AccountsService,
): Hono =>
  new Hono()
    .get('/overview', async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(BillingOverviewResponseSchema.parse({
        item: await billingService.getOverview(actor.accountId),
      }))
    })
    .get('/transactions', apiValidator('query', BillingTransactionsQuerySchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const query = c.req.valid('query')
      return c.json(BillingTransactionListResponseSchema.parse(
        await billingService.listTransactions({
          accountId: actor.accountId,
          ...(query.billingMetric ? { billingMetric: query.billingMetric } : {}),
          ...(query.createdFrom ? { createdFrom: query.createdFrom } : {}),
          ...(query.createdTo ? { createdTo: query.createdTo } : {}),
          ...(query.cursor ? { cursor: query.cursor } : {}),
          limit: query.limit,
          ...(query.model ? { model: query.model } : {}),
          ...(query.provider ? { provider: query.provider } : {}),
          ...(query.sourceType ? { sourceType: query.sourceType } : {}),
          ...(query.taskKind ? { taskKind: query.taskKind } : {}),
          ...(query.type ? { type: query.type } : {}),
        }),
      ))
    })
    .get('/trend', apiValidator('query', BillingTrendQuerySchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const query = c.req.valid('query')
      return c.json(BillingTrendResponseSchema.parse(
        await billingService.getTrend(actor.accountId, query.range),
      ))
    })
    .get('/transactions/:id', apiValidator('param', BillingTransactionParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { id } = c.req.valid('param')
      return c.json(BillingTransactionDetailResponseSchema.parse({
        item: await billingService.getTransactionDetail(actor.accountId, id),
      }))
    })
