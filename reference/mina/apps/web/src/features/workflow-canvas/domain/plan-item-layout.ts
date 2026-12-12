import { MEDIA_GENERATION_NODE_FRAME } from './canvas-node-types'

export const ITEM_PADDING_X = 32
export const ITEM_HEADER_Y = 64
export const ITEM_PADDING_BOTTOM = 32
export const ITEM_COLUMN_GAP = 240
export const ITEM_ROW_GAP = 176

export interface PlanItemLayoutInput {
  edges: readonly { fromNodeKey: string; toNodeKey: string }[]
  nodes: readonly { key: string; width?: number; height?: number }[]
}

export interface PlanItemLayout {
  height: number
  /** One position per input node, in the order they were given. */
  positions: Array<{ x: number; y: number }>
  width: number
}

/**
 * How far each node sits from the item's inputs. A node's depth is one
 * past its deepest producer, which is exactly the column it belongs in:
 * an edge then always crosses one column to the right, never doubles
 * back, and never runs the length of the group.
 *
 * The iteration cap makes a malformed cycle settle instead of hanging;
 * a compiled plan is a DAG, but nothing here should depend on that.
 */
const nodeDepths = (input: PlanItemLayoutInput): Map<string, number> => {
  const depths = new Map(input.nodes.map((node) => [node.key, 0]))
  for (let pass = 0; pass < input.nodes.length; pass += 1) {
    let changed = false
    for (const edge of input.edges) {
      const from = depths.get(edge.fromNodeKey)
      const to = depths.get(edge.toNodeKey)
      if (from === undefined || to === undefined || to > from) {
        continue
      }
      depths.set(edge.toNodeKey, from + 1)
      changed = true
    }
    if (!changed) {
      break
    }
  }
  return depths
}

/**
 * Where an item's nodes sit inside their group.
 *
 * An item with no edges is a set of alternatives — an asset's variants,
 * say — and reads best as a row. An item with edges is a small
 * pipeline, and reads as one: producers on the left, the node they feed
 * on the right, each column centred against the tallest so the wiring
 * stays short and horizontal.
 */
export const layoutPlanItemNodes = (input: PlanItemLayoutInput): PlanItemLayout => {
  const sizes = input.nodes.map((node) => ({
    height: node.height ?? MEDIA_GENERATION_NODE_FRAME.height,
    width: node.width ?? MEDIA_GENERATION_NODE_FRAME.width,
  }))
  const depths = input.edges.length > 0
    ? nodeDepths(input)
    : new Map(input.nodes.map((node, index) => [node.key, index]))
  const byDepth = new Map<number, number[]>()
  input.nodes.forEach((node, index) => {
    const depth = depths.get(node.key) ?? 0
    byDepth.set(depth, [...(byDepth.get(depth) ?? []), index])
  })
  const filled = [...byDepth.entries()]
    .sort(([left], [right]) => left - right)
    .map(([, indexes]) => indexes)
  const columnHeight = (column: number[]): number =>
    column.reduce((total, index) => total + sizes[index]!.height, 0) + Math.max(0, column.length - 1) * ITEM_ROW_GAP
  const tallest = Math.max(0, ...filled.map(columnHeight))

  const positions: Array<{ x: number; y: number }> = input.nodes.map(() => ({ x: 0, y: 0 }))
  let x = ITEM_PADDING_X
  filled.forEach((column) => {
    let y = ITEM_HEADER_Y + (tallest - columnHeight(column)) / 2
    column.forEach((nodeIndex) => {
      positions[nodeIndex] = {
        x,
        y,
      }
      y += sizes[nodeIndex]!.height + ITEM_ROW_GAP
    })
    x += Math.max(...column.map((index) => sizes[index]!.width)) + ITEM_COLUMN_GAP
  })

  return {
    height: ITEM_HEADER_Y + tallest + ITEM_PADDING_BOTTOM,
    positions,
    width: filled.length > 0 ? x - ITEM_COLUMN_GAP + ITEM_PADDING_X : ITEM_PADDING_X * 2,
  }
}
