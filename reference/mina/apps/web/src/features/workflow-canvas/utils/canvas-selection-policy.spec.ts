import { expect, test } from 'bun:test'
import type { WorkflowFlowNode } from '../domain/flow-types'
import {
  createFlowSelectionRect,
  filterFlowElementsForDeletion,
  getSelectedFlowNodesBounds,
  resolveNodeIdsInFlowSelectionRect,
  visibleFlowNodeIds,
} from './canvas-selection-policy'

const nodes = [
  {
    data: { nodeId: 'root', nodeType: 'text', textPreview: '', title: 'Root' },
    id: 'root',
    position: { x: 40, y: 40 },
    type: 'text',
    width: 220,
  },
  {
    data: { nodeId: 'group', nodeType: 'node_group', title: 'Group' },
    height: 320,
    id: 'group',
    position: { x: 300, y: 300 },
    type: 'node_group',
    width: 520,
  },
  {
    data: { nodeId: 'child', nodeType: 'text', textPreview: '', title: 'Child' },
    id: 'child',
    parentId: 'group',
    position: { x: 50, y: 60 },
    type: 'text',
    width: 220,
  },
] satisfies WorkflowFlowNode[]

test('selection rect respects root and contained group scopes', () => {
  const wideRect = createFlowSelectionRect({ x: 0, y: 0 }, { x: 900, y: 900 })

  const rootSelection = resolveNodeIdsInFlowSelectionRect(nodes, { scope: 'root' }, wideRect)
  expect(rootSelection).not.toContain('child')
  expect(rootSelection).toContain('root')
  expect(rootSelection).toContain('group')

  const groupSelection = resolveNodeIdsInFlowSelectionRect(
    nodes,
    { scope: 'node_group', scopeNodeId: 'group' },
    createFlowSelectionRect({ x: 320, y: 320 }, { x: 790, y: 590 }),
  )
  expect(groupSelection).toEqual(['child'])
})

test('selection rect escalates from a group to root scope after crossing its bounds', () => {
  const selection = resolveNodeIdsInFlowSelectionRect(
    nodes,
    { scope: 'node_group', scopeNodeId: 'group' },
    createFlowSelectionRect({ x: 400, y: 400 }, { x: 900, y: 700 }),
  )

  expect(selection).toContain('group')
  expect(selection).not.toContain('child')
})

test('selection bounds use visual frames and skip parent child mixed selections', () => {
  const staleMediaWidthBounds = getSelectedFlowNodesBounds([
    {
      data: { aspectRatio: '1.3356164383561644', mediaView: undefined, nodeId: 'image_a', nodeType: 'image_generation', title: 'Image A' },
      id: 'image_a',
      position: { x: 0, y: 0 },
      type: 'image_generation',
      width: 240,
    },
    {
      data: { aspectRatio: '1.3356164383561644', mediaView: undefined, nodeId: 'image_b', nodeType: 'image_generation', title: 'Image B' },
      id: 'image_b',
      position: { x: 460, y: 0 },
      type: 'image_generation',
      width: 240,
    },
  ] satisfies WorkflowFlowNode[], ['image_a', 'image_b'])
  expect(staleMediaWidthBounds?.right).toBe(850)
  expect(getSelectedFlowNodesBounds(nodes, ['group', 'child'])).toBeUndefined()
})

test('selection candidates and bounds exclude hidden nodes', () => {
  const hiddenNodes = nodes.map((node) => node.id === 'root' ? { ...node, hidden: true } : node)
  const selection = resolveNodeIdsInFlowSelectionRect(
    hiddenNodes,
    { scope: 'root' },
    createFlowSelectionRect({ x: 0, y: 0 }, { x: 900, y: 900 }),
  )
  expect(selection).not.toContain('root')
  expect(getSelectedFlowNodesBounds(hiddenNodes, ['root', 'group'])).toBeUndefined()
})

test('focus deletion keeps hidden nodes and cross-boundary edges out of the delete set', () => {
  const hiddenNodes = nodes.map((node) => node.id === 'root' ? { ...node, hidden: true } : node)
  const edges = [
    { id: 'inside', source: 'group', target: 'child' },
    { id: 'cross', source: 'root', target: 'group', hidden: true },
  ]
  const filtered = filterFlowElementsForDeletion(hiddenNodes, edges)
  expect(visibleFlowNodeIds(hiddenNodes)).toEqual(['group', 'child'])
  expect(filtered.nodes.map((node) => node.id)).toEqual(['group', 'child'])
  expect(filtered.edges.map((edge) => edge.id)).toEqual(['inside', 'cross'])
  expect(filterFlowElementsForDeletion(hiddenNodes, edges, false)).toEqual({ nodes: hiddenNodes, edges })
})

test('deletion protects document references and managed section groups', () => {
  const protectedNodes = [
    {
      data: {
        docType: 'episode_script',
        documentId: 'doc_1',
        nodeId: 'document_ref_doc_1',
        nodeType: 'document_ref',
        title: 'Script',
        version: 1,
      },
      id: 'document_ref_doc_1',
      position: { x: 0, y: 0 },
      type: 'document_ref',
    },
    {
      data: {
        nodeId: 'section',
        nodeType: 'node_group',
        section: { episodeId: 'ep_1', kind: 'episode_assets' },
        title: 'Assets',
      },
      id: 'section',
      position: { x: 300, y: 0 },
      type: 'node_group',
    },
    {
      data: { nodeId: 'child', nodeType: 'text', textPreview: '', title: 'Child' },
      id: 'child',
      parentId: 'section',
      position: { x: 30, y: 60 },
      type: 'text',
    },
  ] satisfies WorkflowFlowNode[]
  const edges = [
    { id: 'document-to-child', source: 'document_ref_doc_1', target: 'child' },
    { id: 'section-to-child', source: 'section', target: 'child' },
  ]

  const filtered = filterFlowElementsForDeletion(protectedNodes, edges, false)

  expect(filtered.nodes.map((node) => node.id)).toEqual(['child'])
  expect(filtered.edges.map((edge) => edge.id)).toEqual(['document-to-child', 'section-to-child'])
})
