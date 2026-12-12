import {
  CancelWorkflowRunResponseSchema,
  WorkflowRunParamsSchema,
} from '@mina/contracts/modules/workflows'
import { Hono } from 'hono'
import { getRequestLocale } from '@mina/i18n/server'

import { apiValidator } from '../../lib/http/validation'
import { requireAuthActor } from '../accounts/auth-middleware'
import type { AccountsService } from '../accounts/accounts.service'
import type { AccessAuthorizer } from '../collaboration/access-authorizer'
import type { WorkflowsService } from './workflows.service'

export const createWorkflowRunsRoutes = (
  workflowsService: WorkflowsService,
  accountsService: AccountsService,
  accessAuthorizer: AccessAuthorizer,
): Hono =>
  new Hono()
    .get('/:runId', apiValidator('param', WorkflowRunParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { runId } = c.req.valid('param')
      const facts = await workflowsService.getRunAccessFacts(runId)
      await accessAuthorizer.resolveWorkflowAccess(actor.userId, facts.workflowId)
      const run = await workflowsService.getRun(runId, getRequestLocale(c))
      return c.json({ item: run })
    })
    .post('/:runId/cancel', apiValidator('param', WorkflowRunParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { runId } = c.req.valid('param')
      const facts = await workflowsService.getRunAccessFacts(runId)
      await accessAuthorizer.requireWorkflowRole(actor.userId, facts.workflowId, 'editor')
      await workflowsService.cancelRun(runId)
      return c.json(CancelWorkflowRunResponseSchema.parse({ success: true }))
    })
