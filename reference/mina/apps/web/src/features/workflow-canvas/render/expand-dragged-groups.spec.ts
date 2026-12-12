import { expect, test } from 'bun:test'
import { createWorkflowCanvasNode } from '../domain/canvas-node-types'
import { getAbsoluteWorkflowNodePosition } from '../domain/canvas-node-geometry'
import { toFlowNode } from '../react-flow/flow-adapters'
import { captureDragSessionFrames, createNodeDragSession, diffNodeFrames } from './drag-session'
import { expandDraggedGroups } from './expand-dragged-groups'

const fixture = () => [
  { ...createWorkflowCanvasNode('node_group', 0), id: 'section', position: { x: 100, y: 100 }, width: 650, height: 500 },
  { ...createWorkflowCanvasNode('flow_group', 0), id: 'flow', parentId: 'section', position: { x: 32, y: 64 }, width: 550, height: 350 },
  { ...createWorkflowCanvasNode('text', 0), id: 'dragged', parentId: 'flow', position: { x: 32, y: 64 }, width: 120, height: 80 },
  { ...createWorkflowCanvasNode('text', 0), id: 'sibling', parentId: 'flow', position: { x: 300, y: 100 }, width: 120, height: 80 },
].map(toFlowNode)

for (const position of [{ x: -150, y: -120 }, { x: 600, y: 500 }]) {
  test(`dragging to ${position.x}, ${position.y} expands both ancestors and retains sibling absolute position`, () => {
    const before = fixture()
    const beforeMap = new Map(before.map((node) => [node.id, node]))
    const moved = before.map((node) => node.id === 'dragged' ? { ...node, position } : node)
    const expanded = expandDraggedGroups(moved, ['dragged'])
    const map = new Map(expanded.map((node) => [node.id, node]))
    expect(map.get('section')!.width).toBeGreaterThan(beforeMap.get('section')!.width!)
    expect(map.get('flow')!.height).toBeGreaterThan(beforeMap.get('flow')!.height!)
    expect(getAbsoluteWorkflowNodePosition(map.get('sibling')!, map))
      .toEqual(getAbsoluteWorkflowNodePosition(beforeMap.get('sibling')!, beforeMap))
    const beforeDragged = getAbsoluteWorkflowNodePosition(beforeMap.get('dragged')!, beforeMap)
    expect(getAbsoluteWorkflowNodePosition(map.get('dragged')!, map)).toEqual({
      x: beforeDragged.x + position.x - 32, y: beforeDragged.y + position.y - 64,
    })
    const session = createNodeDragSession([beforeMap.get('dragged')!])
    captureDragSessionFrames(session, Object.fromEntries(beforeMap), Object.fromEntries(map))
    expect(session.nodeIds).toContain('section')
    expect(session.nodeIds).toContain('flow')
    if (position.x < 0) expect(session.nodeIds).toContain('sibling')
    expect(diffNodeFrames(session.baseline, session.latest).length).toBeGreaterThanOrEqual(3)
    expect(expandDraggedGroups(expanded, ['dragged'])).toBe(expanded)
  })
}

test('dragging inside the padded group leaves existing frames untouched', () => {
  const nodes = fixture()
  expect(expandDraggedGroups(nodes, ['dragged'])).toBe(nodes)
})
