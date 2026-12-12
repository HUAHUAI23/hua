import {
  CreateMediaCompositionSchema, ListMediaCompositionsQuerySchema, MediaCompositionListResponseSchema, MediaCompositionParamsSchema,
  MediaCompositionResponseSchema,
} from '@mina/contracts/modules/media/composition'
import { Hono } from 'hono'

import { apiValidator } from '../../lib/http/validation'
import type { AccountsService } from '../accounts/accounts.service'
import { requireAuthActor } from '../accounts/auth-middleware'
import type { MediaCompositionsService } from './media-compositions.service'

/** Compositions of the actor's own account: list by owner, start one, read and cancel it. */
export const createMediaCompositionRoutes = (compositions: MediaCompositionsService, accounts: AccountsService): Hono => new Hono()
  .get('/', apiValidator('query', ListMediaCompositionsQuerySchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    const { ownerRef, limit } = c.req.valid('query')
    return c.json(MediaCompositionListResponseSchema.parse({ items: await compositions.list(actor.accountId, ownerRef, limit) }))
  })
  .post('/', apiValidator('json', CreateMediaCompositionSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(MediaCompositionResponseSchema.parse({ item: await compositions.create(actor.accountId, actor.userId, c.req.valid('json')) }), 201)
  })
  .get('/:compositionId', apiValidator('param', MediaCompositionParamsSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(MediaCompositionResponseSchema.parse({ item: await compositions.get(actor.accountId, c.req.valid('param').compositionId) }))
  })
  .post('/:compositionId/cancel', apiValidator('param', MediaCompositionParamsSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(MediaCompositionResponseSchema.parse({ item: await compositions.cancel(actor.accountId, c.req.valid('param').compositionId) }))
  })
