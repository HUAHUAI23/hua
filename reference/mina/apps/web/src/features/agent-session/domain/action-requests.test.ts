import { expect, test } from 'bun:test'
import type { AgentExecutionSummary } from '@mina/contracts/modules/agent-kernel'
import { ActionRequests, actionHash } from './action-requests'

const action = { tool: 'generate_shot_videos', args: { shots: ['a', 'b'] } }

test('A20: one click has one identity across double clicks, lost responses and matching session reloads', async () => {
  const ids = new ActionRequests('session')
  const [first, duplicate] = await Promise.all([ids.identify(action), ids.identify(action)])
  expect(first.clientRequestId).toBe(duplicate.clientRequestId)
  const plan: AgentExecutionSummary = {
    clientRequestId: first.clientRequestId, tool: action.tool, inputHash: await actionHash(action.args),
    planId: 'plan-1', planHash: 'a'.repeat(64), expiresAt: new Date().toISOString(), confirmationRequired: true,
    status: 'committed', accepted: 1, pending: 1, settled: 0, quote: { credits: 8, pricing: 'platform', automatic: 0, total: 2, overBudgetBy: 0 },
  }
  let posts = 0
  const submit = () => ids.once('submit', first, async () => { posts++; await Promise.resolve(); return 1 })
  expect(await Promise.all([submit(), submit()])).toEqual([1, 1])
  expect(posts).toBe(1)
  expect((await ids.identify(action)).clientRequestId).toBe(first.clientRequestId)
  const restored = await new ActionRequests('session').identify(action, [plan])
  expect(restored.clientRequestId).toBe(first.clientRequestId)
  expect(restored.executionPlan).toEqual({ planId: plan.planId, planHash: plan.planHash })
  for (const past of [{ ...plan, pending: 0, settled: 1 }, { ...plan, status: 'rejected' as const }, { ...plan, status: 'superseded' as const }]) {
    const redraw = await new ActionRequests('session').identify(action, [past])
    expect(redraw.clientRequestId).not.toBe(first.clientRequestId)
    expect(redraw.executionPlan).toBeUndefined()
  }
  const different = await ids.identify({ ...action, args: { shots: ['b', 'a'] } }, [plan])
  expect(different.clientRequestId).not.toBe(first.clientRequestId)
  const fresh = await ids.identify(action, [plan], true)
  expect(fresh.clientRequestId).not.toBe(first.clientRequestId)
  await ids.finished(first)
  expect((await ids.identify(action, [plan])).clientRequestId).toBe(fresh.clientRequestId)
})

test('A20: sorted field identity preserves array order and nested input semantics', async () => {
  expect(await actionHash({ a: 1, b: [{ c: 1, d: 2 }] })).toBe(await actionHash({ b: [{ d: 2, c: 1 }], a: 1 }))
  expect(await actionHash({ a: [1, 2] })).not.toBe(await actionHash({ a: [2, 1] }))
})
