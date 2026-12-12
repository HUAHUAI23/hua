import {
  AddWorkflowToProjectSchema,
  CreateProjectFromWorkflowsSchema,
  CreateProjectSchema,
  DeleteProjectResponseSchema,
  ProjectParamsSchema,
  ProjectWorkflowParamsSchema,
  ProjectsOverviewResponseSchema,
  ProjectResponseSchema,
  RemoveWorkflowFromProjectResponseSchema,
  UpdateProjectSchema,
} from '@mina/contracts/modules/projects'
import { Hono } from 'hono'

import { apiValidator } from '../../lib/http/validation'
import { requireAuthActor } from '../accounts/auth-middleware'
import type { AccountsService } from '../accounts/accounts.service'
import type { AccessAuthorizer } from '../collaboration/access-authorizer'
import type { ProjectsService } from './projects.service'

export const createProjectsRoutes = (
  projectsService: ProjectsService,
  accountsService: AccountsService,
  accessAuthorizer: AccessAuthorizer,
): Hono =>
  new Hono()
    .get('/overview', async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(ProjectsOverviewResponseSchema.parse(await projectsService.listOverview(actor.userId, actor.accountId)))
    })
    .post('/', apiValidator('json', CreateProjectSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const payload = c.req.valid('json')
      return c.json(ProjectResponseSchema.parse({ item: await projectsService.createProject(actor.accountId, payload) }), 201)
    })
    .post('/from-workflows', apiValidator('json', CreateProjectFromWorkflowsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const payload = c.req.valid('json')
      return c.json(
        ProjectResponseSchema.parse({ item: await projectsService.createProjectFromWorkflows(actor.accountId, payload) }),
        201,
      )
    })
    .get('/:id', apiValidator('param', ProjectParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { id } = c.req.valid('param')
      const grant = await accessAuthorizer.resolveProjectAccess(actor.userId, id)
      return c.json(ProjectResponseSchema.parse({ item: await projectsService.getProject(grant.ownerAccountId, id) }))
    })
    .patch(
      '/:id',
      apiValidator('param', ProjectParamsSchema),
      apiValidator('json', UpdateProjectSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id } = c.req.valid('param')
        const payload = c.req.valid('json')
        const grant = await accessAuthorizer.requireProjectRole(actor.userId, id, 'owner')
        return c.json(ProjectResponseSchema.parse({ item: await projectsService.updateProject(grant.ownerAccountId, id, payload) }))
      },
    )
    .delete('/:id', apiValidator('param', ProjectParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { id } = c.req.valid('param')
      const grant = await accessAuthorizer.requireProjectRole(actor.userId, id, 'owner')
      await projectsService.deleteProject(grant.ownerAccountId, id)
      return c.json(DeleteProjectResponseSchema.parse({ success: true }))
    })
    .post(
      '/:id/workflows',
      apiValidator('param', ProjectParamsSchema),
      apiValidator('json', AddWorkflowToProjectSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id } = c.req.valid('param')
        const payload = c.req.valid('json')
        // Moving a canvas into a project requires owning both resources.
        const grant = await accessAuthorizer.requireProjectRole(actor.userId, id, 'owner')
        await accessAuthorizer.requireWorkflowRole(actor.userId, payload.workflowId, 'owner')
        return c.json(ProjectResponseSchema.parse({ item: await projectsService.addWorkflow(grant.ownerAccountId, id, payload.workflowId) }))
      },
    )
    .delete('/:id/workflows/:workflowId', apiValidator('param', ProjectWorkflowParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { id, workflowId } = c.req.valid('param')
      const grant = await accessAuthorizer.requireProjectRole(actor.userId, id, 'owner')
      await projectsService.removeWorkflow(grant.ownerAccountId, id, workflowId)
      return c.json(RemoveWorkflowFromProjectResponseSchema.parse({ success: true }))
    })
