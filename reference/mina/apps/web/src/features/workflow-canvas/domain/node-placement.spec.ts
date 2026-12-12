import { expect, test } from 'bun:test'
import { createWorkflowCanvasNode } from './canvas-node-types'
import { createSectionGroupNode } from './canvas-sections'
import { getWorkflowNodeSize } from './canvas-node-geometry'
import { findFreeNodePosition, placeInsertedNode, separateSectionGroups } from './node-placement'

test('out-of-group insertion clamps into the focused group and avoids occupied space', () => {
  const section = createSectionGroupNode({ episodeId: 'ep', kind: 'episode_assets' }, 'Assets', 0)
  const child = { ...createWorkflowCanvasNode('text', 0), parentId: section.id, extent: 'parent' as const, position: { x: 32, y: 64 } }
  const next = placeInsertedNode(createWorkflowCanvasNode('text', 1), [section, child], {
    focusedSectionNodeId: section.id, position: { x: -10000, y: -10000 }, parentId: 'wrong-group',
  })
  expect(next.parentId).toBe(section.id)
  expect(next.position.x).toBeGreaterThan(child.position.x + getWorkflowNodeSize(child).width)
  expect(next.position.y).toBeGreaterThanOrEqual(64)
})

test('nested flow scope is retained only when it belongs to the focused section', () => {
  const section = createSectionGroupNode({ episodeId: 'ep', kind: 'episode_shots' }, 'Shots', 0)
  const flow = { ...createWorkflowCanvasNode('flow_group', 0), parentId: section.id, extent: 'parent' as const, position: { x: 32, y: 64 } }
  const node = placeInsertedNode(createWorkflowCanvasNode('text', 1), [section, flow], {
    focusedSectionNodeId: section.id, parentId: flow.id,
  })
  expect(node.parentId).toBe(flow.id)
  expect(node.position).toEqual({ x: 32, y: 64 })
})

test('separate production sections remain disjoint after one grows over the other', () => {
  const assets = createSectionGroupNode({ episodeId: 'ep', kind: 'episode_assets' }, 'Assets', 0)
  const shots = createSectionGroupNode({ episodeId: 'ep', kind: 'episode_shots' }, 'Shots', 1, [assets])
  expect(shots.position).not.toEqual(assets.position)
  const grown = { ...assets, width: 2500, height: 1600 }
  const [, moved] = separateSectionGroups([grown, shots])
  expect(moved!.position.x >= grown.position.x + grown.width ||
    moved!.position.y >= grown.position.y + grown.height).toBe(true)
  expect(shots.position).not.toEqual(moved!.position)
})

test('placement wraps around wide obstacles and permits oversized incoming groups', () => {
  const position = findFreeNodePosition({ width: 3000, height: 500 }, [
    { width: 4000, height: 800, position: { x: 0, y: 0 } },
    { width: 4000, height: 800, position: { x: 0, y: 950 } },
  ], { x: 32, y: 64 })
  expect(position.x).toBe(32)
  expect(position.y).toBeGreaterThan(1750)
})
