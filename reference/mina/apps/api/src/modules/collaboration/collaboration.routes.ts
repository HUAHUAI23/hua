import {
  AcceptInviteResponseSchema,
  CollaboratorListResponseSchema,
  CreateInviteInputSchema,
  InviteIdParamsSchema,
  InviteListResponseSchema,
  InviteResponseSchema,
  InviteTokenParamsSchema,
  ListInvitesQuerySchema,
  RemoveCollaboratorInputSchema,
  RemoveCollaboratorResponseSchema,
  ResourceRefQuerySchema,
  RevokeInviteResponseSchema,
  UpdateCollaboratorInputSchema,
} from '@mina/contracts/modules/collaboration'
import { Hono } from 'hono'

import { apiValidator } from '../../lib/http/validation'
import { requireAuthActor } from '../accounts/auth-middleware'
import type { AccountsService } from '../accounts/accounts.service'
import type { CollaborationService } from './collaboration.service'

export const createCollaborationRoutes = (
  collaborationService: CollaborationService,
  accountsService: AccountsService,
): Hono =>
  new Hono()
    .get('/collaborators', apiValidator('query', ResourceRefQuerySchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { resourceType, resourceId } = c.req.valid('query')
      return c.json(
        CollaboratorListResponseSchema.parse(
          await collaborationService.listCollaborators(actor.userId, resourceType, resourceId),
        ),
      )
    })
    .patch('/collaborators', apiValidator('json', UpdateCollaboratorInputSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { resourceType, resourceId, userId, role } = c.req.valid('json')
      return c.json(
        CollaboratorListResponseSchema.parse(
          await collaborationService.updateCollaboratorRole(actor.userId, resourceType, resourceId, userId, role),
        ),
      )
    })
    .delete('/collaborators', apiValidator('json', RemoveCollaboratorInputSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { resourceType, resourceId, userId } = c.req.valid('json')
      await collaborationService.removeCollaborator(actor.userId, resourceType, resourceId, userId)
      return c.json(RemoveCollaboratorResponseSchema.parse({ success: true }))
    })
    .post('/invites', apiValidator('json', CreateInviteInputSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(
        InviteResponseSchema.parse({ item: await collaborationService.createInvite(actor.userId, c.req.valid('json')) }),
        201,
      )
    })
    .get('/invites', apiValidator('query', ListInvitesQuerySchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(
        InviteListResponseSchema.parse({ items: await collaborationService.listInvites(actor.userId, c.req.valid('query')) }),
      )
    })
    .delete('/invites/:id', apiValidator('param', InviteIdParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      await collaborationService.revokeInvite(actor.userId, c.req.valid('param').id)
      return c.json(RevokeInviteResponseSchema.parse({ success: true }))
    })
    .post('/invites/:token/accept', apiValidator('param', InviteTokenParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(
        AcceptInviteResponseSchema.parse(await collaborationService.acceptInvite(actor.userId, c.req.valid('param').token)),
      )
    })
