import { Hono } from 'hono'
import { AccountGenerationDefaultsViewSchema, SaveAccountGenerationDefaultsSchema } from '@mina/contracts/modules/admin'
import { apiValidator } from '../../lib/http/validation'
import { requireAuthActor } from '../accounts/auth-middleware'
import { assertAdmin } from '../accounts/authorization'
import type { AccountsService } from '../accounts/accounts.service'
import type { AccountGenerationDefaultsService } from './account-generation-defaults.service'

export const createAccountGenerationDefaultsRoutes = (service: AccountGenerationDefaultsService, accounts: AccountsService) => new Hono()
  .use('*', async (c, next) => { assertAdmin(await requireAuthActor(c, accounts)); await next() })
  .get('/', async c => c.json(AccountGenerationDefaultsViewSchema.parse(await service.view(await requireAuthActor(c, accounts)))))
  .put('/', apiValidator('json', SaveAccountGenerationDefaultsSchema), async c =>
    c.json(AccountGenerationDefaultsViewSchema.parse(await service.save(await requireAuthActor(c, accounts), c.req.valid('json')))))
