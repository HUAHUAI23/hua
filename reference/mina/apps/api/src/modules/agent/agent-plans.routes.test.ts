import { describe, expect, test } from 'bun:test'
import { AuthResponseSchema } from '@mina/contracts/modules/accounts'
import { AgentPlanResponseSchema, type PlanGraph } from '@mina/contracts/modules/agent/plan-graph'

import { createTestApp } from '../../test/app'
import { buildCreateAgentPlanInput } from '../../test/builders/agent/agent-plan-builder'

const register = async (app: ReturnType<typeof createTestApp>, label = 'agent-plans') => {
  const response = await app.request('/api/auth/register', {
    body: JSON.stringify({
      email: `${label}-${crypto.randomUUID()}@example.com`,
      password: 'correct horse battery staple',
      username: `${label.replaceAll('-', '_')}_${crypto.randomUUID().slice(0, 8)}`,
    }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
  expect(response.status).toBe(201)
  return AuthResponseSchema.parse(await response.json())
}

const authHeaders = (token: string): Record<string, string> => ({
  Authorization: `Bearer ${token}`,
})

const graph: PlanGraph = {
  items: [
    {
      edges: [],
      key: 'shot-1',
      nodes: [],
      report: {
        adjustments: [],
        blockedRefs: [],
        issues: [],
      },
      status: 'planned',
      title: 'Shot 1',
    },
  ],
}

describe('agent plan routes', () => {
  test('reads a persisted plan for the authenticated account', async () => {
    const app = createTestApp()
    const auth = await register(app)
    const actor = await app.accountsService.getActorForSessionToken(auth.session.token)
    const created = await app.agentPlansRepository.createPlan(buildCreateAgentPlanInput({
      accountId: actor.accountId,
      id: 'agent_plan_route_1',
      planGraph: graph,
      status: 'planned',
    }))

    const response = await app.request(`/api/agent/plans/${created.id}`, {
      headers: authHeaders(auth.session.token),
    })

    expect(response.status).toBe(200)
    const payload = AgentPlanResponseSchema.parse(await response.json())
    expect(payload.item).toMatchObject({
      accountId: actor.accountId,
      id: created.id,
      planGraph: graph,
      status: 'planned',
    })
  })

  test('does not expose another account plan', async () => {
    const app = createTestApp()
    const owner = await register(app, 'agent-plan-owner')
    const other = await register(app, 'agent-plan-other')
    const ownerActor = await app.accountsService.getActorForSessionToken(owner.session.token)
    const created = await app.agentPlansRepository.createPlan(buildCreateAgentPlanInput({
      accountId: ownerActor.accountId,
      id: 'agent_plan_foreign',
      planGraph: graph,
    }))

    const response = await app.request(`/api/agent/plans/${created.id}`, {
      headers: authHeaders(other.session.token),
    })

    expect(response.status).toBe(404)
    expect((await response.json() as { error: { code: string } }).error.code).toBe('AGENT_PLAN_NOT_FOUND')
  })
})

test('asset recompilation requires authentication and ownership before any recovery', async () => {
  const app = createTestApp()
  const other = await register(app, 'asset-plan-other')
  const created = await app.agentPlansRepository.createPlan(buildCreateAgentPlanInput({ accountId: 'foreign-account',
    id: 'foreign-asset-plan', chainKey: 'assets.extract', planGraph: graph }))
  const path = `/api/agent/plans/${created.id}/recompile-assets`
  expect((await app.request(path, { method: 'POST' })).status).toBe(401)
  expect((await app.request(path, { method: 'POST', headers: authHeaders(other.session.token) })).status).toBe(404)
  expect(await app.agentPlansRepository.findPlanById({ accountId: 'foreign-account', planId: created.id })).toEqual(created)
})
