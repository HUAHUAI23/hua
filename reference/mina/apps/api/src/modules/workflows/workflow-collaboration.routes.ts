import { upgradeWebSocket } from 'hono/bun'
import { Hono } from 'hono'
import type { WorkflowSummary } from '@mina/contracts/modules/workflows'

import { HttpError } from '../../lib/http/http-error'
import { requireAllowedWebSocketOrigin } from '../../lib/http/websocket-origin'
import { requireBrowserWebSocketAuthActor } from '../accounts/auth-middleware'
import type { AccountsService } from '../accounts/accounts.service'
import type { AccessAuthorizer } from '../collaboration/access-authorizer'
import type { WorkflowYjsRoomService } from './collaboration/workflow-yjs-room.service'
import type { WorkflowsService } from './workflows.service'

export const createWorkflowCollaborationRoutes = (
  workflowsService: WorkflowsService,
  accountsService: AccountsService,
  accessAuthorizer: AccessAuthorizer,
  workflowYjsRoomService: WorkflowYjsRoomService,
): Hono =>
  new Hono()
    .get('/:id/collab/snapshot', async (c) => {
      const actor = await requireBrowserWebSocketAuthActor(c, accountsService)
      const workflowId = c.req.param('id')
      const grant = await accessAuthorizer.resolveWorkflowAccess(actor.userId, workflowId)
      const workflow = await workflowsService.getWorkflow(workflowId, grant.ownerAccountId)
      return c.json({ item: await workflowYjsRoomService.snapshotForWorkflow(workflow) })
    })
    .get(
      '/:id/collab/:room',
      async (c, next) => {
        requireAllowedWebSocketOrigin(c)
        await next()
      },
      upgradeWebSocket((c) => {
        const workflowId = c.req.param('id') ?? ''
        const room = c.req.param('room') ?? ''
        let cleanup: (() => void) | undefined
        let connectedWorkflow: WorkflowSummary | undefined
        let connection: Parameters<WorkflowYjsRoomService['connect']>[0]['connection'] | undefined
        let connectionReady: Promise<void> | undefined
        let closed = false
        // Viewers connect read-only; the role is resolved once per connection.
        let canWrite = false

        return {
          onMessage: async (event, ws) => {
            try {
              await connectionReady
              if (closed) return
              if (room !== workflowId) {
                ws.close(1008, 'Workflow collaboration room mismatch.')
                return
              }
              if (!connectedWorkflow || !connection) {
                ws.close(1008, 'Workflow collaboration access denied.')
                return
              }
              await workflowYjsRoomService.handleMessage({
                connection,
                message: event.data,
                workflow: connectedWorkflow,
                canWrite,
              })
            } catch (error) {
              if (error instanceof HttpError && error.status === 401) {
                ws.close(1008, 'Workflow collaboration access denied.')
                return
              }
              ws.close(1011, 'Workflow collaboration message failed.')
            }
          },
          onOpen: (_event, ws) => {
            // Hono creates a new WSContext for each event. Use one stable
            // connection identity for awareness ownership and disconnect cleanup.
            connection = ws
            connectionReady = (async () => {
              try {
                const actor = await requireBrowserWebSocketAuthActor(c, accountsService)
                if (room !== workflowId) {
                  ws.close(1008, 'Workflow collaboration room mismatch.')
                  return
                }
                const grant = await accessAuthorizer.resolveWorkflowAccess(actor.userId, workflowId)
                connectedWorkflow = await workflowsService.getWorkflow(workflowId, grant.ownerAccountId)
                canWrite = grant.role !== 'viewer'
                if (closed) return
                cleanup = await workflowYjsRoomService.connect({
                  connection: ws,
                  workflow: connectedWorkflow,
                })
                if (closed) cleanup()
              } catch {
                ws.close(1008, 'Workflow collaboration access denied.')
              }
            })()
            return connectionReady
          },
          onClose: () => {
            closed = true
            cleanup?.()
          },
        }
      }),
    )
