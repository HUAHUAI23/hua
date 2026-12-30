import { describe, expect, test } from 'bun:test'
import type { TaskCostEstimate } from '@mina/contracts/modules/tasks'
import { assertGenerationAuthorized, generationAuthorization } from '../../lib/generation-authorization'
import { executionIdentity, quotePreparedRun } from './prepared-run'
import type { CreateRunWithSnapshotInput } from './repositories/workflow-run.repository'

const price: TaskCostEstimate = { provider: 'dev', model: 'dev-image', taskKind: 'image_generation',
  billingMetric: 'image', billingMode: 'platform_credit', usageAmount: 1, currency: 'credit', unitPrice: 1, estimatedCost: 1 }
const snapshot = (prompt = 'draft', x = 0): CreateRunWithSnapshotInput => {
  const at = new Date().toISOString()
  const ids = ['a', 'b']
  return {
    run: { id: 'run', workflowId: 'w', accountId: 'owner', workflowVersion: 3,
      selectedNodeId: 'group', runMode: 'isolated_node', status: 'running', startedAt: at, createdAt: at, updatedAt: at },
    dependencies: [{ nodeId: 'b', dependsOnNodeId: 'a', workflowRunId: 'run' }],
    executableNodeIds: ids, snapshotEdges: [],
    snapshotNodes: ids.map(id => ({ id, type: 'image_generation', position: { x, y: 80 }, parentId: 'group',
      data: { nodeType: 'image_generation', title: id, config: { task: {
        kind: 'image_generation', provider: 'dev', model: 'dev-image', prompt, params: {},
      } } } })),
  }
}

describe('prepared generation', () => {
  test('A08: geometry, title and run ids are immaterial but prompts, review, dependency and membership matter', () => {
    const input = snapshot()
    const identity = executionIdentity(input, false)
    const moved = snapshot('draft', 300)
    moved.run.id = 'other'
    moved.snapshotNodes[0]!.data.title = 'moved'
    expect(executionIdentity(moved, false)).toBe(identity)
    expect(executionIdentity(snapshot('revised'), false)).not.toBe(identity)
    expect(executionIdentity(input, true)).not.toBe(identity)
    expect(executionIdentity({ ...input, dependencies: [] }, false)).not.toBe(identity)
    expect(executionIdentity({ ...input, executableNodeIds: ['a'] }, false)).not.toBe(identity)
  })

  test('A10: price every member and reject missing prices without treating BYOK as a free fallback', async () => {
    const charges = [price, { ...price, billingMode: 'byok' as const, estimatedCost: 0 }]
    const quoted = await quotePreparedRun(snapshot(), { estimateTaskCost: async (_input, account) => {
      expect(account).toBe('owner')
      return charges.shift()!
    } }, true)
    expect(quoted.nodes).toMatchObject({ a: { credits: 1, billingMode: 'platform_credit' }, b: { credits: 0, billingMode: 'byok' } })
    let count = 0
    await expect(quotePreparedRun(snapshot(), { estimateTaskCost: async () => ({ ...price, estimatedCost: ++count > 1 ? NaN : 1 }) }, false))
      .rejects.toMatchObject({ code: 'GENERATION_PRICE_UNAVAILABLE' })
  })

  test('A10: amount ceilings, identity and payer are checked independently at task creation', () => {
    const auth = generationAuthorization(price, false)
    expect(generationAuthorization({ ...price, estimatedCost: 0 }, false).credits).toBe(0)
    expect(generationAuthorization({ ...price, estimatedCost: 1e-9 }, false).credits).toBe(0.000001)
    expect(() => assertGenerationAuthorized(auth, { ...price, estimatedCost: 0.8 })).not.toThrow()
    for (const patch of [{ estimatedCost: 1.000001 }, { model: 'other' }, { usageAmount: 2 },
      { billingMode: 'byok' as const, estimatedCost: 0 }]) {
      expect(() => assertGenerationAuthorized(auth, { ...price, ...patch })).toThrow()
    }
  })
})
