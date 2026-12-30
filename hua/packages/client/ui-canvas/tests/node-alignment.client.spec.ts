import { describe, expect, it } from 'vitest'
import { newNodeId } from '@hua/ids'
import type { Card } from '../src/client/mirror.ts'
import { alignSelectionPositions, canAlignSelection } from '../src/client/node-alignment.ts'

function makeCard(input: {
  id?: ReturnType<typeof newNodeId>
  nodeType?: Card['data']['nodeType']
  parentId?: ReturnType<typeof newNodeId>
  x: number
  y: number
  width: number
  height: number
}): Card {
  const id = input.id ?? newNodeId()
  return {
    id,
    type: input.nodeType ?? 'image_generation',
    position: { x: input.x, y: input.y },
    width: input.width,
    height: input.height,
    measured: { width: input.width, height: input.height },
    selected: true,
    data: {
      nodeId: id,
      nodeType: input.nodeType ?? 'image_generation',
      title: id,
      ...(input.parentId ? { parentId: input.parentId } : {}),
    },
  }
}

describe('node-alignment', () => {
  it('aligns selected cards along horizontal and vertical edges and centers', () => {
    const a = makeCard({ x: 100, y: 80, width: 200, height: 100 })
    const b = makeCard({ x: 380, y: 220, width: 100, height: 200 })
    const all = [a, b]

    expect(canAlignSelection(all, all)).toBe(true)
    expect(alignSelectionPositions([a], all, 'left')).toEqual([])
    expect(alignSelectionPositions(all, all, 'left')).toEqual([{ id: b.id, x: 100, y: 220 }])
    expect(alignSelectionPositions(all, all, 'right')).toEqual([{ id: a.id, x: 280, y: 80 }])
    expect(alignSelectionPositions(all, all, 'centerX')).toEqual([
      { id: a.id, x: 190, y: 80 },
      { id: b.id, x: 240, y: 220 },
    ])
    expect(alignSelectionPositions(all, all, 'top')).toEqual([{ id: b.id, x: 380, y: 80 }])
    expect(alignSelectionPositions(all, all, 'bottom')).toEqual([{ id: a.id, x: 100, y: 320 }])
    expect(alignSelectionPositions(all, all, 'centerY')).toEqual([
      { id: a.id, x: 100, y: 200 },
      { id: b.id, x: 380, y: 150 },
    ])
  })

  it('distributes overlapping or spread cards without overlap and shifts group descendants rigidly', () => {
    const groupId = newNodeId()
    const childId = newNodeId()
    const group = makeCard({ id: groupId, nodeType: 'node_group', x: 120, y: 100, width: 300, height: 200 })
    const child = makeCard({ id: childId, parentId: groupId, x: 150, y: 140, width: 180, height: 120 })
    const note = makeCard({ nodeType: 'text', x: 140, y: 110, width: 200, height: 120 })
    const all = [group, child, note]

    // Selecting only a group and its own child counts as 1 outermost unit, not 2 independent cards.
    expect(canAlignSelection([group, child], all)).toBe(false)
    expect(canAlignSelection(all, all)).toBe(true)

    const distributed = alignSelectionPositions(all, all, 'distributeX')
    // note center (240) < group center (270), so note stays at x=140 and group shifts right to 140+200+24=364 (dx=+244).
    expect(distributed).toEqual([
      { id: group.id, x: 364, y: 100 },
      { id: child.id, x: 394, y: 140 },
    ])
  })
})
