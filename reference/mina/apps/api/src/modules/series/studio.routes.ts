import { Hono } from 'hono'
import { z } from 'zod'
import { getRequestLocale } from '@mina/i18n/server'
import { ApplyStudioNumberingRepairSchema, ConfirmStudioSplitSchema, CreateStudioOperationSchema, UpdateStudioOperationSchema } from '@mina/contracts/modules/series/studio'
import { apiValidator } from '../../lib/http/validation'
import { requireAuthActor } from '../accounts/auth-middleware'
import type { AccountsService } from '../accounts/accounts.service'
import type { AccessAuthorizer } from '../collaboration/access-authorizer'
import type { StudioOperationsService } from './studio-operations.service'
import type { StudioWorkbenchService } from './studio-workbench.service'

const projectParams = z.object({ projectId: z.string().min(1) })
const operationParams = projectParams.extend({ operationId: z.string().min(1) })
const batchParams = projectParams.extend({ batchId: z.string().min(1) })
export function createStudioRoutes(workbench: StudioWorkbenchService, operations: StudioOperationsService, accounts: AccountsService, access: AccessAuthorizer): Hono {
  return new Hono()
    .get('/projects/:projectId/studio/batches/:batchId/confirmation', apiValidator('param', batchParams), async c => {
      const actor = await requireAuthActor(c, accounts)
      const { projectId, batchId } = c.req.valid('param')
      const grant = await access.requireProjectRole(actor.userId, projectId, 'editor')
      return c.json({ item: await workbench.previewConfirmation(grant.ownerAccountId, projectId, batchId) })
    })
    .post('/projects/:projectId/studio/batches/:batchId/confirmation', apiValidator('param', batchParams), apiValidator('json', ConfirmStudioSplitSchema), async c => {
      const actor = await requireAuthActor(c, accounts)
      const { projectId, batchId } = c.req.valid('param')
      const grant = await access.requireProjectRole(actor.userId, projectId, 'editor')
      return c.json({ item: await workbench.confirmSplit(grant.ownerAccountId, actor.userId, projectId, batchId, c.req.valid('json')) })
    })
    .get('/projects/:projectId/studio', apiValidator('param', projectParams), async c => {
      const actor = await requireAuthActor(c, accounts)
      const { projectId } = c.req.valid('param')
      const grant = await access.resolveProjectAccess(actor.userId, projectId)
      return c.json({ item: await workbench.overview(grant.ownerAccountId, projectId) })
    })
    .get('/projects/:projectId/studio/numbering-repair', apiValidator('param', projectParams), async c => {
      const actor = await requireAuthActor(c, accounts)
      const { projectId } = c.req.valid('param')
      const grant = await access.requireProjectRole(actor.userId, projectId, 'editor')
      return c.json({ item: await workbench.previewRepair(grant.ownerAccountId, projectId) })
    })
    .post('/projects/:projectId/studio/numbering-repair', apiValidator('param', projectParams), apiValidator('json', ApplyStudioNumberingRepairSchema), async c => {
      const actor = await requireAuthActor(c, accounts)
      const { projectId } = c.req.valid('param')
      const grant = await access.requireProjectRole(actor.userId, projectId, 'editor')
      return c.json({ item: await workbench.applyRepair(grant.ownerAccountId, projectId, c.req.valid('json')) })
    })
    .post('/projects/:projectId/studio/operations', apiValidator('param', projectParams), apiValidator('json', CreateStudioOperationSchema), async c => {
      const actor = await requireAuthActor(c, accounts)
      const { projectId } = c.req.valid('param')
      const grant = await access.requireProjectRole(actor.userId, projectId, 'editor')
      return c.json({ item: await operations.create(grant.ownerAccountId, actor.userId, projectId, c.req.valid('json'), getRequestLocale(c)) }, 201)
    })
    .patch('/projects/:projectId/studio/operations/:operationId', apiValidator('param', operationParams), apiValidator('json', UpdateStudioOperationSchema), async c => {
      const actor = await requireAuthActor(c, accounts)
      const { projectId, operationId } = c.req.valid('param')
      const grant = await access.requireProjectRole(actor.userId, projectId, 'editor')
      return c.json({ item: await operations.update(grant.ownerAccountId, projectId, operationId, c.req.valid('json').action) })
    })
}
