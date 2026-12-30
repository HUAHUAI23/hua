import { describe, expect, test } from 'bun:test'
import type { PlanItem } from '@mina/contracts/modules/agent/plan-graph'
import { planItemIdentityKey } from '@mina/contracts/modules/agent/plan-graph'
import { WorkflowCanvasNodeSchema } from '@mina/contracts/modules/canvas'
import { planProjectionElementId } from '@mina/contracts/modules/canvas/plan-projection'

import { validateCanvas } from '../workflows/validation'
import { projectAssetPlanItems } from './asset-plan-canvas-sync'

const taskDraft = { kind: 'image_generation' as const, provider: 'dev', model: 'dev-image', prompt: '', params: {} }
const item = (variantId: string, options: { dependsOn?: string; status?: PlanItem['status'] } = {}): PlanItem => ({
  key: `item_${variantId}`, title: variantId, status: options.status ?? 'planned', identity: { kind: 'asset_variant', variantId },
  nodes: [{
    key: `node_${variantId}`, nodeType: 'image_generation', title: `Image ${variantId}`, prompt: `prompt ${variantId}`, promptMentions: [], taskDraft,
    assetBinding: { storyAssetId: `asset_${variantId}`, refKey: 'char_1', variantId },
    mediaSlots: options.dependsOn ? [{ key: 'ref', slot: 'inputImages', order: 0, required: true, source: { type: 'plan_node_output', nodeKey: `node_${options.dependsOn}` } }] : [],
  }],
  edges: [], report: { adjustments: [], blockedRefs: [], issues: [] },
})
const input = (items: PlanItem[], extra: { itemKeys?: string[] } = {}) => ({ planId: 'plan_1', items, episodeId: 'ep_1', sectionTitle: 'Assets', ...extra })
const nodeId = (variantId: string) => planProjectionElementId('node', planItemIdentityKey({ kind: 'asset_variant', variantId }), 'item', `asset-${variantId}-0`)

