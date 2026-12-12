import {
  CreateWorkflowRunSchema,
  CreateWorkflowSchema,
  DeleteWorkflowResponseSchema,
  UpdateWorkflowSchema,
  WorkflowNodeTaskHistoryQuerySchema,
  WorkflowRunListQuerySchema,
  WorkflowRunListResponseSchema,
  WorkflowNodeTaskHistoryResponseSchema,
  WorkflowParamsSchema,
  WorkflowMediaGalleryManifestSchema,
  WorkflowMediaGalleryExportRequestSchema,
} from '@mina/contracts/modules/workflows'
import { Hono } from 'hono'
import { getRequestLocale } from '@mina/i18n/server'

import { apiValidator } from '../../lib/http/validation'
import { HttpError } from '../../lib/http/http-error'
import { getRequestClientContext } from '../../lib/http/request-client'
import { requireAuthActor } from '../accounts/auth-middleware'
import type { AccountsService } from '../accounts/accounts.service'
import type { AccessAuthorizer } from '../collaboration/access-authorizer'
import type { OperationGuard } from '../security/operation-guard'
import type { WorkflowsService } from './workflows.service'
import type { EpisodeExportService } from '../series/episode-export.service'

const invalidMediaExportRequest = (): HttpError => new HttpError(400, 'VALIDATION_FAILED', {
  fallbackMessage: 'The media export request is invalid.',
  messageKey: 'api_error_validation_failed',
})

export const createWorkflowsRoutes = (
  workflowsService: WorkflowsService,
  accountsService: AccountsService,
  accessAuthorizer: AccessAuthorizer,
  operationGuard?: OperationGuard,
  episodeExportService?: EpisodeExportService,
): Hono =>
  new Hono()
    .get('/', async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json({ items: await workflowsService.listWorkflows(actor.accountId) })
    })
    .post('/', apiValidator('json', CreateWorkflowSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const payload = c.req.valid('json')
      return c.json({ item: await workflowsService.createWorkflow(payload, actor.accountId) }, 201)
    })
    .get('/:id', apiValidator('param', WorkflowParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { id } = c.req.valid('param')
      const grant = await accessAuthorizer.resolveWorkflowAccess(actor.userId, id)
      const [item, nodeRuntime] = await Promise.all([
        workflowsService.getWorkflow(id, grant.ownerAccountId),
        workflowsService.listNodeRuntime(id, grant.ownerAccountId),
      ])
      return c.json({ item, nodeRuntime: await workflowsService.withPinnedInputDigests(nodeRuntime, item.nodes), viewerRole: grant.role })
    })
    .patch(
      '/:id',
      apiValidator('param', WorkflowParamsSchema),
      apiValidator('json', UpdateWorkflowSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id } = c.req.valid('param')
        const payload = c.req.valid('json')
        const grant = await accessAuthorizer.requireWorkflowRole(actor.userId, id, 'owner')
        return c.json({ item: await workflowsService.updateWorkflow(id, payload, grant.ownerAccountId) })
      },
    )
    .delete('/:id', apiValidator('param', WorkflowParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { id } = c.req.valid('param')
      const grant = await accessAuthorizer.requireWorkflowRole(actor.userId, id, 'owner')
      await workflowsService.deleteWorkflow(id, grant.ownerAccountId)
      return c.json(DeleteWorkflowResponseSchema.parse({ success: true }))
    })
    .get('/:id/nodes/:nodeId/tasks', apiValidator('query', WorkflowNodeTaskHistoryQuerySchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const id = c.req.param('id')
      const nodeId = c.req.param('nodeId')
      const grant = await accessAuthorizer.resolveWorkflowAccess(actor.userId, id)
      return c.json(
        WorkflowNodeTaskHistoryResponseSchema.parse(
          await workflowsService.getNodeTasks(id, nodeId, grant.ownerAccountId, c.req.valid('query'), getRequestLocale(c)),
        ),
      )
    })
    .get('/:id/media-gallery/manifest', apiValidator('param', WorkflowParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { id } = c.req.valid('param')
      const grant = await accessAuthorizer.resolveWorkflowAccess(actor.userId, id)
      return c.json(WorkflowMediaGalleryManifestSchema.parse(await workflowsService.getMediaGalleryManifest(id, grant.ownerAccountId)))
    })
    .post('/:id/media-gallery/export', apiValidator('param', WorkflowParamsSchema), async (c) => {
      if (!episodeExportService) throw new HttpError(503, 'SERVICE_UNAVAILABLE', {
        fallbackMessage: 'Workflow media export is unavailable.',
      })
      const actor = await requireAuthActor(c, accountsService)
      const { id } = c.req.valid('param')
      const grant = await accessAuthorizer.requireWorkflowRole(actor.userId, id, 'viewer')
      const contentType = c.req.header('content-type') ?? ''
      let request: unknown
      if (contentType.includes('application/json')) {
        try { request = await c.req.json() } catch { request = undefined }
      } else {
        const form = await c.req.parseBody()
        const payload = form.request
        try {
          request = JSON.parse(typeof payload === 'string' ? payload : '')
        } catch {
          throw invalidMediaExportRequest()
        }
      }
      const parsed = WorkflowMediaGalleryExportRequestSchema.safeParse(request)
      if (!parsed.success) {
        throw invalidMediaExportRequest()
      }
      const items = await workflowsService.resolveMediaGalleryExportItems(id, grant.ownerAccountId, parsed.data)
      const body = await episodeExportService.createZip({
        accountId: grant.ownerAccountId,
        actor,
        request: { items: items.map(({ filename, mediaObjectId }) => ({ filename, mediaObjectId })) },
      })
      return new Response(body, {
        headers: {
          'Content-Disposition': `attachment; filename="canvas-${id}.zip"`,
          'Content-Type': 'application/zip',
          'Cache-Control': 'private, no-store',
        },
      })
    })
    .post(
      '/:id/runs',
      apiValidator('param', WorkflowParamsSchema),
      apiValidator('json', CreateWorkflowRunSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id } = c.req.valid('param')
        const payload = c.req.valid('json')
        const grant = await accessAuthorizer.requireWorkflowRole(actor.userId, id, 'editor')
        await operationGuard?.assertActorAllowed({
          action: 'task_create',
          actorAccountId: actor.accountId,
          billableAccountId: grant.ownerAccountId,
          client: getRequestClientContext(c),
        })
        const run = await workflowsService.createRun(id, payload, grant.ownerAccountId, getRequestLocale(c))
        return c.json({ item: run }, 201)
      },
    )
    .get(
      '/:id/runs',
      apiValidator('param', WorkflowParamsSchema),
      apiValidator('query', WorkflowRunListQuerySchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id } = c.req.valid('param')
        const grant = await accessAuthorizer.resolveWorkflowAccess(actor.userId, id)
        return c.json(WorkflowRunListResponseSchema.parse(
          await workflowsService.listRuns(id, grant.ownerAccountId, c.req.valid('query'), getRequestLocale(c)),
        ))
      },
    )
