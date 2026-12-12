import {
  AdminCommunityViewResponseSchema,
  CommunityChannelParamsSchema,
  PublicCommunityResponseSchema,
  SaveCommunityConfigSchema,
} from '@mina/contracts/modules/community'
import { Hono } from 'hono'
import { z } from 'zod'

import { apiValidator } from '../../lib/http/validation'
import type { AccountsService } from '../accounts/accounts.service'
import { requireAuthActor, requireBrowserContentAuthActor } from '../accounts/auth-middleware'
import type { CommunityService } from './community.service'

/** Mounted at `/community`: open to everyone, signed in or not, so the page can be shared. */
export const createCommunityRoutes = (service: CommunityService): Hono => new Hono()
  .get('/', c => c.json(PublicCommunityResponseSchema.parse({ item: service.publicView() })))
  // The URL carries the image id, so a replaced code is a new URL; a short cache still lets expiry bite.
  .get('/channels/:kind/image', apiValidator('param', CommunityChannelParamsSchema), async c => {
    const { body, mimeType } = await service.image(c.req.valid('param').kind)
    return c.body(body as Uint8Array<ArrayBuffer>, 200, { 'Content-Type': mimeType, 'Cache-Control': 'public, max-age=300' })
  })

/** Mounted at `/admin/community`: the channels and their codes. */
export const createAdminCommunityRoutes = (service: CommunityService, accountsService: AccountsService): Hono => new Hono()
  .get('/', async c => {
    const actor = await requireAuthActor(c, accountsService)
    return c.json(AdminCommunityViewResponseSchema.parse({ item: await service.adminView(actor) }))
  })
  .put('/', apiValidator('json', SaveCommunityConfigSchema), async c => {
    const actor = await requireAuthActor(c, accountsService)
    return c.json(AdminCommunityViewResponseSchema.parse({ item: await service.save(actor, c.req.valid('json')) }))
  })
  // Read by an <img> as well as by fetch, so the session cookie is accepted too.
  .get('/channels/:kind/:which{qr|source}', apiValidator('param', CommunityChannelParamsSchema.extend({ which: z.enum(['qr', 'source']) })), async c => {
    const actor = await requireBrowserContentAuthActor(c, accountsService)
    const { kind, which } = c.req.valid('param')
    const { body, mimeType } = await service.adminImage(actor, kind, which)
    return c.body(body as Uint8Array<ArrayBuffer>, 200, { 'Content-Type': mimeType, 'Cache-Control': 'private, no-store' })
  })
