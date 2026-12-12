import { expect, test } from 'bun:test'

import type { WorkflowFlowEdge } from '../domain/flow-types'
import { selectionTouchesEdges } from './use-edge-focus'

const edge = (id: string, source: string, target: string, extra: Partial<WorkflowFlowEdge> = {}) =>
  ({ id, source, target, ...extra }) as WorkflowFlowEdge

test('the canvas focuses edges only while the selection has some of its own', () => {
  const edges = [edge('a-b', 'a', 'b'), edge('c-d', 'c', 'd', { hidden: true })]
  expect(selectionTouchesEdges(edges, [])).toBe(false)
  expect(selectionTouchesEdges(edges, ['b'])).toBe(true)
  expect(selectionTouchesEdges(edges, ['e'])).toBe(false)
  // An edge inside a collapsed group is not on screen to stand out.
  expect(selectionTouchesEdges(edges, ['c'])).toBe(false)
  expect(selectionTouchesEdges([edge('a-b', 'a', 'b', { selected: true })], [])).toBe(true)
})
