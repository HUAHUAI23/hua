import { expect, test } from 'bun:test'
import type { CanvasSection, WorkflowCanvasEdge, WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import { canConvertWorkflowGroupNodeType } from '@mina/contracts/modules/canvas/group-conversion'

import { createWorkflowCanvasNode } from '../../domain/canvas-node-types'
import { createSectionGroupNode } from '../../domain/canvas-sections'
import { collectWorkflowCanvasGraphViolations } from '../../domain/canvas-graph-validation'
import { compileSelectionRunTargets } from '../../domain/selection-run-targets'
import { getFlowRenderSnapshot, useFlowRenderStore } from '../../render/flow-render-store'
import { findNearestFlowGroupId, getNodeMap } from '../../utils/flow-scope'
import { workflowYjsCommands } from './workflow-yjs-commands'
import { getWorkflowYjsRuntimeForWorkflow, registerWorkflowYjsRuntime, unregisterWorkflowYjsRuntime } from './workflow-yjs-store'
import { createWorkflowYDoc, importWorkflowSnapshotToYjs } from './yjs-document'
import { exportWorkflowYjsSnapshot } from './yjs-snapshot'

const sectionKinds: CanvasSection['kind'][] = ['episode_assets', 'episode_shots']

const inGroup = (node: WorkflowCanvasNode, id: string, parentId: string): WorkflowCanvasNode => ({
  ...node, id, parentId, extent: 'parent', position: { x: 32, y: 64 },
})

const checkSectionRunMode = (kind: CanvasSection['kind']): void => {
  const section = createSectionGroupNode({ episodeId: 'ep', kind }, 'Section', 0)
  const flow = inGroup(createWorkflowCanvasNode('flow_group', 0), 'flow', section.id)
  const source = inGroup(createWorkflowCanvasNode('image_generation', 0), 'source', flow.id)
  const target = inGroup(createWorkflowCanvasNode('image_generation', 1), 'target', flow.id)
  if (target.data.nodeType !== 'image_generation') throw new Error('Expected an image node')
  target.data.mediaSlots = { inputImages: [{
    id: 'slot-source', order: 0, required: true, slot: 'inputImages',
    source: { type: 'node_output', nodeId: source.id, resolve: 'run_output',
      selector: { resourceKind: 'image', role: 'generated_image', index: 0 } },
  }] }
  const sibling = inGroup(createWorkflowCanvasNode('image_generation', 2), 'sibling', section.id)
  const outside = { ...createWorkflowCanvasNode('text', 0), id: 'outside' }
  const edges: WorkflowCanvasEdge[] = [{
    id: 'edge-source-target', source: source.id, target: target.id, type: 'media',
    data: { connection: { kind: 'media_link', targetSlot: 'inputImages', targetSlotItemId: 'slot-source' } },
  }]
  const workflowId = `section_mode_${kind}`
  const y = createWorkflowYDoc()
  const fixture = { nodes: [section, flow, source, target, sibling, outside], edges }
  importWorkflowSnapshotToYjs(y, fixture)
  registerWorkflowYjsRuntime(workflowId, y, fixture)
  const context = () => ({ ...exportWorkflowYjsSnapshot(y), workflowId, focusedSectionNodeId: section.id })
  const assertVisible = () => {
    useFlowRenderStore.getState().hydrateFromDocument(context())
    const rendered = getFlowRenderSnapshot().flowNodesById
    for (const id of [flow.id, source.id, target.id, sibling.id]) expect(rendered[id]?.hidden).toBe(false)
    expect(rendered[outside.id]?.hidden).toBe(true)
  }
  try {
    const before = exportWorkflowYjsSnapshot(y)
    expect(canConvertWorkflowGroupNodeType(before.nodes, flow.id, 'node_group')).toBe(true)
    workflowYjsCommands.convertGroupNodeType(context(), flow.id, 'node_group')
    const converted = exportWorkflowYjsSnapshot(y)
    expect(collectWorkflowCanvasGraphViolations(converted.nodes, converted.edges)).toEqual([])
    const originalGroup = before.nodes.find((node) => node.id === flow.id)!
    expect(converted.nodes.find((node) => node.id === flow.id)).toEqual({
      ...originalGroup, type: 'node_group', data: { ...originalGroup.data, nodeType: 'node_group' },
    })
    const convertedTarget = converted.nodes.find((node) => node.id === target.id)!
    if (convertedTarget.data.nodeType !== 'image_generation') throw new Error('Expected an image node')
    expect(convertedTarget.data.mediaSlots?.inputImages?.[0]?.source).toEqual({
      type: 'node_output', nodeId: source.id, resolve: 'current_media',
    })
    expect(converted.edges).toEqual(before.edges)
    expect(converted.nodes.filter((node) => node.id !== flow.id && node.id !== target.id))
      .toEqual(before.nodes.filter((node) => node.id !== flow.id && node.id !== target.id))
    expect(findNearestFlowGroupId(target.id, getNodeMap(converted.nodes))).toBeUndefined()
    expect(compileSelectionRunTargets(converted.nodes, [flow.id])).toEqual([source.id, target.id])
    assertVisible()

    const undo = getWorkflowYjsRuntimeForWorkflow(workflowId)!.undo
    undo.undo()
    expect(exportWorkflowYjsSnapshot(y)).toEqual(before)
    assertVisible()
    undo.redo()
    expect(exportWorkflowYjsSnapshot(y)).toEqual(converted)

    expect(canConvertWorkflowGroupNodeType(converted.nodes, flow.id, 'flow_group')).toBe(true)
    workflowYjsCommands.convertGroupNodeType(context(), flow.id, 'flow_group')
    expect(exportWorkflowYjsSnapshot(y)).toEqual(before)
    expect(findNearestFlowGroupId(target.id, getNodeMap(context().nodes))).toBe(flow.id)
    assertVisible()
  } finally {
    unregisterWorkflowYjsRuntime(workflowId, y)
    y.ydoc.destroy()
    useFlowRenderStore.getState().hydrateFromDocument({ nodes: [], edges: [] })
  }
}

for (const kind of sectionKinds) {
  test(`${kind} keeps converted groups visible and restores their dependencies on undo and reconversion`, () => {
    checkSectionRunMode(kind)
  })
}

test('section commands create and attach ordinary groups without allowing ordinary group nesting', () => {
  const workflowId = 'section_manual_group_commands'
  const y = createWorkflowYDoc()
  const fixture = { nodes: [], edges: [] }
  registerWorkflowYjsRuntime(workflowId, y, fixture)
  const context = () => ({ ...exportWorkflowYjsSnapshot(y), workflowId })
  try {
    const sectionId = workflowYjsCommands.ensureSectionGroup(context(), { episodeId: 'ep', kind: 'episode_assets' }, 'Assets')
    const focused = () => ({ ...context(), focusedSectionNodeId: sectionId })
    const first = workflowYjsCommands.addNode(focused(), 'text')
    const second = workflowYjsCommands.addNode(focused(), 'text')
    const groupedId = workflowYjsCommands.groupGraphNodes(focused(), [first, second], 'node_group')!
    expect(groupedId).toBeDefined()
    const insertedId = workflowYjsCommands.addNode(focused(), 'node_group')
    const externalId = workflowYjsCommands.addNode(context(), 'node_group')
    expect(workflowYjsCommands.addNodesToGroup(context(), sectionId, [externalId])).toEqual([externalId])
    const snapshot = context()
    for (const id of [groupedId, insertedId, externalId]) {
      expect(snapshot.nodes.find((node) => node.id === id)?.parentId).toBe(sectionId)
    }
    expect(workflowYjsCommands.addNodesToGroup(context(), groupedId, [externalId])).toEqual([])
    expect(collectWorkflowCanvasGraphViolations(snapshot.nodes, snapshot.edges)).toEqual([])
    expect(canConvertWorkflowGroupNodeType(snapshot.nodes, sectionId, 'flow_group')).toBe(false)

    const nestedFlowId = workflowYjsCommands.groupGraphNodes(context(), [first, second], 'flow_group')!
    expect(nestedFlowId).toBeDefined()
    expect(canConvertWorkflowGroupNodeType(context().nodes, nestedFlowId, 'node_group')).toBe(false)
    workflowYjsCommands.convertGroupNodeType(context(), nestedFlowId, 'node_group')
    expect(context().nodes.find((node) => node.id === nestedFlowId)?.data.nodeType).toBe('flow_group')
    expect(canConvertWorkflowGroupNodeType(context().nodes, groupedId, 'flow_group')).toBe(false)
  } finally {
    unregisterWorkflowYjsRuntime(workflowId, y)
    y.ydoc.destroy()
  }
})