describe('asset plan projection on the server', () => {
  test('repairs a misplaced asset without changing its output or task', () => {
    const first = projectAssetPlanItems({ nodes: [], edges: [] }, input([item('base')]))
    const original = first.nodes.find(node => node.id === nodeId('base'))!
    const nodes = [...first.nodes.map(node => node.id === original.id ? { ...node, parentId: 'shot' } : node),
      { id: 'shot', type: 'flow_group' as const, position: { x: 0, y: 0 }, data: { nodeType: 'flow_group' as const, title: 'Shot', config: {} } }]
    const repaired = projectAssetPlanItems({ nodes, edges: first.edges }, input([item('base')]))
    expect(repaired.repairedNodeIds).toEqual([original.id])
    expect(repaired.nodes.find(node => node.id === original.id)).toMatchObject({ parentId: first.sectionId, data: original.data })
    expect(projectAssetPlanItems(repaired, input([item('base')])).repairedNodeIds).toEqual([])
  })
  test('places every item in a new asset section with the ids the web client derives', () => {
    const result = projectAssetPlanItems({ nodes: [], edges: [] }, input([item('base'), item('rain', { dependsOn: 'base' })]))
    expect(result.sectionId).toBe('asset_section_ep_1')
    expect(result.nodeIds).toEqual([nodeId('base'), nodeId('rain')])
    expect(result.insertedNodeIds).toEqual(result.nodeIds)
    const section = result.nodes.find(node => node.id === result.sectionId)!
    expect(section.data).toMatchObject({ nodeType: 'node_group', config: { section: { kind: 'episode_assets', episodeId: 'ep_1' } } })
    const rain = result.nodes.find(node => node.id === nodeId('rain'))!
    expect(rain).toMatchObject({ parentId: result.sectionId, extent: 'parent', data: { nodeType: 'image_generation', title: 'Image rain',
      config: { task: { prompt: 'prompt rain' }, planItemRef: { planId: 'plan_1', identityKey: 'asset_variant:rain', storyAssetId: 'asset_rain' } } } })
    // The derived state reads the base image of the same run, and the edge mirrors that slot.
    const slot = rain.data.nodeType === 'image_generation' ? rain.data.mediaSlots?.inputImages?.[0] : undefined
    expect(slot?.source).toMatchObject({ type: 'node_output', nodeId: nodeId('base'), resolve: 'run_output' })
    expect(result.edges).toEqual([expect.objectContaining({ source: nodeId('base'), target: nodeId('rain'), type: 'media' })])
    for (const node of result.nodes) expect(WorkflowCanvasNodeSchema.safeParse(node).success).toBe(true)
    validateCanvas([...result.nodes.filter(node => !node.parentId), ...result.nodes.filter(node => node.parentId)], result.edges)
    // The section holds what was put in it.
    expect(section.width).toBeGreaterThanOrEqual(rain.position.x + 320)
    expect(section.height).toBeGreaterThanOrEqual(rain.position.y + 320)
  })

  test('projects a source before a dependent item even when the plan lists the dependent first', () => {
    const result = projectAssetPlanItems({ nodes: [], edges: [] }, input([item('rain', { dependsOn: 'base' }), item('base')]))
    expect(result.nodeIds).toEqual([nodeId('base'), nodeId('rain')])
    expect(result.skippedItemKeys).toEqual([])
    expect(result.edges).toEqual([expect.objectContaining({ source: nodeId('base'), target: nodeId('rain') })])
  })

  test('leaves a dependent item out when its source plan failed', () => {
    const result = projectAssetPlanItems({ nodes: [], edges: [] }, input([
      item('rain', { dependsOn: 'base' }), item('base', { status: 'failed' }), item('independent'),
    ]))
    expect(result.nodeIds).toEqual([nodeId('independent')])
    expect(result.skippedItemKeys).toEqual(['item_base', 'item_rain'])
    expect(result.nodes.some(node => node.id === nodeId('rain'))).toBe(false)
  })

  test('projects a transitive dependency in source-first order and skips only its broken branch', () => {
    const result = projectAssetPlanItems({ nodes: [], edges: [] }, input([
      item('a', { dependsOn: 'b' }), item('b', { dependsOn: 'c' }), item('c'), item('broken', { dependsOn: 'missing' }), item('independent'),
    ]))
    expect(result.nodeIds).toEqual([nodeId('c'), nodeId('b'), nodeId('a'), nodeId('independent')])
    expect(result.skippedItemKeys).toEqual(['item_broken'])
    expect(result.nodes.some(node => node.id === nodeId('a'))).toBe(true)
    expect(result.nodes.some(node => node.id === nodeId('broken'))).toBe(false)
  })

  test('is insert-only: a second projection changes nothing and reports the same nodes', () => {
    const first = projectAssetPlanItems({ nodes: [], edges: [] }, input([item('base')]))
    const edited = first.nodes.map(node => node.id === nodeId('base') ? { ...node, data: { ...node.data, title: 'Edited by a person' } } : node)
    const second = projectAssetPlanItems({ nodes: edited, edges: first.edges }, input([item('base'), item('night')]))
    expect(second.insertedNodeIds).toEqual([nodeId('night')])
    expect(second.nodeIds).toEqual([nodeId('base'), nodeId('night')])
    expect(second.nodes.find(node => node.id === nodeId('base'))?.data.title).toBe('Edited by a person')
    // The new image goes below what the section already holds.
    const base = second.nodes.find(node => node.id === nodeId('base'))!, night = second.nodes.find(node => node.id === nodeId('night'))!
    expect(night.position.y).toBeGreaterThan(base.position.y)
    expect(second.nodes.filter(node => node.data.nodeType === 'node_group')).toHaveLength(1)
  })

  test('a state named for refresh takes the plan\'s prompt again; its place and every other node stay', () => {
    const first = projectAssetPlanItems({ nodes: [], edges: [] }, input([item('base'), item('night')]))
    const moved = first.nodes.map(node => node.id === nodeId('base') ? { ...node, position: { x: 900, y: 700 } } : node)
    const revised = [item('base'), item('night')].map(entry => ({ ...entry, nodes: entry.nodes.map(node => ({ ...node, prompt: `${node.prompt}, blue coat`, title: `${node.title} v2` })) }))
    const second = projectAssetPlanItems({ nodes: moved, edges: first.edges }, { ...input(revised), planId: 'plan_2', refreshItemKeys: ['item_base', 'unknown'] })
    expect(second.refreshedNodeIds).toEqual([nodeId('base')])
    expect(second.insertedNodeIds).toEqual([])
    const base = second.nodes.find(node => node.id === nodeId('base'))!
    expect(base).toMatchObject({ position: { x: 900, y: 700 }, data: { title: 'Image base v2', config: { task: { prompt: 'prompt base, blue coat' }, planItemRef: { planId: 'plan_2', identityKey: 'asset_variant:base' } } } })
    // The state that was not named keeps the prompt it had.
    expect(second.nodes.find(node => node.id === nodeId('night'))).toMatchObject({ data: { title: 'Image night', config: { task: { prompt: 'prompt night' }, planItemRef: { planId: 'plan_1' } } } })
    for (const node of second.nodes) expect(WorkflowCanvasNodeSchema.safeParse(node).success).toBe(true)
  })

  test('a selected item brings the item it reads from, and failed or foreign items stay out', () => {
    const shot: PlanItem = { ...item('x'), key: 'shot_item', identity: { kind: 'shot', documentId: 'doc', shotId: 'sh_1' } }
    const result = projectAssetPlanItems({ nodes: [], edges: [] },
      input([item('base'), item('rain', { dependsOn: 'base' }), item('broken', { status: 'failed' }), shot], { itemKeys: ['item_rain'] }))
    expect(result.nodeIds).toEqual([nodeId('base'), nodeId('rain')])
  })
})

