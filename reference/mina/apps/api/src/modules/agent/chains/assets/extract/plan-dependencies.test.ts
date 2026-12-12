import { describe, expect, test } from 'bun:test'
import type { PlanItem } from '@mina/contracts/modules/agent/plan-graph'
import { blockMissingPlanDependencies } from './plan-dependencies'

const image = (key: string, dependency?: string, status: PlanItem['status'] = 'planned'): PlanItem => ({
  key: `item_${key}`, title: key, status,
  identity: { kind: 'asset_variant', variantId: key },
  nodes: [{
    key: `node_${key}`, nodeType: 'image_generation', title: key, prompt: key, promptMentions: [],
    taskDraft: { kind: 'image_generation', provider: 'test', model: 'image', prompt: key, params: {} },
    assetBinding: { storyAssetId: `asset_${key}`, refKey: key, variantId: key },
    mediaSlots: dependency ? [{ key: 'reference', slot: 'inputImages', order: 0, required: true,
      source: { type: 'plan_node_output', nodeKey: `node_${dependency}` } }] : [],
  }],
  edges: [], report: { adjustments: [], blockedRefs: [], issues: [] },
})

describe('asset image plan dependencies', () => {
  test('keeps a valid source dependency when its target appears later in fan-out order', () => {
    const result = blockMissingPlanDependencies([
      { item: image('derived', 'base'), sourceText: 'derived' },
      { item: image('base'), sourceText: 'base' },
    ])
    expect(result.map(entry => entry.item.status)).toEqual(['planned', 'planned'])
    expect(result[0]?.item.report.issues).toEqual([])
  })

  test('marks only the consumer failed when its source did not produce a runnable plan item', () => {
    const result = blockMissingPlanDependencies([
      { item: image('derived', 'base'), sourceText: 'derived' },
      { item: image('base', undefined, 'failed'), sourceText: 'base' },
    ])
    expect(result[0]?.item).toMatchObject({ status: 'failed', report: { issues: [{ code: 'variant_source_plan_missing', params: { sourceNodeKey: 'node_base' } }] } })
    expect(result[1]?.item.status).toBe('failed')
  })

  test('propagates a missing dependency through the graph without losing generated prompts', () => {
    const result = blockMissingPlanDependencies(['a', 'b', 'c'].map((key, index) => ({ item: image(key, ['b', 'missing', undefined][index]) })))
    expect(result.map(entry => entry.item.status)).toEqual(['failed', 'failed', 'planned'])
    expect(result[0]?.item.nodes[0]?.prompt).toBe('a')
  })

  test('rejects cyclic sources and their consumers while keeping independent images runnable', () => {
    const result = blockMissingPlanDependencies([{ item: image('a', 'b') }, { item: image('b', 'a') }, { item: image('c', 'a') }, { item: image('d') }])
    expect(result.map(entry => entry.item.status)).toEqual(['failed', 'failed', 'failed', 'planned'])
  })

  test('resolves a transitive dependency from the complete graph, regardless of fan-out order', () => {
    const result = blockMissingPlanDependencies([
      { item: image('a', 'b') },
      { item: image('b', 'c') },
      { item: image('c') },
    ])
    expect(result.map(entry => entry.item.status)).toEqual(['planned', 'planned', 'planned'])
  })

  test('resolves a source owned by a multi-node item at node level', () => {
    const owner = image('owner')
    const extra = { ...owner.nodes[0]!, key: 'node_owner_detail', title: 'detail' }
    owner.nodes = [owner.nodes[0]!, extra]
    const result = blockMissingPlanDependencies([
      { item: image('derived', 'owner_detail') },
      { item: owner },
    ])
    expect(result.map(entry => entry.item.status)).toEqual(['planned', 'planned'])
  })
})
