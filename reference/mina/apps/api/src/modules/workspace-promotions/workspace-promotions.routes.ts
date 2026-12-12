import {
  AdminWorkspacePromotionsResponseSchema,
  SaveWorkspacePromotionsConfigSchema,
  PublicWorkspacePromotionsResponseSchema,
  WorkspacePromotionThemeSchema,
} from '@mina/contracts/modules/workspace-promotions'
import { z } from 'zod'
import { Hono } from 'hono'

import { apiValidator } from '../../lib/http/validation'
import type { AccountsService } from '../accounts/accounts.service'
import { requireAuthActor, requireBrowserContentAuthActor } from '../accounts/auth-middleware'
import type { WorkspacePromotionsService } from './workspace-promotions.service'

export const createWorkspacePromotionsRoutes = (service: WorkspacePromotionsService, accounts: AccountsService): Hono => new Hono()
  .get('/', async c => {
    await requireAuthActor(c, accounts)
    return c.json(PublicWorkspacePromotionsResponseSchema.parse({ item: await service.publicView() }))
  })
  .get('/modal-image', apiValidator('query', z.object({ theme: WorkspacePromotionThemeSchema })), async c => {
    await requireBrowserContentAuthActor(c, accounts)
    const { body, mimeType } = await service.image(c.req.valid('query').theme)
    return c.body(body as Uint8Array<ArrayBuffer>, 200, { 'Content-Type': mimeType, 'Cache-Control': 'private, max-age=300' })
  })

export const createAdminWorkspacePromotionsRoutes = (service: WorkspacePromotionsService, accounts: AccountsService): Hono => new Hono()
  .get('/', async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(AdminWorkspacePromotionsResponseSchema.parse({ item: await service.adminView(actor) }))
  })
  .put('/', apiValidator('json', SaveWorkspacePromotionsConfigSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(AdminWorkspacePromotionsResponseSchema.parse({ item: await service.save(actor, c.req.valid('json')) }))
  })
  .get('/modal-image', apiValidator('query', z.object({ theme: WorkspacePromotionThemeSchema })), async c => {
    const actor = await requireBrowserContentAuthActor(c, accounts)
    const { body, mimeType } = await service.source(actor, c.req.valid('query').theme)
    return c.body(body as Uint8Array<ArrayBuffer>, 200, { 'Content-Type': mimeType, 'Cache-Control': 'private, no-store' })
  })
