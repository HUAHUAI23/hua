import { upgradeWebSocket } from 'hono/bun'
import { Hono } from 'hono'

import { requireAllowedWebSocketOrigin } from '../../lib/http/websocket-origin'
import { requireBrowserWebSocketAuthActor } from '../accounts/auth-middleware'
import type { AccountsService } from '../accounts/accounts.service'
import type { AccessAuthorizer } from '../collaboration/access-authorizer'
import type { WorkflowEventBus } from './workflow-event-bus'

export const createWorkflowEventsRoutes = (
  workflowEventBus: WorkflowEventBus,
  accessAuthorizer: AccessAuthorizer,
  accountsService: AccountsService,
): Hono =>
  new Hono().get(
    '/:id/events',
    async (c, next) => {
      requireAllowedWebSocketOrigin(c)
      const actor = await requireBrowserWebSocketAuthActor(c, accountsService)
      const workflowId = c.req.param('id')
      await accessAuthorizer.resolveWorkflowAccess(actor.userId, workflowId)
      await next()
    },
    upgradeWebSocket((c) => {
      const workflowId = c.req.param('id') ?? ''
      let unsubscribe: (() => void) | undefined

      return {
        onClose: () => {
          unsubscribe?.()
        },
        onOpen: (_event, ws) => {
          unsubscribe = workflowEventBus.subscribe(workflowId, (event) => {
            if (ws.readyState === 1) {
              ws.send(JSON.stringify(event))
            }
          })
        },
      }
    }),
  )
