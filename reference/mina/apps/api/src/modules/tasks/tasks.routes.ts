import {
  CancelTaskResponseSchema,
  CreateTaskSchema,
  EstimateTaskCostSchema,
  TaskCostEstimateResponseSchema,
  TaskListQuerySchema,
  TaskListResponseSchema,
  TaskParamsSchema,
  TaskResourceListResponseSchema,
} from '@mina/contracts/modules/tasks'
import { TaskModelCatalogResponseSchema } from '@mina/contracts/modules/tasks/model-catalog'
import { Hono } from 'hono'
import { getRequestLocale } from '@mina/i18n/server'

import { apiValidator } from '../../lib/http/validation'
import { getRequestClientContext } from '../../lib/http/request-client'
import { requireAuthActor } from '../accounts/auth-middleware'
import type { AccountsService } from '../accounts/accounts.service'
import type { CollaborationResourceAccess } from '../collaboration/resource-access'
import type { OperationGuard } from '../security/operation-guard'
import type { TaskModelCatalogService } from './models/model-catalog.service'
import type { TasksService } from './tasks.service'

export const createTasksRoutes = (
  tasksService: TasksService,
  modelCatalogService: TaskModelCatalogService,
  accountsService: AccountsService,
  resourceAccess: CollaborationResourceAccess,
  operationGuard?: OperationGuard,
): Hono =>
  new Hono()
    .get('/models', async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(TaskModelCatalogResponseSchema.parse({
        items: await modelCatalogService.listDescriptors(actor.accountId),
      }))
    })
    .post('/estimate', apiValidator('json', EstimateTaskCostSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(TaskCostEstimateResponseSchema.parse({
        item: await tasksService.estimateTaskCost(c.req.valid('json'), actor.accountId),
      }))
    })
    .get('/', apiValidator('query', TaskListQuerySchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(TaskListResponseSchema.parse(
        await tasksService.listTasksLocalized(actor.accountId, getRequestLocale(c), c.req.valid('query')),
      ))
    })
    .post('/', apiValidator('json', CreateTaskSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const payload = c.req.valid('json')
      await operationGuard?.assertActorAllowed({
        actorAccountId: actor.accountId,
        action: 'task_create',
        client: getRequestClientContext(c),
      })
      return c.json(
        {
          item: await tasksService.createTask({
            accountId: actor.accountId,
            config: payload.config,
          }),
        },
        201,
      )
    })
    .get('/:id', apiValidator('param', TaskParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { id } = c.req.valid('param')
      const accountId = await resourceAccess.resolveTaskReadAccount(actor, id)
      return c.json({ item: await tasksService.getTaskForAccountLocalized(accountId, id, getRequestLocale(c)) })
    })
    .get('/:id/resources', apiValidator('param', TaskParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { id } = c.req.valid('param')
      const accountId = await resourceAccess.resolveTaskReadAccount(actor, id)
      return c.json(TaskResourceListResponseSchema.parse({ items: await tasksService.listTaskResourcesForAccount(accountId, id) }))
    })
    .post('/:id/cancel', apiValidator('param', TaskParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { id } = c.req.valid('param')
      const accountId = await resourceAccess.resolveTaskEditAccount(actor, id)
      await tasksService.cancelTask(accountId, id)
      return c.json(CancelTaskResponseSchema.parse({ success: true }))
    })
