import { expect, test } from 'bun:test'

import { applyWorkflowCanvasNodeSelectionChanges } from './canvas-selection-actions'

const nodeOrder = ['node_a', 'node_b', 'node_c']

test('applies a single node selection in canvas order', () => {
  expect(applyWorkflowCanvasNodeSelectionChanges([], [
    { id: 'node_b', selected: true, type: 'select' },
  ], nodeOrder)).toEqual(['node_b'])
})

test('merges additive selections and keeps canvas order', () => {
  expect(applyWorkflowCanvasNodeSelectionChanges(['node_c'], [
    { id: 'node_a', selected: true, type: 'select' },
  ], nodeOrder)).toEqual(['node_a', 'node_c'])
})

test('removes deselected nodes', () => {
  expect(applyWorkflowCanvasNodeSelectionChanges(['node_a', 'node_b'], [
    { id: 'node_a', selected: false, type: 'select' },
  ], nodeOrder)).toEqual(['node_b'])
})

test('applies repeated selection changes idempotently', () => {
  const changes = [
    { id: 'node_b', selected: true, type: 'select' as const },
    { id: 'node_b', selected: true, type: 'select' as const },
  ]
  const selected = applyWorkflowCanvasNodeSelectionChanges(['node_b'], changes, nodeOrder)

  expect(selected).toEqual(['node_b'])
  expect(applyWorkflowCanvasNodeSelectionChanges(selected, changes, nodeOrder)).toEqual(['node_b'])
})

test('drops selections that are outside the active canvas order', () => {
  expect(applyWorkflowCanvasNodeSelectionChanges(['hidden_node'], [
    { id: 'node_a', selected: true, type: 'select' },
  ], nodeOrder)).toEqual(['node_a'])
})
