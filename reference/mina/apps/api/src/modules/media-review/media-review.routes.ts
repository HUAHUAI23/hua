/** Review settings of personal and platform connections, and real-person availability. Secrets are never returned. */
import {
  DeleteMediaReviewBindingResponseSchema,
  MediaReviewAvailabilitySchema,
  MediaReviewBindingListResponseSchema,
  MediaReviewBindingResponseSchema,
  MediaReviewChannelParamsSchema,
  MediaReviewCredentialParamsSchema,
  SaveMediaReviewBindingSchema,
} from '@mina/contracts/modules/media-review'
import { Hono } from 'hono'

import { apiValidator } from '../../lib/http/validation'
import type { AccountsService } from '../accounts/accounts.service'
import { requireAuthActor } from '../accounts/auth-middleware'
import { assertAdmin } from '../accounts/authorization'
import type { RealPersonAvailabilityService } from './availability.service'
import type { MediaReviewBindingsService } from './bindings.service'

export const createMediaReviewRoutes = (
  bindings: MediaReviewBindingsService,
  availability: RealPersonAvailabilityService,
  accounts: AccountsService,
): Hono => new Hono()
  .get('/availability', async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(MediaReviewAvailabilitySchema.parse(await availability.forAccount(actor.accountId)))
  })
  .get('/bindings', async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(MediaReviewBindingListResponseSchema.parse({ items: await bindings.list({ accountId: actor.accountId }) }))
  })
  .put('/bindings/:credentialId', apiValidator('param', MediaReviewCredentialParamsSchema), apiValidator('json', SaveMediaReviewBindingSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    const item = await bindings.save({ accountId: actor.accountId }, { type: 'account_credential', id: c.req.valid('param').credentialId }, c.req.valid('json'))
    return c.json(MediaReviewBindingResponseSchema.parse({ item }))
  })
  .post('/bindings/:credentialId/check', apiValidator('param', MediaReviewCredentialParamsSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    const item = await bindings.check({ accountId: actor.accountId }, { type: 'account_credential', id: c.req.valid('param').credentialId })
    return c.json(MediaReviewBindingResponseSchema.parse({ item }))
  })
  .delete('/bindings/:credentialId', apiValidator('param', MediaReviewCredentialParamsSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    await bindings.delete({ accountId: actor.accountId }, { type: 'account_credential', id: c.req.valid('param').credentialId })
    return c.json(DeleteMediaReviewBindingResponseSchema.parse({ success: true }))
  })

export const createAdminMediaReviewRoutes = (bindings: MediaReviewBindingsService, accounts: AccountsService): Hono => new Hono()
  .use('*', async (c, next) => { assertAdmin(await requireAuthActor(c, accounts)); await next() })
  .get('/bindings', async c => c.json(MediaReviewBindingListResponseSchema.parse({ items: await bindings.list({ platform: true }) })))
  .put('/bindings/:channelId', apiValidator('param', MediaReviewChannelParamsSchema), apiValidator('json', SaveMediaReviewBindingSchema), async c => {
    const item = await bindings.save({ platform: true }, { type: 'platform_channel', id: c.req.valid('param').channelId }, c.req.valid('json'))
    return c.json(MediaReviewBindingResponseSchema.parse({ item }))
  })
  .post('/bindings/:channelId/check', apiValidator('param', MediaReviewChannelParamsSchema), async c => {
    const item = await bindings.check({ platform: true }, { type: 'platform_channel', id: c.req.valid('param').channelId })
    return c.json(MediaReviewBindingResponseSchema.parse({ item }))
  })
  .delete('/bindings/:channelId', apiValidator('param', MediaReviewChannelParamsSchema), async c => {
    await bindings.delete({ platform: true }, { type: 'platform_channel', id: c.req.valid('param').channelId })
    return c.json(DeleteMediaReviewBindingResponseSchema.parse({ success: true }))
  })