test('refresh replaces files and input edges together, retaining position and consumers', () => {
  const first = projectAssetPlanItems({ nodes: [], edges: [] }, input([item('a'), item('b', { dependsOn: 'a' }), item('c', { dependsOn: 'b' })]))
  const next = item('b')
  next.nodes[0]!.mediaSlots = [{ key: 'new', slot: 'inputImages', required: true, order: 0, source: { type: 'media_object', mediaObjectId: 'photo_B' } }]
  const second = projectAssetPlanItems(first, { ...input([next]), planId: 'new', refreshItemKeys: [next.key] })
  expect(second.edges.map(e => e.target)).toEqual([nodeId('c')])
  expect(second.nodes.find(n => n.id === nodeId('b'))).toMatchObject({
    position: first.nodes.find(n => n.id === nodeId('b'))!.position,
    data: { mediaSlots: { inputImages: [{ source: { mediaObjectId: 'photo_B' } }] }, config: { planItemRef: { planId: 'new' } } },
  })
  expect(projectAssetPlanItems(second, { ...input([item('a'), item('b', { dependsOn: 'a' })]), refreshItemKeys: ['item_b'] })
    .edges.filter(e => e.target === nodeId('b'))).toHaveLength(1)
})

test('execution refuses a modified input on a previously placed plan, opening the plan preserves it', () => {
  const input = { planId: 'p', items: [item('hero')], episodeId: 'ep', sectionTitle: 'Images' }
  const canvas = projectAssetPlanItems({ nodes: [], edges: [] }, input)
  const node = canvas.nodes.find(n => n.id === canvas.nodeIds[0])!
  if (node.data.nodeType !== 'image_generation') throw new Error('expected image')
  node.data.mediaSlots = { inputImages: [{ id: 'custom', slot: 'inputImages', order: 0, required: true,
    source: { type: 'media_object', mediaObjectId: 'custom' } }] }
  expect(projectAssetPlanItems(canvas, input).refreshedNodeIds).toEqual([])
  expect(() => projectAssetPlanItems(canvas, { ...input, executePlan: true })).toThrow('planned inputs changed')
})
