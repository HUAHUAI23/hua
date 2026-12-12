import { describe, expect, test } from 'bun:test'

import { MEDIA_GENERATION_NODE_FRAME } from './canvas-node-types'
import { ITEM_HEADER_Y, ITEM_PADDING_BOTTOM, ITEM_PADDING_X, ITEM_ROW_GAP, layoutPlanItemNodes } from './plan-item-layout'

const node = (key: string) => ({ key })

describe('layoutPlanItemNodes', () => {
  test('mixed portrait and landscape inputs have real-size spacing and a centered output', () => {
    const layout = layoutPlanItemNodes({
      edges: [{ fromNodeKey: 'portrait', toNodeKey: 'video' }, { fromNodeKey: 'wide', toNodeKey: 'video' }],
      nodes: [{ key: 'portrait', width: 390, height: 693 }, { key: 'wide', width: 390, height: 219 }, { key: 'video', width: 390, height: 219 }],
    })
    expect(layout.positions[1]!.y - (layout.positions[0]!.y + 693)).toBeGreaterThanOrEqual(160)
    expect(layout.positions[2]!.x - (layout.positions[0]!.x + 390)).toBeGreaterThanOrEqual(220)
    expect(layout.height).toBeGreaterThan(layout.positions[1]!.y + 219)
    expect(layout.positions[2]!.y + 219 / 2).toBe(ITEM_HEADER_Y + (693 + ITEM_ROW_GAP + 219) / 2)
  })
  test('an item with no edges is a row of alternatives', () => {
    const layout = layoutPlanItemNodes({
      edges: [],
      nodes: [node('a'), node('b'), node('c')],
    })
    expect(layout.positions.map((position) => position.y)).toEqual([ITEM_HEADER_Y, ITEM_HEADER_Y, ITEM_HEADER_Y])
    expect(layout.positions[0]?.x).toBe(ITEM_PADDING_X)
    expect(layout.positions[1]?.x).toBeGreaterThan(layout.positions[0]?.x ?? 0)
    expect(layout.height).toBe(ITEM_HEADER_Y + MEDIA_GENERATION_NODE_FRAME.height + ITEM_PADDING_BOTTOM)
  })

  test('a wired item becomes columns, so every edge crosses exactly one', () => {
    const layout = layoutPlanItemNodes({
      edges: [
        { fromNodeKey: 'ref-1', toNodeKey: 'video' },
        { fromNodeKey: 'ref-2', toNodeKey: 'video' },
        { fromNodeKey: 'frame', toNodeKey: 'video' },
      ],
      nodes: [node('frame'), node('ref-1'), node('ref-2'), node('video')],
    })
    const [frame, ref1, ref2, video] = layout.positions
    // Producers share the input column; the node they feed is one right.
    expect(frame?.x).toBe(ITEM_PADDING_X)
    expect(ref1?.x).toBe(ITEM_PADDING_X)
    expect(ref2?.x).toBe(ITEM_PADDING_X)
    expect(video?.x).toBeGreaterThan(ITEM_PADDING_X)
    expect(new Set([frame?.y, ref1?.y, ref2?.y]).size).toBe(3)
    // The single output is centred against the stack that feeds it.
    const inputSpan = (ref2?.y ?? 0) - (frame?.y ?? 0)
    expect(video?.y ?? 0).toBe((frame?.y ?? 0) + inputSpan / 2)
    // Two columns, not four: the group stays close to a screen's shape.
    expect(layout.width).toBeLessThan(MEDIA_GENERATION_NODE_FRAME.width * 3)
  })

  test('a chain lands one node per column', () => {
    const layout = layoutPlanItemNodes({
      edges: [
        { fromNodeKey: 'a', toNodeKey: 'b' },
        { fromNodeKey: 'b', toNodeKey: 'c' },
      ],
      nodes: [node('a'), node('b'), node('c')],
    })
    const xs = layout.positions.map((position) => position.x)
    expect(new Set(xs).size).toBe(3)
    expect(xs[0]).toBeLessThan(xs[1] ?? 0)
    expect(xs[1]).toBeLessThan(xs[2] ?? 0)
    expect(layout.positions.every((position) => position.y === ITEM_HEADER_Y)).toBe(true)
  })

  test('a cycle settles instead of hanging', () => {
    const layout = layoutPlanItemNodes({
      edges: [
        { fromNodeKey: 'a', toNodeKey: 'b' },
        { fromNodeKey: 'b', toNodeKey: 'a' },
      ],
      nodes: [node('a'), node('b')],
    })
    expect(layout.positions).toHaveLength(2)
  })
})
