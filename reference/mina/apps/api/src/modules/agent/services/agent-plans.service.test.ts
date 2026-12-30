import { describe, expect, test } from 'bun:test'

import { buildCreateAgentPlanInput } from '../../../test/builders/agent/agent-plan-builder'
import { FakeAgentPlansRepository } from '../../../test/doubles/agent/fake-agent-plans.repository'
import { AgentPlansService } from './agent-plans.service'

describe('AgentPlansService', () => {
  test('default plan persistence remains idempotent unless replacement is explicitly requested', async () => {
    const repository = new FakeAgentPlansRepository()
    const service = new AgentPlansService(repository)
    const item = { key: 'shot-1', title: 'Shot 1', status: 'failed' as const, nodes: [], edges: [],
      report: { adjustments: [], blockedRefs: [], issues: [] } }
    const input = { accountId: 'account_test', assistantRunId: 'run', chainKey: 'production.storyboard_to_video' as const,
      sourceText: 'original', status: 'failed' as const, graph: { items: [item] }, items: [{ item, sourceText: 'original' }] }
    const first = await service.createCompiledPlan(input)
    expect(await service.createCompiledPlan({ ...input, sourceText: 'changed' })).toEqual(first)
    const updated = await service.createCompiledPlan({ ...input, sourceText: 'changed', refreshExisting: true })
    expect(updated.id).toBe(first.id)
    expect(updated.sourceText).toBe('changed')
    expect(repository.plansForTest).toHaveLength(1)
  })
  test('recovers plan debug by referenced plan id only within the current thread', async () => {
    const repository = new FakeAgentPlansRepository()
    const service = new AgentPlansService(repository)
    await repository.createPlan(buildCreateAgentPlanInput({
      id: 'plan_current_thread',
      threadId: 'thread_current',
      timestamp: '2026-01-01T00:00:00.000Z',
    }))
    await repository.createPlan(buildCreateAgentPlanInput({
      id: 'plan_other_thread',
      threadId: 'thread_other',
      timestamp: '2026-01-01T00:00:01.000Z',
    }))

    const debug = await service.listPlanDebugByAssistantMessage({
      accountId: 'account_test',
      assistantMessageId: 'message_without_plan_link',
      planIds: ['plan_current_thread', 'plan_other_thread'],
      threadId: 'thread_current',
    })

    expect(debug.map((plan) => plan.id)).toEqual(['plan_current_thread'])
  })
})

test('asset recovery persists the same plan and stored model responses and checks ownership first', async () => {
  const repository = new FakeAgentPlansRepository()
  const item = { key: 'asset', title: 'Asset', status: 'failed' as const, nodes: [], edges: [], report: { adjustments: [], blockedRefs: [], issues: [] } }
  const plan = await repository.createPlan(buildCreateAgentPlanInput({ chainKey: 'assets.extract', status: 'failed', planGraph: { items: [item] },
    items: [{ id: 'stored', itemIndex: 0, title: 'Asset', status: 'failed', sourceText: 'source', generatedText: 'saved-model-response' }] }))
  let calls = 0
  const service = new AgentPlansService(repository, async () => { calls += 1; return { graph: { items: [{ ...item, status: 'planned' }] }, assetVariantRepairs: [] } })
  await expect(service.recompileAssets('other-account', plan.id)).rejects.toThrow('not found')
  expect(calls).toBe(0)
  const recovered = await service.recompileAssets(plan.accountId, plan.id)
  expect(recovered.id).toBe(plan.id)
  expect(recovered.status).toBe('planned')
  expect(recovered.items[0]!.generatedText).toBe('saved-model-response')
  expect(repository.plansForTest).toHaveLength(1)
})

test('a standalone edit or supplementary plan never displaces an unfinished batch', async () => {
  const service = new AgentPlansService(new FakeAgentPlansRepository())
  const scope = { accountId: 'account_test', workflowId: 'workflow_test', chainKey: 'assets.extract' as const }
  for (const purpose of ['batch', 'edit', 'supplement'] as const) {
    const item = { key: purpose, title: purpose, status: 'failed' as const, nodes: [], edges: [],
      identity: { kind: 'asset_variant' as const, variantId: 'v1', ...(purpose === 'supplement' ? { renderKey: 'profile' } : {}) },
      report: { adjustments: purpose === 'edit' ? [{ code: 'image_planned' as const, params: { reason: 'explicit_edit' } }] : [], blockedRefs: [], issues: [] } }
    await service.createCompiledPlan({ ...scope, assistantRunId: purpose, sourceText: purpose, status: 'failed',
      graph: { imagePurpose: purpose, items: [item] }, items: [{ item, sourceText: purpose }] })
  }
  for (const imagePurpose of ['batch', 'edit', 'supplement'] as const) {
    expect((await service.findLatestPlan({ ...scope, imagePurpose }))?.assistantRunId).toBe(imagePurpose)
  }
})
