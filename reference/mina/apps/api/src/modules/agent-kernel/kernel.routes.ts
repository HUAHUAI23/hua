import {
  AgentExecutionPlanQuerySchema, AgentExecutionPlanPageSchema, AgentCatalogResponseSchema, AgentCreateResponseSchema, AgentDirectActionResponseSchema, AgentDirectActionSchema, AgentDirectEstimateResponseSchema, AgentDirectEstimateSchema, AgentGatePageSchema, AgentGateParamsSchema, AgentJobPageSchema, AgentSendResponseSchema, AgentSessionRecordsQuerySchema, AgentSessionListResponseSchema, AgentSessionParamsSchema,
  AgentSessionResponseSchema, AgentUnknownCallParamsSchema, AgentWorkspaceParamsSchema, AgentWorkspaceViewResponseSchema, CreateAgentSessionSchema, ListAgentSessionsQuerySchema, ResolveAgentGateSchema, ResolveAgentUnknownSchema, SendAgentMessageSchema,
  StopAgentSessionSchema, UpdateAgentSessionSchema,
} from '@mina/contracts/modules/agent-kernel'
import { getRequestLocale } from '@mina/i18n/server'
import type { Context } from 'hono'
import { Hono } from 'hono'

import { getRequestClientContext } from '../../lib/http/request-client'
import { apiValidator } from '../../lib/http/validation'
import type { AccountsService } from '../accounts/accounts.service'
import type { AuthActor } from '../accounts/auth-context'
import { requireAuthActor } from '../accounts/auth-middleware'
import type { OperationGuard } from '../security/operation-guard'
import type { AgentKernel } from './agent-kernel'

export interface AgentKernelRouteDeps {
  accounts: AccountsService
  kernel: Pick<AgentKernel, 'sessions' | 'gates' | 'actions'>
  operationGuard?: Pick<OperationGuard, 'assertActorAllowed'>
}

/**
 * Agent sessions over HTTP (docs/design/agent-plaza). A session belongs to the actor's own
 * account and is never shared, so no collaboration grant is consulted. Message history, the
 * thread socket, retry and trace stay on `/api/chat/threads/:id`.
 */
