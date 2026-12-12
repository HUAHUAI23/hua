/** The owner's own space: what it holds, what is in the bin, and how to clear it. */
import {
  StorageMutationResponseSchema,
  StorageObjectIdsSchema,
  StorageObjectListQuerySchema,
  StorageObjectListResponseSchema,
  StorageObjectUsageResponseSchema,
  StorageUsageResponseSchema,
} from '@mina/contracts/modules/storage'
import { Hono } from 'hono'

import { apiValidator } from '../../lib/http/validation'
import type { AccountsService } from '../accounts/accounts.service'
import { requireAuthActor, requireBrowserContentAuthActor } from '../accounts/auth-middleware'
import { setPrivateContentRedirectHeaders } from '../../lib/http/private-content-redirect'
import { assertNotImpersonated } from '../accounts/authorization'
import type { StorageLifecycleService } from './storage-lifecycle.service'

export const createAccountStorageRoutes = (
  storageLifecycleService: StorageLifecycleService,
  accountsService: AccountsService,
): Hono =>
  new Hono()
    .get('/objects/:id/content', async (c) => {
      const actor = await requireBrowserContentAuthActor(c, accountsService)
      const url = await storageLifecycleService.createObjectReadUrl(actor.accountId, c.req.param('id'))
      setPrivateContentRedirectHeaders(c)
      return c.redirect(url, 302)
    })
    .get('/', async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(StorageUsageResponseSchema.parse({
        item: await storageLifecycleService.getUsage(actor.accountId),
      }))
    })
    .get('/objects', apiValidator('query', StorageObjectListQuerySchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(StorageObjectListResponseSchema.parse(
        await storageLifecycleService.listObjects(actor.accountId, c.req.valid('query')),
      ))
    })
    .get('/objects/:mediaObjectId/usage', async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(StorageObjectUsageResponseSchema.parse({
        item: await storageLifecycleService.getObjectUsage(actor.accountId, c.req.param('mediaObjectId')),
      }))
    })
    .post('/objects/delete', apiValidator('json', StorageObjectIdsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(StorageMutationResponseSchema.parse({
        item: await storageLifecycleService.trash({
          accountId: actor.accountId,
          actorUserId: actor.userId,
          ids: c.req.valid('json').ids,
          origin: 'user',
        }),
      }))
    })
    .post('/objects/restore', apiValidator('json', StorageObjectIdsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(StorageMutationResponseSchema.parse({
        item: await storageLifecycleService.restore({
          accountId: actor.accountId,
          actorUserId: actor.userId,
          ids: c.req.valid('json').ids,
        }),
      }))
    })
    // Ending the grace window cannot be undone, and a support session may
    // operate an account but never destroy what it is holding.
    .post('/objects/expire', apiValidator('json', StorageObjectIdsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      assertNotImpersonated(actor)
      return c.json(StorageMutationResponseSchema.parse({
        item: await storageLifecycleService.expire({
          accountId: actor.accountId,
          actorUserId: actor.userId,
          ids: c.req.valid('json').ids,
        }),
      }))
    })
    .post('/trash/empty', async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      assertNotImpersonated(actor)
      return c.json(StorageMutationResponseSchema.parse({
        item: await storageLifecycleService.emptyTrash(actor.accountId),
      }))
    })