export const createAgentKernelRoutes = (deps: AgentKernelRouteDeps): Hono => {
  const actorOf = (c: Context): Promise<AuthActor> => requireAuthActor(c, deps.accounts)
  // The conversation runtime checks billing once it knows the paying pool; here only the actor's standing is checked.
  const assertModelAllowed = async (c: Context, actor: AuthActor) => deps.operationGuard?.assertActorAllowed({
    action: 'chat_assistant', actorAccountId: actor.accountId, billableAccountId: actor.accountId, client: getRequestClientContext(c),
  })
  const { sessions, gates, actions } = deps.kernel

  return new Hono()
    .get('/', async c => {
      await actorOf(c)
      return c.json(AgentCatalogResponseSchema.parse({ items: sessions.catalog() }))
    })
    .get('/sessions', apiValidator('query', ListAgentSessionsQuerySchema), async c => {
      const actor = await actorOf(c)
      return c.json(AgentSessionListResponseSchema.parse(await sessions.list(actor.accountId, c.req.valid('query'))))
    })
    .post('/sessions', apiValidator('json', CreateAgentSessionSchema), async c => {
      const actor = await actorOf(c)
      await assertModelAllowed(c, actor)
      const created = await sessions.create({ accountId: actor.accountId, userId: actor.userId }, c.req.valid('json'), getRequestLocale(c))
      return c.json(AgentCreateResponseSchema.parse(created), 201)
    })
    .get('/sessions/:sessionId', apiValidator('param', AgentSessionParamsSchema), async c => {
      const actor = await actorOf(c)
      return c.json(AgentSessionResponseSchema.parse({ session: await sessions.get(actor.accountId, c.req.valid('param').sessionId) }))
    })
    .patch('/sessions/:sessionId', apiValidator('param', AgentSessionParamsSchema), apiValidator('json', UpdateAgentSessionSchema), async c => {
      const actor = await actorOf(c)
      const input = c.req.valid('json')
      if (input.mode === 'task' || input.resume || input.paused === false || input.workGoal !== undefined) await assertModelAllowed(c, actor)
      return c.json(AgentSessionResponseSchema.parse({ session: await sessions.update(actor.accountId, c.req.valid('param').sessionId, input) }))
    })
    .delete('/sessions/:sessionId', apiValidator('param', AgentSessionParamsSchema), async c => {
      const actor = await actorOf(c)
      await sessions.remove(actor.accountId, c.req.valid('param').sessionId)
      return c.json({ ok: true })
    })
    .get('/sessions/:sessionId/gates', apiValidator('param', AgentSessionParamsSchema), apiValidator('query', AgentSessionRecordsQuerySchema), async c => {
      const actor = await actorOf(c)
      return c.json(AgentGatePageSchema.parse(await sessions.gatePage(actor.accountId, c.req.valid('param').sessionId, c.req.valid('query'))))
    })
    .get('/sessions/:sessionId/jobs', apiValidator('param', AgentSessionParamsSchema), apiValidator('query', AgentSessionRecordsQuerySchema), async c => {
      const actor = await actorOf(c)
      return c.json(AgentJobPageSchema.parse(await sessions.jobPage(actor.accountId, c.req.valid('param').sessionId, c.req.valid('query'))))
    })
    .get('/sessions/:sessionId/workspaces/:pack', apiValidator('param', AgentWorkspaceParamsSchema), async c => {
      const actor = await actorOf(c)
      const { sessionId, pack } = c.req.valid('param')
      return c.json(AgentWorkspaceViewResponseSchema.parse({ view: await sessions.workspaceView(actor.accountId, sessionId, pack) }))
    })
    .post('/sessions/:sessionId/messages', apiValidator('param', AgentSessionParamsSchema), apiValidator('json', SendAgentMessageSchema), async c => {
      const actor = await actorOf(c)
      await assertModelAllowed(c, actor)
      return c.json(AgentSendResponseSchema.parse(await sessions.send(actor.accountId, c.req.valid('param').sessionId, c.req.valid('json'), getRequestLocale(c))), 201)
    })
    .post('/sessions/:sessionId/stop', apiValidator('param', AgentSessionParamsSchema), apiValidator('json', StopAgentSessionSchema), async c => {
      const actor = await actorOf(c)
      return c.json(AgentSessionResponseSchema.parse({ session: await sessions.stop(actor.accountId, c.req.valid('param').sessionId, c.req.valid('json')) }))
    })
    .post('/sessions/:sessionId/unknown-calls/:callId/resolve', apiValidator('param', AgentUnknownCallParamsSchema), apiValidator('json', ResolveAgentUnknownSchema), async c => {
      const actor = await actorOf(c)
      const { sessionId, callId } = c.req.valid('param')
      const input = c.req.valid('json')
      // Either resolution can release the reconciliation fence and enqueue another model turn.
      await assertModelAllowed(c, actor)
      return c.json(AgentSessionResponseSchema.parse({ session: await sessions.reconcileUnknown(actor.accountId, actor.userId, sessionId, callId, input) }))
    })
    .get('/sessions/:sessionId/plans/:planId', apiValidator('param', AgentSessionParamsSchema.extend({ planId: AgentSessionParamsSchema.shape.sessionId })),
      apiValidator('query', AgentExecutionPlanQuerySchema), async c => {
        const actor = await actorOf(c)
        const { sessionId, planId } = c.req.valid('param')
        const { offset, limit } = c.req.valid('query')
        return c.json(AgentExecutionPlanPageSchema.parse(await actions.page(actor.accountId, actor.userId, sessionId, planId, offset, limit)))
      })
    .post('/sessions/:sessionId/actions/estimate', apiValidator('param', AgentSessionParamsSchema), apiValidator('json', AgentDirectEstimateSchema), async c => {
      const actor = await actorOf(c)
      return c.json(AgentDirectEstimateResponseSchema.parse(await actions.estimate(actor.accountId, c.req.valid('param').sessionId, c.req.valid('json'), actor.userId)))
    })
    .post('/sessions/:sessionId/actions', apiValidator('param', AgentSessionParamsSchema), apiValidator('json', AgentDirectActionSchema), async c => {
      const actor = await actorOf(c)
      const { sessionId } = c.req.valid('param')
      // A direct action starts work, possibly paid work: the same standing check as approving it.
      await assertModelAllowed(c, actor)
      const result = await actions.run(actor.accountId, sessionId, c.req.valid('json'), actor.userId)
      return c.json(AgentDirectActionResponseSchema.parse({ result, session: await sessions.get(actor.accountId, sessionId) }))
    })
    .post('/sessions/:sessionId/gates/:gateId/resolve', apiValidator('param', AgentGateParamsSchema), apiValidator('json', ResolveAgentGateSchema), async c => {
      const actor = await actorOf(c)
      const { sessionId, gateId } = c.req.valid('param')
      const input = c.req.valid('json')
      // Approving starts work, possibly paid work; the same standing check as sending a message applies.
      if (input.decision === 'approve') await assertModelAllowed(c, actor)
      await gates.resolve(actor.accountId, actor.userId, sessionId, gateId, input)
      return c.json(AgentSessionResponseSchema.parse({ session: await sessions.get(actor.accountId, sessionId) }))
    })
}
