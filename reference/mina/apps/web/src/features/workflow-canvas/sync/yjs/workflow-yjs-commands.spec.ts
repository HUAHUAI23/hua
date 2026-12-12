import { expect, test } from 'bun:test'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import type { PlanItem, PlanNode } from '@mina/contracts/modules/agent/plan-graph'
import { planItemsToCanvasInsert } from '../../agent-chat/plan/plan-graph-to-canvas'
import { collectWorkflowCanvasGraphViolations } from '../../domain/canvas-graph-validation'
import { effectiveNodeMediaSlots } from '@mina/contracts/modules/media/video-input'

import {
  getWorkflowNodeBounds,
  WORKFLOW_GROUP_PADDING_BOTTOM,
  WORKFLOW_GROUP_PADDING_TOP,
  WORKFLOW_GROUP_PADDING_X,
} from '../../domain/canvas-node-geometry'
import { createSectionGroupNode } from '../../domain/canvas-sections'
import { createWorkflowCanvasNode } from '../../domain/canvas-node-types'
import { getWorkflowNodeSize } from '../../domain/canvas-node-geometry'
import { nodeInputDigest } from '../../media/output-stale'
import { createCanvasPerformanceFixture } from '../../utils/performance-fixture'
import { workflowYjsCommands } from './workflow-yjs-commands'
import { getWorkflowYjsRuntimeForWorkflow, registerWorkflowYjsRuntime, unregisterWorkflowYjsRuntime } from './workflow-yjs-store'
import {
  createWorkflowYDoc,
  importWorkflowSnapshotToYjs,
  readWorkflowPlanProjection,
  workflowPlanProjectionKey,
  writeWorkflowNode,
} from './yjs-document'
import { exportWorkflowYjsSnapshot } from './yjs-snapshot'
import * as Y from 'yjs'
import { shotRefOfNode } from '@mina/contracts/modules/canvas/shot-bindings'

const createRegisteredRuntime = (workflowId: string, nodeCount: number) => {
  const fixture = createCanvasPerformanceFixture(nodeCount)
  const y = createWorkflowYDoc()

  importWorkflowSnapshotToYjs(y, fixture)
  registerWorkflowYjsRuntime(workflowId, y, fixture)

  return {
    fixture,
    snapshot: () => exportWorkflowYjsSnapshot(y),
    y,
    workflowId,
  }
}

const disposeRuntime = (runtime: ReturnType<typeof createRegisteredRuntime>) => {
  unregisterWorkflowYjsRuntime(runtime.workflowId, runtime.y)
  runtime.y.ydoc.destroy()
}

test('historical plans cannot overwrite a committed storyboard revision or recreate a deleted shot', () => {
  const runtime = createRegisteredRuntime('workflow_storyboard_ledger', 0)
  try {
    const node: WorkflowCanvasNode = { id: 'old-video', type: 'video_generation', position: { x: 0, y: 0 }, data: {
      nodeType: 'video_generation', title: '01', config: { origin: { kind: 'shot', documentId: 'doc', shotId: 'sh_0001' },
        planItemRef: { identityKey: 'shot:doc:sh_0001', planId: 'old-plan' },
        task: { kind: 'video_generation', provider: 'dev', model: 'video', prompt: 'Old prompt', params: {} },
      },
    } }
    const context = { nodes: [], edges: [], workflowId: runtime.workflowId }
    const shotBindings = [{ ref: { documentId: 'doc', shotId: 'sh_0001' }, binding: { video: node.id } }]
    runtime.y.meta.set('storyboard:doc', { version: 3, shotIds: ['sh_0001'] })
    expect(() => workflowYjsCommands.insertPlanSubgraph(context, { nodes: [node], edges: [], shotBindings })).toThrow('predates')
    expect(runtime.snapshot().nodes).toHaveLength(0)
    if (node.data.nodeType === 'video_generation') node.data.config.planItemRef!.documentVersion = 3
    runtime.y.meta.set('storyboard:doc', { version: 3, shotIds: [] })
    expect(() => workflowYjsCommands.insertPlanSubgraph(context, { nodes: [node], edges: [], shotBindings })).toThrow('predates')
    expect(runtime.snapshot().nodes).toHaveLength(0)
    runtime.y.meta.set('storyboard:doc', { version: 3, shotIds: ['sh_0001'] })
    workflowYjsCommands.insertPlanSubgraph(context, { nodes: [node], edges: [], shotBindings })
    expect(runtime.snapshot().shotBindings).toEqual({ 'doc:sh_0001': { video: node.id } })
  } finally { disposeRuntime(runtime) }
})

test('manual shot creates one bound flow group and video, survives stale projection, and undoes together', () => {
  const runtime = createRegisteredRuntime('workflow_manual_shot', 0)
  try {
    const context = { edges: [], nodes: [], workflowId: runtime.workflowId }
    const sectionId = workflowYjsCommands.ensureSectionGroup(context, { episodeId: 'ep', kind: 'episode_shots' }, 'Shots')
    const input = { parentId: sectionId, shotRef: { documentId: 'doc', shotId: 'sh_test' }, title: 'Manual shot',
      task: { kind: 'video_generation' as const, provider: 'dev', model: 'dev-video', prompt: '', params: {} } }
    const id = workflowYjsCommands.ensureShotVideoNode(context, input)
    expect(workflowYjsCommands.ensureShotVideoNode(context, input)).toBe(id)
    const snapshot = runtime.snapshot()
    expect(snapshot.nodes).toHaveLength(3)
    const video = snapshot.nodes.find((node) => node.id === id)!
    const group = snapshot.nodes.find((node) => node.id === video.parentId)!
    expect(group.parentId).toBe(sectionId)
    expect(group.data.nodeType).toBe('flow_group')
    expect(group.data.config).toEqual({ origin: { kind: 'shot', ...input.shotRef } })
    expect(video.data.nodeType).toBe('video_generation')
    if (video.data.nodeType !== 'video_generation') throw new Error('Expected video')
    expect(video.data.config.origin).toEqual({ kind: 'shot', ...input.shotRef })
    expect(video.data.config.task?.prompt).toBe('')
    expect(snapshot.shotBindings).toEqual({ 'doc:sh_test': { video: id, group: group.id } })
    // The binding is outside the undo scope: undo leaves it pointing at a deleted node (read as unbound), redo revives it.
    getWorkflowYjsRuntimeForWorkflow(runtime.workflowId)!.undo.undo()
    expect(runtime.snapshot().nodes.map((node) => node.id)).toEqual([sectionId])
    expect(runtime.snapshot().shotBindings).toEqual({})
    expect(runtime.y.shotBindings.get('doc:sh_test')).toEqual({ video: id, group: group.id })
    getWorkflowYjsRuntimeForWorkflow(runtime.workflowId)!.undo.redo()
    expect(runtime.snapshot().nodes).toHaveLength(3)
    expect(runtime.snapshot().shotBindings).toEqual({ 'doc:sh_test': { video: id, group: group.id } })
  } finally { disposeRuntime(runtime) }
})

const shotTask = { kind: 'video_generation' as const, provider: 'dev', model: 'dev-video', prompt: 'Draft', params: {} }

test('concurrent creations for one shot converge on one binding and keep the other node as a candidate', () => {
  const runtime = createRegisteredRuntime('workflow_shot_concurrent', 0)
  const remote = createWorkflowYDoc()
  try {
    const context = { edges: [], nodes: [], workflowId: runtime.workflowId }
    const sectionId = workflowYjsCommands.ensureSectionGroup(context, { episodeId: 'ep', kind: 'episode_shots' }, 'Shots')
    Y.applyUpdate(remote.ydoc, Y.encodeStateAsUpdate(runtime.y.ydoc))
    // The server compiles the shot while the browser, not yet seeing it, creates the node by hand.
    const compiled: WorkflowCanvasNode = { id: 'compiled', type: 'video_generation', position: { x: 0, y: 0 },
      data: { nodeType: 'video_generation', title: '02', config: { origin: { kind: 'shot', documentId: 'doc', shotId: 'sh_0002' }, task: shotTask } } }
    remote.ydoc.transact(() => {
      writeWorkflowNode(remote.nodes, compiled)
      remote.nodeOrder.push([compiled.id])
      remote.shotBindings.set('doc:sh_0002', { video: compiled.id })
    }, 'server')
    const manual = workflowYjsCommands.ensureShotVideoNode(context, { parentId: sectionId, shotRef: { documentId: 'doc', shotId: 'sh_0002' }, title: 'Shot 2', task: shotTask })
    Y.applyUpdate(runtime.y.ydoc, Y.encodeStateAsUpdate(remote.ydoc), 'remote')
    Y.applyUpdate(remote.ydoc, Y.encodeStateAsUpdate(runtime.y.ydoc), 'remote')
    const local = runtime.snapshot()
    const other = exportWorkflowYjsSnapshot(remote)
    expect(local.shotBindings).toEqual(other.shotBindings)
    const bound = local.shotBindings['doc:sh_0002']!.video
    expect([manual, 'compiled']).toContain(bound)
    // Both nodes survive; the one that lost the binding is an ordinary candidate.
    expect(local.nodes.filter(node => node.data.nodeType === 'video_generation').map(node => node.id).sort()).toEqual(['compiled', manual].sort())
  } finally { remote.ydoc.destroy(); disposeRuntime(runtime) }
})

test('undoing a deletion restores the binding only while nobody rebound the shot', () => {
  const runtime = createRegisteredRuntime('workflow_shot_undo_rebound', 0)
  try {
    const context = { edges: [], nodes: [], workflowId: runtime.workflowId }
    const sectionId = workflowYjsCommands.ensureSectionGroup(context, { episodeId: 'ep', kind: 'episode_shots' }, 'Shots')
    const ref = { documentId: 'doc', shotId: 'sh_0001' }
    const first = workflowYjsCommands.ensureShotVideoNode(context, { parentId: sectionId, shotRef: ref, title: 'Shot 1', task: shotTask })
    const undo = getWorkflowYjsRuntimeForWorkflow(runtime.workflowId)!.undo
    undo.stopCapturing()
    workflowYjsCommands.removeGraphNodes({ ...context, nodes: runtime.snapshot().nodes }, [first])
    expect(runtime.snapshot().shotBindings).toEqual({})
    undo.undo()
    expect(runtime.snapshot().shotBindings['doc:sh_0001']?.video).toBe(first)
    undo.redo()
    // Meanwhile the shot is bound to a new node (another tab, or the server).
    const second = workflowYjsCommands.ensureShotVideoNode(context, { parentId: sectionId, shotRef: ref, title: 'Shot 1', task: shotTask })
    expect(second).not.toBe(first)
    undo.stopCapturing()
    // Undo the second creation, then the first node's deletion: never two bound videos.
    undo.undo(); undo.undo()
    const restored = runtime.snapshot()
    expect(restored.nodes.some(node => node.id === first)).toBe(true)
    expect(Object.keys(restored.shotBindings).length).toBeLessThanOrEqual(1)
    expect(restored.shotBindings['doc:sh_0001']?.video).not.toBe(first)
  } finally { disposeRuntime(runtime) }
})

test('editing a bound node never writes the bindings, and rebinding moves the shot to another node', () => {
  const runtime = createRegisteredRuntime('workflow_shot_edit_rebind', 0)
  try {
    const context = { edges: [], nodes: [], workflowId: runtime.workflowId }
    const sectionId = workflowYjsCommands.ensureSectionGroup(context, { episodeId: 'ep', kind: 'episode_shots' }, 'Shots')
    const ref = { documentId: 'doc', shotId: 'sh_0001' }
    const bound = workflowYjsCommands.ensureShotVideoNode(context, { parentId: sectionId, shotRef: ref, title: 'Shot 1', task: shotTask })
    const before = runtime.snapshot().shotBindings
    let bindingWrites = 0
    runtime.y.shotBindings.observe(() => { bindingWrites += 1 })
    workflowYjsCommands.setNodeTaskConfig({ ...context, nodes: runtime.snapshot().nodes }, bound, { ...shotTask, prompt: 'Edited' })
    expect(bindingWrites).toBe(0)
    const candidate = workflowYjsCommands.addMediaGenerationNode({ ...context, nodes: runtime.snapshot().nodes }, { nodeType: 'video_generation', task: shotTask })
    workflowYjsCommands.bindShotVideoNode(context, ref, candidate)
    expect(runtime.snapshot().shotBindings).toEqual({ 'doc:sh_0001': { video: candidate } })
    expect(before['doc:sh_0001']?.video).toBe(bound)
    expect(runtime.snapshot().nodes.some(node => node.id === bound)).toBe(true)
  } finally { disposeRuntime(runtime) }
})

test('choosing an output from the history brings back the prompt it was made with, in one undo step', () => {
  const runtime = createRegisteredRuntime('workflow_history_prompt', 0)
  try {
    const context = { edges: [], nodes: [], workflowId: runtime.workflowId }
    const nodeId = workflowYjsCommands.addMediaGenerationNode(context, { nodeType: 'video_generation', task: { ...shotTask, prompt: 'Second take' } })
    const video = () => {
      const node = runtime.snapshot().nodes.find(candidate => candidate.id === nodeId)!
      if (node.data.nodeType !== 'video_generation') throw new Error('expected a video node')
      return node.data
    }
    const undo = getWorkflowYjsRuntimeForWorkflow(runtime.workflowId)!.undo
    undo.stopCapturing()
    const pin = { taskId: 'task_first', outputResourceId: 'out_1', outputIndex: 0 }
    workflowYjsCommands.setNodeMediaView({ ...context, nodes: runtime.snapshot().nodes }, nodeId, pin, 'First take')
    expect(video().mediaView).toEqual(pin)
    expect(video().config.task?.prompt).toBe('First take')
    undo.undo()
    expect(video().mediaView).toBeUndefined()
    expect(video().config.task?.prompt).toBe('Second take')
    // Another output of the same task, or a task without a prompt, leaves the prompt alone.
    workflowYjsCommands.setNodeMediaView({ ...context, nodes: runtime.snapshot().nodes }, nodeId, pin)
    workflowYjsCommands.setNodeMediaView({ ...context, nodes: runtime.snapshot().nodes }, nodeId, { ...pin, outputIndex: 1 }, '')
    expect(video().config.task?.prompt).toBe('Second take')
  } finally { disposeRuntime(runtime) }
})

test('inserting shot 03 reorders bound groups and renumbers titles without changing video prompts', () => {
  const runtime = createRegisteredRuntime('workflow_shot_order', 0)
  try {
    const context = { edges: [], nodes: [], workflowId: runtime.workflowId }
    const sectionId = workflowYjsCommands.ensureSectionGroup(context, { episodeId: 'ep', kind: 'episode_shots' }, 'Shots')
    const createShot = (shotId: string, title: string) => workflowYjsCommands.ensureShotVideoNode(context, {
      parentId: sectionId, shotRef: { documentId: 'doc', shotId }, title,
      task: { kind: 'video_generation', provider: 'dev', model: 'dev-video', prompt: `Prompt ${shotId}`, params: {} },
    })
    createShot('sh_0001', 'Shot 1')
    createShot('sh_0002', 'Shot 2')
    createShot('sh_0003', 'Shot 3')
    createShot('sh_0004', 'Shot 4')
    createShot('sh_new3', 'Shot 3')
    const order = ['sh_0001', 'sh_0002', 'sh_new3', 'sh_0003', 'sh_0004']
    const input = { documentId: 'doc', shots: order.map((shotId, index) => ({ shotId, title: `Shot ${index + 1}` })) }
    workflowYjsCommands.syncStoryboardOrder(context, input)
    const snapshot = runtime.snapshot()
    const groups = snapshot.nodes.filter(node => node.data.nodeType === 'flow_group')
    expect(groups.map(node => shotRefOfNode(snapshot.shotBindings, node.id)?.shotId)).toEqual(order)
    expect(groups.map(node => node.data.title)).toEqual(['Shot 1', 'Shot 2', 'Shot 3', 'Shot 4', 'Shot 5'])
    expect([...groups].sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x).map(node => node.id)).toEqual(groups.map(node => node.id))
    for (const node of snapshot.nodes) {
      if (node.data.nodeType === 'video_generation') expect(node.data.config.task?.prompt).toBe(`Prompt ${shotRefOfNode(snapshot.shotBindings, node.id)!.shotId}`)
    }
    let updates = 0
    runtime.y.ydoc.on('update', () => { updates += 1 })
    workflowYjsCommands.syncStoryboardOrder(context, input)
    expect(updates).toBe(0)
  } finally { disposeRuntime(runtime) }
})

test('automatic storyboard numbering does not consume undo and newly created videos still undo and redo', () => {
  const runtime = createRegisteredRuntime('workflow_shot_order_undo', 0)
  try {
    const context = { edges: [], nodes: [], workflowId: runtime.workflowId }
    const sectionId = workflowYjsCommands.ensureSectionGroup(context, { episodeId: 'ep', kind: 'episode_shots' }, 'Shots')
    const videoId = workflowYjsCommands.ensureShotVideoNode(context, {
      parentId: sectionId, shotRef: { documentId: 'doc', shotId: 'sh_test' }, title: 'Shot 9',
      task: { kind: 'video_generation', provider: 'dev', model: 'dev-video', prompt: 'Body', params: {} },
    })
    const undo = getWorkflowYjsRuntimeForWorkflow(runtime.workflowId)!.undo
    const undoSize = undo.undoStack.length
    workflowYjsCommands.syncStoryboardOrder(context, { documentId: 'doc', shots: [{ shotId: 'sh_test', title: 'Shot 1' }] })
    expect(undo.undoStack.length).toBe(undoSize)
    undo.undo()
    expect(runtime.snapshot().nodes.map(node => node.id)).toEqual([sectionId])
    undo.redo()
    expect(runtime.snapshot().nodes.some(node => node.id === videoId)).toBe(true)
  } finally { disposeRuntime(runtime) }
})

test('all insertion commands honor the focused section even with stale context and outside coordinates', () => {
  const runtime = createRegisteredRuntime('workflow_focused_insert', 0)
  try {
    const stale = { edges: [], nodes: [], workflowId: runtime.workflowId }
    const sectionId = workflowYjsCommands.ensureSectionGroup(stale, { episodeId: 'ep', kind: 'episode_shots' }, 'Shots')
    const context = { ...stale, focusedSectionNodeId: sectionId }
    const position = { x: -5000, y: -5000 }
    const textId = workflowYjsCommands.addNode(context, 'text', undefined, { position })
    const uploadId = workflowYjsCommands.addNode(context, 'local_upload', undefined, { position, parentId: 'unknown' })
    const task = { kind: 'image_generation' as const, provider: 'dev', model: 'dev-image', prompt: 'Image', params: { aspectRatio: '9:16' } }
    const imageId = workflowYjsCommands.addMediaGenerationNode(context, { nodeType: 'image_generation', position, task })
    const connectedId = workflowYjsCommands.addConnectedMediaGenerationNode(context, {
      nodeType: 'image_generation', position, task, sourceId: imageId,
    })
    expect(connectedId).toBeDefined()
    const snapshot = runtime.snapshot()
    for (const id of [textId, uploadId, imageId, connectedId]) {
      const node = snapshot.nodes.find((candidate) => candidate.id === id)!
      expect(node.parentId).toBe(sectionId)
      expect(node.position.x).toBeGreaterThanOrEqual(28)
      expect(node.position.y).toBeGreaterThanOrEqual(56)
    }
    const children = snapshot.nodes.filter((node) => node.parentId === sectionId)
    for (const [index, node] of children.entries()) {
      const size = getWorkflowNodeSize(node)
      for (const other of children.slice(index + 1)) {
        const otherSize = getWorkflowNodeSize(other)
        expect(node.position.x + size.width <= other.position.x || other.position.x + otherSize.width <= node.position.x ||
          node.position.y + size.height <= other.position.y || other.position.y + otherSize.height <= node.position.y).toBe(true)
      }
    }
  } finally { disposeRuntime(runtime) }
})

test('manual AI plan insertion stays in the focused section and retains nested groups and one-step undo', () => {
  const runtime = createRegisteredRuntime('workflow_focused_plan', 0)
  try {
    const context = { edges: [], nodes: [], workflowId: runtime.workflowId }
    const assetsId = workflowYjsCommands.ensureSectionGroup(context, { episodeId: 'ep', kind: 'episode_assets' }, 'Assets')
    const shotsId = workflowYjsCommands.ensureSectionGroup(context, { episodeId: 'ep', kind: 'episode_shots' }, 'Shots')
    const group = { ...createWorkflowCanvasNode('flow_group', 0), position: { x: 9000, y: 9000 } }
    const child = { ...createWorkflowCanvasNode('text', 0), parentId: group.id, extent: 'parent' as const, position: { x: 32, y: 64 } }
    workflowYjsCommands.insertPlanSubgraph({ ...context, focusedSectionNodeId: shotsId }, {
      nodes: [group, child], edges: [], sectionNode: runtime.snapshot().nodes.find((node) => node.id === assetsId),
    })
    const inserted = runtime.snapshot()
    expect(inserted.nodes.find((node) => node.id === group.id)!.parentId).toBe(shotsId)
    expect(inserted.nodes.find((node) => node.id === child.id)!.parentId).toBe(group.id)
    expect(inserted.nodes.find((node) => node.id === group.id)!.position).toEqual({ x: 32, y: 64 })
    getWorkflowYjsRuntimeForWorkflow(runtime.workflowId)!.undo.undo()
    expect(runtime.snapshot().nodes.map((node) => node.id)).toEqual([assetsId, shotsId])
    workflowYjsCommands.insertPlanSubgraph(context, { nodes: [group, child], edges: [] })
    workflowYjsCommands.insertPlanSubgraph({ ...context, focusedSectionNodeId: shotsId }, { nodes: [group, child], edges: [] })
    expect(runtime.snapshot().nodes.filter((node) => node.id === group.id)).toHaveLength(1)
    expect(runtime.snapshot().nodes.find((node) => node.id === group.id)!.parentId).toBe(shotsId)
  } finally { disposeRuntime(runtime) }
})

test('consecutive stale plan batches avoid each other and separate expanding production sections', () => {
  const runtime = createRegisteredRuntime('workflow_plan_collision', 0)
  try {
    const context = { edges: [], nodes: [], workflowId: runtime.workflowId }
    const assetsId = workflowYjsCommands.ensureSectionGroup(context, { episodeId: 'ep', kind: 'episode_assets' }, 'Assets')
    const shotsId = workflowYjsCommands.ensureSectionGroup(context, { episodeId: 'ep', kind: 'episode_shots' }, 'Shots')
    for (let index = 0; index < 3; index += 1) {
      const group = { ...createWorkflowCanvasNode('flow_group', index), parentId: assetsId, extent: 'parent' as const,
        position: { x: 32, y: 64 }, width: 2500, height: 700 }
      workflowYjsCommands.insertPlanSubgraph(context, { nodes: [group], edges: [] })
    }
    const nodes = runtime.snapshot().nodes
    const groups = nodes.filter((node) => node.parentId === assetsId)
    expect(groups[1]!.position.y).toBeGreaterThan(groups[0]!.position.y + 700)
    expect(groups[2]!.position.y).toBeGreaterThan(groups[1]!.position.y + 700)
    const assets = nodes.find((node) => node.id === assetsId)!
    const shots = nodes.find((node) => node.id === shotsId)!
    expect(shots.position.x >= assets.position.x + assets.width! ||
      shots.position.y >= assets.position.y + assets.height!).toBe(true)
  } finally { disposeRuntime(runtime) }
})

test('resolving an existing production section separates legacy overlapping section frames', () => {
  const runtime = createRegisteredRuntime('workflow_legacy_section_frames', 0)
  try {
    const assets = createSectionGroupNode({ episodeId: 'ep', kind: 'episode_assets' }, 'Assets', 0)
    const shots = createSectionGroupNode({ episodeId: 'ep', kind: 'episode_shots' }, 'Shots', 1)
    importWorkflowSnapshotToYjs(runtime.y, { nodes: [assets, shots], edges: [] })
    workflowYjsCommands.ensureSectionGroup({ edges: [], nodes: [], workflowId: runtime.workflowId },
      { episodeId: 'ep', kind: 'episode_shots' }, 'Shots')
    const nodes = runtime.snapshot().nodes
    expect(nodes.find((node) => node.id === assets.id)!.position).toEqual(assets.position)
    expect(nodes.find((node) => node.id === shots.id)!.position).not.toEqual(assets.position)
  } finally { disposeRuntime(runtime) }
})

test('workflow yjs commands require a registered runtime', () => {
  expect(() =>
    workflowYjsCommands.addMediaGenerationNode(
      { edges: [], nodes: [], workflowId: 'workflow_without_runtime' },
      {
        nodeType: 'image_generation',
        task: {
          kind: 'image_generation',
          model: 'gemini-3.1-flash-image-preview',
          params: { aspectRatio: '1:1', count: 1, imageSize: '1K' },
          prompt: 'A missing runtime should not clear the draft',
          provider: 'google',
        },
      },
    ),
  ).toThrow('Yjs runtime not registered for workflow workflow_without_runtime')
})

test('section and document reference commands are idempotent upserts', () => {
  const runtime = createRegisteredRuntime('workflow_yjs_section_document_spec', 0)

  try {
    const context = { edges: runtime.fixture.edges, nodes: runtime.fixture.nodes, workflowId: runtime.workflowId }
    const sectionId = workflowYjsCommands.ensureSectionGroup(
      context,
      { episodeId: 'ep_1', kind: 'episode_assets' },
      'Episode assets',
    )
    const afterSection = runtime.snapshot()
    expect(workflowYjsCommands.ensureSectionGroup(
      { ...context, nodes: afterSection.nodes },
      { episodeId: 'ep_1', kind: 'episode_assets' },
      'Episode assets',
    )).toBe(sectionId)
    expect(runtime.snapshot().nodes.filter((node) => node.id === sectionId)).toHaveLength(1)

    const documentNode = {
      data: {
        config: { docType: 'episode_script' as const, documentId: 'doc_1', version: 1 },
        nodeType: 'document_ref' as const,
        title: 'Script',
      },
      id: 'document_ref_doc_1',
      position: { x: 120, y: 24 },
      type: 'document_ref' as const,
    }
    workflowYjsCommands.upsertDocumentRefNode(
      { ...context, nodes: runtime.snapshot().nodes },
      documentNode,
    )
    const afterDocument = runtime.snapshot()
    workflowYjsCommands.upsertDocumentRefNode(
      { ...context, nodes: afterDocument.nodes },
      { ...documentNode, data: { ...documentNode.data, config: { ...documentNode.data.config, version: 3 }, title: 'Updated script' } },
    )
    const refs = runtime.snapshot().nodes.filter((node) => node.data.nodeType === 'document_ref')
    expect(refs).toHaveLength(1)
    expect(refs[0]?.position).toEqual({ x: 120, y: 24 })
    expect(refs[0]?.data.nodeType).toBe('document_ref')
    if (refs[0]?.data.nodeType === 'document_ref') {
      expect(refs[0].data.title).toBe('Updated script')
      expect(refs[0].data.config.version).toBe(3)
    }
  } finally {
    disposeRuntime(runtime)
  }
})

test('section groups and document references cannot be removed or converted', () => {
  const runtime = createRegisteredRuntime('workflow_yjs_structural_node_protection_spec', 0)

  try {
    const context = () => {
      const snapshot = runtime.snapshot()
      return { edges: snapshot.edges, nodes: snapshot.nodes, workflowId: runtime.workflowId }
    }
    const sectionId = workflowYjsCommands.ensureSectionGroup(
      context(),
      { episodeId: 'ep_protected', kind: 'episode_assets' },
      'Assets',
    )
    const documentNode: WorkflowCanvasNode = {
      data: {
        config: { docType: 'episode_script', documentId: 'doc_protected', version: 1 },
        nodeType: 'document_ref',
        title: 'Script',
      },
      id: 'document_ref_doc_protected',
      position: { x: 0, y: 0 },
      type: 'document_ref',
    }
    const child: WorkflowCanvasNode = {
      data: { config: { text: 'removable' }, nodeType: 'text', title: 'Note' },
      id: 'removable_child',
      parentId: sectionId,
      position: { x: 32, y: 64 },
      type: 'text',
    }
    workflowYjsCommands.insertPlanSubgraph(context(), { edges: [], nodes: [documentNode, child] })

    workflowYjsCommands.convertGroupNodeType(context(), sectionId, 'flow_group')
    workflowYjsCommands.ungroupGraphNode(context(), sectionId)
    const removedIds = workflowYjsCommands.removeGraphNodes(
      context(),
      [sectionId, documentNode.id, child.id, 'missing_node'],
    )

    expect(removedIds).toEqual([child.id])
    expect(runtime.snapshot().nodes.map((node) => node.id)).toEqual([sectionId, documentNode.id])
    expect(runtime.snapshot().nodes.find((node) => node.id === sectionId)?.data.nodeType).toBe('node_group')
  } finally {
    disposeRuntime(runtime)
  }
})

test('plan insertion reads a section created in the same event before fitting children', () => {
  const runtime = createRegisteredRuntime('workflow_yjs_section_insert_spec', 0)
  try {
    const context = { edges: runtime.fixture.edges, nodes: runtime.fixture.nodes, workflowId: runtime.workflowId }
    const sectionId = workflowYjsCommands.ensureSectionGroup(
      context,
      { episodeId: 'ep_insert', kind: 'episode_assets' },
      'Assets',
    )
    const child = {
      data: {
        config: { task: { kind: 'image_generation' as const, model: 'dev-image', params: {}, prompt: 'asset', provider: 'dev' } },
        mediaSlots: {},
        nodeType: 'image_generation' as const,
        title: 'Asset',
      },
      extent: 'parent' as const,
      id: 'child_asset',
      parentId: sectionId,
      position: { x: 32, y: 64 },
      type: 'image_generation' as const,
      width: 390,
    }
    workflowYjsCommands.insertPlanSubgraph({ ...context, nodes: runtime.snapshot().nodes }, { edges: [], nodes: [child] })
    expect(runtime.snapshot().nodes.find((node) => node.id === child.id)?.parentId).toBe(sectionId)
  } finally {
    disposeRuntime(runtime)
  }
})

test('plan insertion creates a missing section and its children in one transaction', () => {
  const runtime = createRegisteredRuntime('workflow_yjs_atomic_section_insert_spec', 0)
  try {
    const context = { edges: runtime.fixture.edges, nodes: runtime.fixture.nodes, workflowId: runtime.workflowId }
    const sectionNode = createSectionGroupNode(
      { episodeId: 'ep_atomic', kind: 'episode_assets' },
      'Assets',
      0,
    )
    const child: WorkflowCanvasNode = {
      data: {
        config: { task: { kind: 'image_generation', model: 'dev-image', params: {}, prompt: 'asset', provider: 'dev' } },
        mediaSlots: {},
        nodeType: 'image_generation',
        title: 'Asset',
      },
      extent: 'parent',
      id: 'atomic_child',
      parentId: sectionNode.id,
      position: { x: 32, y: 64 },
      type: 'image_generation',
      width: 390,
    }
    let updateCount = 0
    runtime.y.ydoc.on('update', () => {
      updateCount += 1
    })

    workflowYjsCommands.insertPlanSubgraph(context, {
      edges: [],
      nodes: [child],
      sectionNode,
    })

    expect(updateCount).toBe(1)
    expect(runtime.snapshot().nodes.map((node) => node.id)).toEqual([sectionNode.id, child.id])
    const insertedSection = runtime.snapshot().nodes.find((node) => node.id === sectionNode.id)
    expect(insertedSection?.data.nodeType).toBe('node_group')
    getWorkflowYjsRuntimeForWorkflow(runtime.workflowId)?.undo.undo()
    expect(runtime.snapshot().nodes).toHaveLength(0)
  } finally {
    disposeRuntime(runtime)
  }
})

test('automatic plan projection is recorded once while manual reinsertion remains available', () => {
  const runtime = createRegisteredRuntime('workflow_yjs_projection_ledger_spec', 0)
  try {
    const context = () => {
      const snapshot = runtime.snapshot()
      return { edges: snapshot.edges, nodes: snapshot.nodes, workflowId: runtime.workflowId }
    }
    const section = { episodeId: 'ep_projection', kind: 'episode_assets' } as const
    const sectionNode = createSectionGroupNode(section, 'Assets', 0)
    const child: WorkflowCanvasNode = {
      data: {
        config: { task: { kind: 'image_generation', model: 'dev-image', params: {}, prompt: 'asset', provider: 'dev' } },
        mediaSlots: {},
        nodeType: 'image_generation',
        title: 'Asset',
      },
      extent: 'parent',
      id: 'projected_asset_child',
      parentId: sectionNode.id,
      position: { x: 32, y: 64 },
      type: 'image_generation',
      width: 390,
    }
    const key = workflowPlanProjectionKey('plan_projection', section)
    const automaticInput = {
      autoProjection: {
        key,
        planCreatedAt: new Date(Date.now() + 60_000).toISOString(),
      },
      edges: [],
      nodes: [child],
      sectionNode,
    }

    const first = workflowYjsCommands.insertPlanSubgraph(context(), automaticInput)
    expect(first.projectionDisposition).toBe('projected')
    expect(runtime.snapshot().nodes.some((node) => node.id === child.id)).toBe(true)
    expect(readWorkflowPlanProjection(runtime.y, key)?.status).toBe('projected')

    workflowYjsCommands.removeGraphNodes(context(), [child.id])
    expect(runtime.snapshot().nodes.some((node) => node.id === child.id)).toBe(false)
    const replay = workflowYjsCommands.insertPlanSubgraph(context(), automaticInput)
    expect(replay.projectionDisposition).toBe('already_projected')
    expect(runtime.snapshot().nodes.some((node) => node.id === child.id)).toBe(false)

    const manual = workflowYjsCommands.insertPlanSubgraph(context(), {
      edges: [],
      nodes: [child],
      sectionNode,
    })
    expect(manual.projectionDisposition).toBe('manual')
    expect(runtime.snapshot().nodes.some((node) => node.id === child.id)).toBe(true)

    workflowYjsCommands.removeGraphNodes(context(), [child.id])
    getWorkflowYjsRuntimeForWorkflow(runtime.workflowId)?.undo.undo()
    expect(runtime.snapshot().nodes.some((node) => node.id === child.id)).toBe(true)
    expect(readWorkflowPlanProjection(runtime.y, key)?.status).toBe('projected')
  } finally {
    disposeRuntime(runtime)
  }
})

test('a historical automatic plan is marked observed without replaying its nodes', () => {
  const runtime = createRegisteredRuntime('workflow_yjs_projection_legacy_spec', 0)
  try {
    const section = { episodeId: 'ep_legacy', kind: 'episode_shots' } as const
    const sectionNode = createSectionGroupNode(section, 'Shots', 0)
    const child: WorkflowCanvasNode = {
      data: {
        config: { task: { kind: 'video_generation', model: 'dev-video', params: {}, prompt: 'shot', provider: 'dev' } },
        mediaSlots: {},
        nodeType: 'video_generation',
        title: 'Shot',
      },
      extent: 'parent',
      id: 'legacy_shot_child',
      parentId: sectionNode.id,
      position: { x: 32, y: 64 },
      type: 'video_generation',
      width: 390,
    }
    const key = workflowPlanProjectionKey('plan_legacy', section)
    const report = workflowYjsCommands.insertPlanSubgraph(
      { edges: [], nodes: [], workflowId: runtime.workflowId },
      {
        autoProjection: {
          key,
          planCreatedAt: '2020-01-01T00:00:00.000Z',
        },
        edges: [],
        nodes: [child],
        sectionNode,
      },
    )

    expect(report.projectionDisposition).toBe('legacy_observed')
    expect(runtime.snapshot().nodes).toHaveLength(0)
    expect(readWorkflowPlanProjection(runtime.y, key)?.status).toBe('legacy_observed')
  } finally {
    disposeRuntime(runtime)
  }
})

test('resolving a section drops the empty duplicate a stale client left behind', () => {
  const runtime = createRegisteredRuntime('workflow_yjs_duplicate_section_spec', 0)
  try {
    const section = { episodeId: 'ep_dup', kind: 'episode_assets' } as const
    const context = () => {
      const snapshot = runtime.snapshot()
      return { edges: snapshot.edges, nodes: snapshot.nodes, workflowId: runtime.workflowId }
    }
    const sectionId = workflowYjsCommands.ensureSectionGroup(context(), section, 'Assets')
    const child: WorkflowCanvasNode = {
      data: {
        config: { task: { kind: 'image_generation', model: 'dev-image', params: {}, prompt: 'asset', provider: 'dev' } },
        mediaSlots: {},
        nodeType: 'image_generation',
        title: 'Asset',
      },
      extent: 'parent',
      id: 'duplicate_child',
      parentId: sectionId,
      position: { x: 32, y: 64 },
      type: 'image_generation',
      width: 390,
    }
    workflowYjsCommands.insertPlanSubgraph(context(), { edges: [], nodes: [child] })

    // A client whose projection had not caught up: it sees no section at all.
    const staleContext = { edges: [], nodes: [], workflowId: runtime.workflowId }
    expect(workflowYjsCommands.ensureSectionGroup(staleContext, section, 'Assets')).toBe(sectionId)

    const orphan = createSectionGroupNode(section, 'Assets', 0)
    workflowYjsCommands.insertPlanSubgraph(context(), { edges: [], nodes: [orphan] })
    expect(runtime.snapshot().nodes.filter((node) => node.data.nodeType === 'node_group')).toHaveLength(2)

    expect(workflowYjsCommands.ensureSectionGroup(context(), section, 'Assets')).toBe(sectionId)
    const nodes = runtime.snapshot().nodes
    expect(nodes.filter((node) => node.data.nodeType === 'node_group').map((node) => node.id)).toEqual([sectionId])
    expect(nodes.find((node) => node.id === child.id)?.parentId).toBe(sectionId)
  } finally {
    disposeRuntime(runtime)
  }
})

test('a plan insert built against a stale snapshot reuses the live section and keeps its title', () => {
  const runtime = createRegisteredRuntime('workflow_yjs_stale_section_insert_spec', 0)
  try {
    const context = { edges: runtime.fixture.edges, nodes: runtime.fixture.nodes, workflowId: runtime.workflowId }
    const section = { episodeId: 'ep_stale', kind: 'episode_assets' } as const
    const liveSectionId = workflowYjsCommands.ensureSectionGroup(context, section, 'Assets')
    workflowYjsCommands.updateNodeById(
      { ...context, nodes: runtime.snapshot().nodes },
      liveSectionId,
      (node) => node.data.nodeType === 'node_group'
        ? {
            ...node,
            data: {
              ...node.data,
              config: node.data.config,
              title: 'Renamed by a collaborator',
            },
          }
        : node,
    )

    // The caller only saw the empty canvas, so it built a second section node.
    const staleSectionNode = createSectionGroupNode(section, 'Assets', 0)
    const child: WorkflowCanvasNode = {
      data: {
        config: { task: { kind: 'image_generation', model: 'dev-image', params: {}, prompt: 'asset', provider: 'dev' } },
        mediaSlots: {},
        nodeType: 'image_generation',
        title: 'Asset',
      },
      extent: 'parent',
      id: 'stale_child',
      parentId: staleSectionNode.id,
      position: { x: 32, y: 64 },
      type: 'image_generation',
      width: 390,
    }

    workflowYjsCommands.insertPlanSubgraph(
      { ...context, nodes: runtime.snapshot().nodes },
      { edges: [], nodes: [child], sectionNode: staleSectionNode },
    )

    const nodes = runtime.snapshot().nodes
    expect(nodes.filter((node) => node.data.nodeType === 'node_group')).toHaveLength(1)
    expect(nodes.find((node) => node.id === child.id)?.parentId).toBe(liveSectionId)
    const liveSection = nodes.find((node) => node.id === liveSectionId)
    expect(liveSection?.data.title).toBe('Renamed by a collaborator')
  } finally {
    disposeRuntime(runtime)
  }
})

test('reflowing a section turns a tall column back into rows', () => {
  const runtime = createRegisteredRuntime('workflow_yjs_section_reflow_spec', 0)
  try {
    const context = () => {
      const snapshot = runtime.snapshot()
      return { edges: snapshot.edges, nodes: snapshot.nodes, workflowId: runtime.workflowId }
    }
    const section = { episodeId: 'ep_reflow', kind: 'episode_assets' } as const
    const sectionId = workflowYjsCommands.ensureSectionGroup(context(), section, 'Assets')
    // Six assets stacked the way a one-at-a-time fill leaves them.
    const children: WorkflowCanvasNode[] = Array.from({ length: 6 }, (_, index) => ({
      data: {
        config: { task: { kind: 'image_generation', model: 'dev-image', params: {}, prompt: 'asset', provider: 'dev' } },
        mediaSlots: {},
        nodeType: 'image_generation',
        title: `Asset ${index}`,
      },
      extent: 'parent',
      height: 292,
      id: `reflow_child_${index}`,
      parentId: sectionId,
      position: { x: 32, y: 64 + index * 388 },
      type: 'image_generation',
      width: 390,
    }))
    workflowYjsCommands.insertPlanSubgraph(context(), { edges: [], nodes: children })
    const before = runtime.snapshot().nodes.find((node) => node.id === sectionId)
    expect(before?.height).toBeGreaterThan(2_000)

    workflowYjsCommands.reflowSectionGroup(context(), sectionId)

    const nodes = runtime.snapshot().nodes
    const after = nodes.find((node) => node.id === sectionId)
    expect(after?.height ?? 0).toBeLessThan(before?.height ?? 0)
    expect(after?.width ?? 0).toBeGreaterThan(before?.width ?? 0)
    const rows = new Set(nodes.filter((node) => node.parentId === sectionId).map((node) => node.position.y))
    expect(rows.size).toBeLessThan(6)
    // Order is preserved: reflow is a layout, not a re-sort.
    const placed = nodes.filter((node) => node.parentId === sectionId)
    expect(placed.map((node) => node.id)).toEqual(children.map((child) => child.id))
  } finally {
    disposeRuntime(runtime)
  }
})

test('media generation commands initialize compatible slots and preserve targeted updates', () => {
  const runtime = createRegisteredRuntime('workflow_yjs_media_commands_spec', 1)

  try {
    const task = {
      kind: 'video_generation' as const,
      model: 'veo-3.1-generate-preview',
      params: { aspectRatio: '16:9', durationSeconds: 8, personGeneration: 'allow_all', resolution: '720p' },
      prompt: 'A slow dolly shot',
      provider: 'google',
    }
    const nodeId = workflowYjsCommands.addMediaGenerationNode(
      { edges: runtime.fixture.edges, nodes: runtime.fixture.nodes, workflowId: runtime.workflowId },
      {
        mediaSlots: {
          firstFrame: [
            {
              id: 'draft_slot_1',
              order: 0,
              required: true,
              slot: 'firstFrame',
              source: { type: 'media_object', mediaObjectId: 'media_1' },
            },
          ],
          inputImages: [
            {
              id: 'incompatible_slot',
              order: 0,
              required: true,
              slot: 'inputImages',
              source: { type: 'media_object', mediaObjectId: 'media_2' },
            },
          ],
        },
        nodeType: 'video_generation',
        task,
      },
    )

    const created = runtime.snapshot().nodes.find((node) => node.id === nodeId)
    expect(created?.data.nodeType).toBe('video_generation')
    if (created?.data.nodeType === 'video_generation') {
      expect(created.data.config.task?.prompt).toBe(task.prompt)
      expect(created.data.mediaSlots?.firstFrame?.[0]?.source.type).toBe('media_object')
      expect(created.data.mediaSlots?.inputImages?.length ?? 0).toBe(0)
    }

    const seededSnapshot = runtime.snapshot()
    workflowYjsCommands.addSlotItem(
      { edges: seededSnapshot.edges, nodes: seededSnapshot.nodes, workflowId: runtime.workflowId },
      nodeId,
      {
        id: 'unsupported_audio',
        order: 0,
        required: true,
        slot: 'referenceAudios',
        source: { type: 'media_object', mediaObjectId: 'media_audio' },
      },
    )
    const afterUnsupportedSlot = runtime.snapshot().nodes.find((node) => node.id === nodeId)
    if (afterUnsupportedSlot?.data.nodeType === 'video_generation') {
      expect(afterUnsupportedSlot.data.mediaSlots?.referenceAudios?.length ?? 0).toBe(0)
    }

    const promptContext = runtime.snapshot()
    const beforePromptUpdate = promptContext.nodes.find((node) => node.id === nodeId)
    expect(beforePromptUpdate?.data.nodeType).toBe('video_generation')
    workflowYjsCommands.setNodeTaskConfig(
      { edges: promptContext.edges, nodes: promptContext.nodes, workflowId: runtime.workflowId },
      nodeId,
      {
        ...task,
        prompt: 'A faster tracking shot',
      },
    )
    const afterPromptUpdate = runtime.snapshot().nodes.find((node) => node.id === nodeId)
    expect(afterPromptUpdate?.data.nodeType).toBe('video_generation')
    if (afterPromptUpdate?.data.nodeType === 'video_generation') {
      expect(afterPromptUpdate.data.config.task?.prompt).toBe('A faster tracking shot')
      expect(afterPromptUpdate.data.mediaSlots?.firstFrame?.[0]?.id).toBe('draft_slot_1')
    }
  } finally {
    disposeRuntime(runtime)
  }
})

test('asset destinations persist across task edits and output selection', () => {
  const runtime = createRegisteredRuntime('workflow_yjs_asset_binding_commands_spec', 1)

  try {
    const seeded = runtime.snapshot()
    const node = structuredClone(seeded.nodes[0])
    expect(node?.data.nodeType).toBe('image_generation')
    if (!node || node.data.nodeType !== 'image_generation') {
      throw new Error('Invalid test fixture.')
    }

    node.data.config.assetBinding = {
      isPrimary: true,
      refKey: 'char_duobao',
      storyAssetId: 'story_asset_duobao',
      variantId: 'story_asset_variant_duobao_base',
    }
    workflowYjsCommands.updateNodeById(
      { edges: seeded.edges, nodes: seeded.nodes, workflowId: runtime.workflowId },
      node.id,
      () => node,
    )

    const withBinding = runtime.snapshot().nodes.find((candidate) => candidate.id === node.id)
    expect(withBinding?.data.nodeType).toBe('image_generation')
    if (withBinding?.data.nodeType === 'image_generation') {
      expect(withBinding.data.config.assetBinding?.storyAssetId).toBe('story_asset_duobao')
    }

    const context = runtime.snapshot()
    workflowYjsCommands.setNodeTaskPrompt(
      { edges: context.edges, nodes: context.nodes, workflowId: runtime.workflowId }, node.id, 'A rerun prompt',
    )
    const edited = runtime.snapshot()
    workflowYjsCommands.setNodeMediaView(
      { edges: edited.edges, nodes: edited.nodes, workflowId: runtime.workflowId }, node.id,
      { taskId: 'second-task', outputResourceId: 'new-output' },
    )

    const cleared = runtime.snapshot().nodes.find((candidate) => candidate.id === node.id)
    expect(cleared?.data.nodeType).toBe('image_generation')
    if (cleared?.data.nodeType === 'image_generation') {
      expect(cleared.data.config.assetBinding).toEqual(node.data.config.assetBinding)
      expect(cleared.data.config.task?.prompt).toBe('A rerun prompt')
      expect(cleared.data.mediaView?.taskId).toBe('second-task')
    }
  } finally {
    disposeRuntime(runtime)
  }
})

test('node form assistant patch is one undoable Yjs transaction', () => {
  const runtime = createRegisteredRuntime('workflow_yjs_node_form_assistant_spec', 0)
  try {
    const task = {
      kind: 'image_generation' as const,
      model: 'dev-image',
      params: { count: 1, size: '1024x1024' },
      prompt: 'before',
      provider: 'dev',
    }
    const nodeId = workflowYjsCommands.addMediaGenerationNode(
      { edges: [], nodes: [], workflowId: runtime.workflowId },
      {
        mediaSlots: {
          inputImages: [{
            id: 'slot_1', order: 0, required: true, slot: 'inputImages',
            source: { mediaObjectId: 'media_1', type: 'media_object' },
          }],
        },
        nodeType: 'image_generation',
        task,
      },
    )
    const before = runtime.snapshot()
    workflowYjsCommands.applyNodeFormPatch(
      { edges: before.edges, nodes: before.nodes, workflowId: runtime.workflowId },
      nodeId,
      { ...task, params: { ...task.params, count: 2 }, prompt: 'after' },
      {},
    )
    const applied = runtime.snapshot().nodes.find((node) => node.id === nodeId)
    expect(applied?.data.nodeType).toBe('image_generation')
    if (applied?.data.nodeType === 'image_generation') {
      expect(applied.data.config.task?.prompt).toBe('after')
      expect(applied.data.mediaSlots?.inputImages ?? []).toEqual([])
    }

    getWorkflowYjsRuntimeForWorkflow(runtime.workflowId)?.undo.undo()
    const undone = runtime.snapshot().nodes.find((node) => node.id === nodeId)
    expect(undone?.data.nodeType).toBe('image_generation')
    if (undone?.data.nodeType === 'image_generation') {
      expect(undone.data.config.task?.prompt).toBe('before')
      expect(undone.data.mediaSlots?.inputImages?.[0]?.id).toBe('slot_1')
    }
  } finally {
    disposeRuntime(runtime)
  }
})

test('group graph commands preserve React Flow parent semantics and group sizing', () => {
  const runtime = createRegisteredRuntime('workflow_yjs_group_commands_spec', 3)

  try {
    const groupId =
      workflowYjsCommands.groupGraphNodes(
        { edges: runtime.fixture.edges, nodes: runtime.fixture.nodes, workflowId: runtime.workflowId },
        ['perf_node_0', 'perf_node_1'],
        'flow_group',
      ) ?? 'missing_group'
    const grouped = runtime.snapshot()
    const group = grouped.nodes.find((node) => node.id === groupId)
    const groupedChild = grouped.nodes.find((node) => node.id === 'perf_node_1')

    expect(groupId).not.toBe('missing_group')
    expect(group?.data.nodeType).toBe('flow_group')
    const groupedChildren = grouped.nodes.filter((node) => node.parentId === groupId)
    const childLeft = Math.min(...groupedChildren.map((node) => node.position.x))
    const childTop = Math.min(...groupedChildren.map((node) => node.position.y))
    const childRight = Math.max(...groupedChildren.map((node) => {
      const bounds = getWorkflowNodeBounds(node, node.position)
      return bounds.right
    }))
    const childBottom = Math.max(...groupedChildren.map((node) => {
      const bounds = getWorkflowNodeBounds(node, node.position)
      return bounds.bottom
    }))
    expect({ height: group?.height, width: group?.width }).toEqual({
      height: childBottom - childTop + WORKFLOW_GROUP_PADDING_TOP + WORKFLOW_GROUP_PADDING_BOTTOM,
      width: childRight - childLeft + WORKFLOW_GROUP_PADDING_X * 2,
    })
    expect(groupedChild?.parentId).toBe(groupId)
    expect(groupedChild?.extent).toBe('parent')

    const attachedIds = workflowYjsCommands.addNodesToGroup(
      { edges: grouped.edges, nodes: grouped.nodes, workflowId: runtime.workflowId },
      groupId,
      ['perf_node_2'],
      { absolutePositionsByNodeId: { perf_node_2: { x: 120, y: 120 } } },
    )
    const afterAttach = runtime.snapshot()
    const attachedNode = afterAttach.nodes.find((node) => node.id === 'perf_node_2')
    const groupAfterAttach = afterAttach.nodes.find((node) => node.id === groupId)

    expect(attachedIds).toEqual(['perf_node_2'])
    expect(attachedNode?.parentId).toBe(groupId)
    expect(attachedNode?.extent).toBe('parent')
    if (attachedNode && groupAfterAttach) {
      const attachedBounds = getWorkflowNodeBounds(attachedNode, attachedNode.position)
      expect(attachedBounds.left).toBeGreaterThanOrEqual(0)
      expect(attachedBounds.top).toBeGreaterThanOrEqual(0)
      expect(attachedBounds.right).toBeLessThanOrEqual(groupAfterAttach.width ?? 0)
      expect(attachedBounds.bottom).toBeLessThanOrEqual(groupAfterAttach.height ?? 0)
    }

    const scopedTextId = workflowYjsCommands.addNode(
      { edges: afterAttach.edges, nodes: afterAttach.nodes, workflowId: runtime.workflowId },
      'text',
      undefined,
      { parentId: groupId, position: { x: (groupAfterAttach?.position.x ?? 0) + 80, y: (groupAfterAttach?.position.y ?? 0) + 90 } },
    )
    const afterScopedText = runtime.snapshot()
    const scopedText = afterScopedText.nodes.find((node) => node.id === scopedTextId)
    expect(scopedText?.parentId).toBe(groupId)
    expect(scopedText?.extent).toBe('parent')
    expect(scopedText?.position.x ?? -1).toBeGreaterThanOrEqual(0)
    expect(scopedText?.position.y ?? -1).toBeGreaterThanOrEqual(0)

    const nestedGroupId = workflowYjsCommands.groupGraphNodes(
      { edges: afterScopedText.edges, nodes: afterScopedText.nodes, workflowId: runtime.workflowId },
      ['perf_node_2', scopedTextId],
      'node_group',
    )
    expect(nestedGroupId).toBeUndefined()

    const scopedImageId = workflowYjsCommands.addMediaGenerationNode(
      { edges: afterScopedText.edges, nodes: afterScopedText.nodes, workflowId: runtime.workflowId },
      {
        nodeType: 'image_generation',
        parentId: groupId,
        position: { x: (groupAfterAttach?.position.x ?? 0) + 1_820, y: (groupAfterAttach?.position.y ?? 0) + 1_240 },
        task: {
          kind: 'image_generation',
          model: 'gemini-3.1-flash-image-preview',
          params: { aspectRatio: '1:1', count: 1, imageSize: '1K' },
          prompt: 'Scoped image inside group',
          provider: 'google',
        },
      },
    )
    const afterScopedImage = runtime.snapshot()
    const scopedImage = afterScopedImage.nodes.find((node) => node.id === scopedImageId)
    const groupAfterScopedImage = afterScopedImage.nodes.find((node) => node.id === groupId)

    expect(scopedImage?.parentId).toBe(groupId)
    expect(scopedImage?.extent).toBe('parent')
    if (scopedImage && groupAfterScopedImage) {
      const scopedBounds = getWorkflowNodeBounds(scopedImage, scopedImage.position)
      expect(scopedBounds.right).toBeLessThanOrEqual(groupAfterScopedImage.width ?? 0)
      expect(scopedBounds.bottom).toBeLessThanOrEqual(groupAfterScopedImage.height ?? 0)
    }

    const groupBeforeChildMove = afterAttach.nodes.find((node) => node.id === groupId)
    workflowYjsCommands.commitNodeFrames(
      { edges: afterAttach.edges, nodes: afterAttach.nodes, workflowId: runtime.workflowId },
      [
        { nodeId: 'perf_node_2', position: { x: 1_160, y: 540 } },
        { nodeId: groupId, height: 868, width: 1_578 },
      ],
    )
    const afterChildMove = runtime.snapshot()
    const groupAfterChildMove = afterChildMove.nodes.find((node) => node.id === groupId)
    const movedChild = afterChildMove.nodes.find((node) => node.id === 'perf_node_2')

    expect(groupAfterChildMove?.width ?? 0).toBeGreaterThan(groupBeforeChildMove?.width ?? 0)
    expect(groupAfterChildMove?.height ?? 0).toBeGreaterThan(groupBeforeChildMove?.height ?? 0)
    if (movedChild && groupAfterChildMove) {
      const movedBounds = getWorkflowNodeBounds(movedChild, movedChild.position)
      expect(movedBounds.left).toBeGreaterThanOrEqual(0)
      expect(movedBounds.top).toBeGreaterThanOrEqual(0)
      expect(movedBounds.right).toBeLessThanOrEqual(groupAfterChildMove.width ?? 0)
      expect(movedBounds.bottom).toBeLessThanOrEqual(groupAfterChildMove.height ?? 0)
    }

    workflowYjsCommands.commitNodeFrames(
      { edges: afterChildMove.edges, nodes: afterChildMove.nodes, workflowId: runtime.workflowId },
      [{ nodeId: 'perf_node_2', position: { x: 0, y: 0 } }],
    )
    const afterTopLeftMove = runtime.snapshot()
    const groupAfterTopLeftMove = afterTopLeftMove.nodes.find((node) => node.id === groupId)
    const topLeftMovedChild = afterTopLeftMove.nodes.find((node) => node.id === 'perf_node_2')

    if (topLeftMovedChild) {
      const topLeftBounds = getWorkflowNodeBounds(topLeftMovedChild, topLeftMovedChild.position)
      expect(topLeftBounds.left).toBeGreaterThanOrEqual(0)
      expect(topLeftBounds.top).toBeGreaterThanOrEqual(0)
    }
    expect((groupAfterTopLeftMove?.position.x ?? 0) + (groupAfterTopLeftMove?.width ?? 0)).toBeGreaterThanOrEqual(
      (groupAfterChildMove?.position.x ?? 0) + (groupAfterChildMove?.width ?? 0),
    )
    expect((groupAfterTopLeftMove?.position.y ?? 0) + (groupAfterTopLeftMove?.height ?? 0)).toBeGreaterThanOrEqual(
      (groupAfterChildMove?.position.y ?? 0) + (groupAfterChildMove?.height ?? 0),
    )

    workflowYjsCommands.convertGroupNodeType(
      { edges: afterTopLeftMove.edges, nodes: afterTopLeftMove.nodes, workflowId: runtime.workflowId },
      groupId,
      'node_group',
    )
    const downgraded = runtime.snapshot()
    const downgradedGroup = downgraded.nodes.find((node) => node.id === groupId)
    const downgradedChild = downgraded.nodes.find((node) => node.id === 'perf_node_1')
    expect(downgradedGroup?.data.nodeType).toBe('node_group')
    if (
      downgradedChild?.data.nodeType === 'image_generation' &&
      downgradedChild.data.mediaSlots?.inputImages?.[0]?.source.type === 'node_output'
    ) {
      expect(downgradedChild.data.mediaSlots.inputImages[0].source.resolve).toBe('current_media')
    }

    workflowYjsCommands.convertGroupNodeType(
      { edges: downgraded.edges, nodes: downgraded.nodes, workflowId: runtime.workflowId },
      groupId,
      'flow_group',
    )
    const upgraded = runtime.snapshot()
    const upgradedChild = upgraded.nodes.find((node) => node.id === 'perf_node_1')
    if (
      upgradedChild?.data.nodeType === 'image_generation' &&
      upgradedChild.data.mediaSlots?.inputImages?.[0]?.source.type === 'node_output'
    ) {
      const source = upgradedChild.data.mediaSlots.inputImages[0].source
      expect(source.resolve).toBe('run_output')
      if (source.resolve === 'run_output') {
        expect(source.selector).toBeDefined()
      }
    }

    workflowYjsCommands.ungroupGraphNode(
      { edges: upgraded.edges, nodes: upgraded.nodes, workflowId: runtime.workflowId },
      groupId,
    )
    const ungrouped = runtime.snapshot()
    expect(ungrouped.nodes.some((node) => node.id === groupId)).toBe(false)
    expect(ungrouped.nodes.some((node) => node.parentId === groupId)).toBe(false)
    const ungroupedChild = ungrouped.nodes.find(node => node.id === 'perf_node_1')
    expect(ungroupedChild?.data.nodeType === 'image_generation' && ungroupedChild.data.mediaSlots?.inputImages?.[0]?.source)
      .toEqual({ type: 'node_output', nodeId: 'perf_node_0', resolve: 'current_media' })

    const deleteGroupId =
      workflowYjsCommands.groupGraphNodes(
        { edges: ungrouped.edges, nodes: ungrouped.nodes, workflowId: runtime.workflowId },
        ['perf_node_0', 'perf_node_1'],
        'node_group',
      ) ?? 'missing_delete_group'
    expect(deleteGroupId).not.toBe('missing_delete_group')
    const beforeDelete = runtime.snapshot()
    workflowYjsCommands.removeGraphNodes(
      { edges: beforeDelete.edges, nodes: beforeDelete.nodes, workflowId: runtime.workflowId },
      [deleteGroupId],
    )
    const afterDelete = runtime.snapshot()
    expect(afterDelete.nodes.some((node) => node.id === deleteGroupId)).toBe(false)
    expect(afterDelete.nodes.some((node) => node.parentId === deleteGroupId)).toBe(false)
    expect(afterDelete.nodes.some((node) => node.id === 'perf_node_0')).toBe(true)
    expect(afterDelete.nodes.some((node) => node.id === 'perf_node_1')).toBe(true)

    const resizeGroupId =
      workflowYjsCommands.groupGraphNodes(
        { edges: afterDelete.edges, nodes: afterDelete.nodes, workflowId: runtime.workflowId },
        ['perf_node_0', 'perf_node_1'],
        'node_group',
      ) ?? 'missing_resize_group'
    expect(resizeGroupId).not.toBe('missing_resize_group')
    const beforeResize = runtime.snapshot()
    workflowYjsCommands.commitNodeFrames(
      { edges: beforeResize.edges, nodes: beforeResize.nodes, workflowId: runtime.workflowId },
      [{ height: 820, nodeId: resizeGroupId, width: 1_420 }],
    )
    const afterResize = runtime.snapshot()
    const resizeGroupAfter = afterResize.nodes.find((node) => node.id === resizeGroupId)
    expect(resizeGroupAfter?.width ?? 0).toBeGreaterThanOrEqual(1_420)
    expect(resizeGroupAfter?.height ?? 0).toBeGreaterThanOrEqual(820)

    workflowYjsCommands.detachGraphNodes(
      { edges: afterResize.edges, nodes: afterResize.nodes, workflowId: runtime.workflowId },
      ['perf_node_1'],
    )
    const afterDetach = runtime.snapshot()
    const resizeGroupAfterDetach = afterDetach.nodes.find((node) => node.id === resizeGroupId)
    expect(resizeGroupAfterDetach?.width).toBe(resizeGroupAfter?.width)
    expect(resizeGroupAfterDetach?.height).toBe(resizeGroupAfter?.height)

    workflowYjsCommands.fitGroupNodeToChildren(
      { edges: afterDetach.edges, nodes: afterDetach.nodes, workflowId: runtime.workflowId },
      resizeGroupId,
    )
    const afterManualFit = runtime.snapshot()
    const fitGroupAfterManualFit = afterManualFit.nodes.find((node) => node.id === resizeGroupId)
    const remainingChild = afterManualFit.nodes.find((node) => node.id === 'perf_node_0')
    expect(fitGroupAfterManualFit?.width ?? Number.POSITIVE_INFINITY).toBeLessThan(resizeGroupAfterDetach?.width ?? 0)
    if (remainingChild && fitGroupAfterManualFit) {
      const remainingBounds = getWorkflowNodeBounds(remainingChild, remainingChild.position)
      expect(remainingBounds.left).toBeGreaterThanOrEqual(0)
      expect(remainingBounds.top).toBeGreaterThanOrEqual(0)
      expect(remainingBounds.right).toBeLessThanOrEqual(fitGroupAfterManualFit.width ?? 0)
      expect(remainingBounds.bottom).toBeLessThanOrEqual(fitGroupAfterManualFit.height ?? 0)
    }
  } finally {
    disposeRuntime(runtime)
  }
})

test('connected media generation commands create node, slot, and edge in one transaction', () => {
  const runtime = createRegisteredRuntime('workflow_yjs_connected_node_spec', 2)

  try {
    const beforeConnect = runtime.snapshot()
    const connectedNodeId = workflowYjsCommands.addConnectedMediaGenerationNode(
      { edges: beforeConnect.edges, nodes: beforeConnect.nodes, workflowId: runtime.workflowId },
      {
        nodeType: 'image_generation',
        position: { x: 420, y: 180 },
        sourceId: 'perf_node_0',
        sourceHandle: 'source',
        task: {
          kind: 'image_generation',
          model: 'gemini-3.1-flash-image-preview',
          params: { aspectRatio: '1:1', count: 1, imageSize: '1K' },
          prompt: 'Connected from an open connection',
          provider: 'google',
        },
      },
    )
    expect(connectedNodeId).toBeDefined()

    const afterConnect = runtime.snapshot()
    const connectedNode = afterConnect.nodes.find((node) => node.id === connectedNodeId)
    expect(connectedNode?.data.nodeType).toBe('image_generation')
    if (connectedNode?.data.nodeType === 'image_generation') {
      expect(connectedNode.data.mediaSlots?.inputImages?.[0]?.source.type).toBe('node_output')
      if (connectedNode.data.mediaSlots?.inputImages?.[0]?.source.type === 'node_output') {
        expect(connectedNode.data.mediaSlots.inputImages[0].source.nodeId).toBe('perf_node_0')
      }
    }
    expect(afterConnect.edges.some((edge) => edge.source === 'perf_node_0' && edge.target === connectedNodeId)).toBe(true)
  } finally {
    disposeRuntime(runtime)
  }
})

test('local upload nodes persist managed media and connect as direct media-object inputs', () => {
  const runtime = createRegisteredRuntime('workflow_yjs_local_upload_spec', 1)

  try {
    const localNodeId = workflowYjsCommands.addNode(
      { edges: runtime.fixture.edges, nodes: runtime.fixture.nodes, workflowId: runtime.workflowId },
      'local_upload',
    )
    const afterAdd = runtime.snapshot()
    workflowYjsCommands.setLocalUploadMedia(
      { edges: afterAdd.edges, nodes: afterAdd.nodes, workflowId: runtime.workflowId },
      localNodeId,
      {
        kind: 'image',
        mediaObjectId: 'media_local_image',
        mimeType: 'image/png',
        name: 'local.png',
      },
    )
    const afterUpload = runtime.snapshot()
    const localNode = afterUpload.nodes.find((node) => node.id === localNodeId)
    expect(localNode?.data.nodeType).toBe('local_upload')
    if (localNode?.data.nodeType === 'local_upload') {
      expect(localNode.data.config.mediaObjectId).toBe('media_local_image')
    }

    workflowYjsCommands.addMediaConnection(
      { edges: afterUpload.edges, nodes: afterUpload.nodes, workflowId: runtime.workflowId },
      { sourceId: localNodeId, targetId: 'perf_node_0' },
    )
    const connected = runtime.snapshot()
    const target = connected.nodes.find((node) => node.id === 'perf_node_0')
    expect(connected.edges.some((edge) => edge.source === localNodeId && edge.target === 'perf_node_0')).toBe(true)
    if (target?.data.nodeType === 'image_generation') {
      expect(target.data.mediaSlots?.inputImages?.[0]?.source).toEqual({
        mediaObjectId: 'media_local_image',
        type: 'media_object',
      })
    }

    workflowYjsCommands.setLocalUploadMedia(
      { edges: connected.edges, nodes: connected.nodes, workflowId: runtime.workflowId },
      localNodeId, { kind: 'video', mediaObjectId: 'wrong-kind' },
    )
    expect(runtime.snapshot().nodes.find(node => node.id === localNodeId)?.data.config)
      .toEqual(connected.nodes.find(node => node.id === localNodeId)?.data.config)
    workflowYjsCommands.setLocalUploadMedia(
      { edges: connected.edges, nodes: connected.nodes, workflowId: runtime.workflowId },
      localNodeId, { kind: 'image', mediaObjectId: 'media_local_image', width: 600, height: 900 },
    )
    const dimensionsOnly = runtime.snapshot()
    const unchangedTarget = dimensionsOnly.nodes.find(node => node.id === 'perf_node_0')
    expect(unchangedTarget).toEqual(connected.nodes.find(node => node.id === 'perf_node_0'))

    workflowYjsCommands.setLocalUploadMedia(
      { edges: connected.edges, nodes: connected.nodes, workflowId: runtime.workflowId },
      localNodeId,
      { kind: 'image', mediaObjectId: 'media_replacement', name: 'replacement.png' },
    )
    const replaced = runtime.snapshot()
    const replacedTarget = replaced.nodes.find((node) => node.id === 'perf_node_0')
    if (replacedTarget?.data.nodeType === 'image_generation') {
      expect(replacedTarget.data.mediaSlots?.inputImages?.[0]?.source).toEqual({
        mediaObjectId: 'media_replacement',
        type: 'media_object',
      })
    }
  } finally {
    disposeRuntime(runtime)
  }
})

test('managed plan nodes upsert in place, retain output, and protect later hand edits', () => {
  const runtime = createRegisteredRuntime('workflow_yjs_plan_upsert_spec', 0)

  const managedNode = (prompt: string, planId: string, position: { x: number; y: number }): WorkflowCanvasNode => ({
    data: {
      config: {
        planItemRef: { identityKey: 'shot:doc_1:sh_a1b2', planId },
        origin: { kind: 'shot', documentId: 'doc_1', shotId: 'sh_a1b2' },
        task: {
          kind: 'video_generation',
          model: 'dev-video',
          params: {},
          prompt,
          provider: 'dev',
        },
      },
      mediaSlots: {},
      nodeType: 'video_generation',
      title: 'Shot 1',
    },
    id: 'plan_node_stable_shot',
    position,
    type: 'video_generation',
    width: 390,
  })

  try {
    const first = managedNode('First generated prompt', 'plan_1', { x: 120, y: 240 })
    if (first.data.nodeType === 'video_generation') {
      first.data.mediaView = { outputResourceId: 'resource_1', taskId: 'task_1' }
    }
    workflowYjsCommands.insertPlanSubgraph(
      { edges: [], nodes: [], workflowId: runtime.workflowId },
      { edges: [], nodes: [first] },
    )

    const afterFirst = runtime.snapshot()
    workflowYjsCommands.insertPlanSubgraph(
      { ...afterFirst, workflowId: runtime.workflowId },
      { edges: [], nodes: [managedNode('Revised generated prompt', 'plan_2', { x: 900, y: 900 })] },
    )

    const afterUpsert = runtime.snapshot()
    expect(afterUpsert.nodes).toHaveLength(1)
    const updated = afterUpsert.nodes[0]
    expect(updated?.position).toEqual({ x: 120, y: 240 })
    expect(updated?.data.nodeType).toBe('video_generation')
    if (updated?.data.nodeType === 'video_generation') {
      expect(updated.data.config.task?.prompt).toBe('Revised generated prompt')
      expect(updated.data.config.planItemRef?.planId).toBe('plan_2')
      expect(updated.data.config.origin).toEqual({ kind: 'shot', documentId: 'doc_1', shotId: 'sh_a1b2' })
      expect(nodeInputDigest(updated)).not.toBe(nodeInputDigest(first))
      expect(updated.data.mediaView).toEqual({ outputResourceId: 'resource_1', taskId: 'task_1' })
    }

    workflowYjsCommands.setNodeTaskPrompt(
      { ...afterUpsert, workflowId: runtime.workflowId },
      'plan_node_stable_shot',
      'User-authored prompt',
    )
    const afterHandEdit = runtime.snapshot()
    const protectedReport = workflowYjsCommands.insertPlanSubgraph(
      { ...afterHandEdit, workflowId: runtime.workflowId },
      { edges: [], nodes: [managedNode('Third generated prompt', 'plan_3', { x: 0, y: 0 })] },
    )
    expect(protectedReport.skippedHandEditedNodeIds).toEqual(['plan_node_stable_shot'])

    const protectedNode = runtime.snapshot().nodes[0]
    expect(protectedNode?.data.nodeType).toBe('video_generation')
    if (protectedNode?.data.nodeType === 'video_generation') {
      expect(protectedNode.data.config.task?.prompt).toBe('User-authored prompt')
      expect(protectedNode.data.config.planItemRef).toBeUndefined()
    }
  } finally {
    disposeRuntime(runtime)
  }
})

test('managed item nodes removed by a later plan are reported as orphans', () => {
  const runtime = createRegisteredRuntime('workflow_yjs_plan_orphan_spec', 0)
  const node = (id: string): WorkflowCanvasNode => ({
    data: {
      config: {
        planItemRef: { identityKey: 'shot:doc_1:sh_a1b2', planId: 'plan_1' },
        task: { kind: 'image_generation', model: 'dev-image', params: {}, prompt: id, provider: 'dev' },
      },
      mediaSlots: {},
      nodeType: 'image_generation',
      title: id,
    },
    id,
    position: { x: 0, y: 0 },
    type: 'image_generation',
  })
  try {
    workflowYjsCommands.insertPlanSubgraph(
      { edges: [], nodes: [], workflowId: runtime.workflowId },
      { edges: [], nodes: [node('fallback'), node('final')] },
    )
    const current = runtime.snapshot()
    const report = workflowYjsCommands.insertPlanSubgraph(
      { ...current, workflowId: runtime.workflowId },
      { edges: [], nodes: [node('final')] },
    )
    expect(report.orphanNodeIds).toEqual(['fallback'])
    expect(runtime.snapshot().nodes.map((item) => item.id).sort()).toEqual(['fallback', 'final'])
  } finally {
    disposeRuntime(runtime)
  }
})

test('single-shot insertion adds a later shared image in one undo step without orphaning its owner shot', () => {
  const runtime = createRegisteredRuntime('workflow_yjs_shared_image_spec', 0)
  const node = (key: string, nodeType: 'image_generation' | 'video_generation'): PlanNode => ({
    key, nodeType, title: key, mediaSlots: [], prompt: key, promptMentions: [],
    taskDraft: { kind: nodeType, model: nodeType === 'image_generation' ? 'dev-image' : 'dev-video',
      params: {}, prompt: key, provider: 'dev' },
  })
  const item = (key: string, nodes: PlanNode[]): PlanItem => ({
    key, nodes, edges: [], status: 'planned', title: key,
    identity: { kind: 'shot', documentId: 'doc_1', shotId: key },
    report: { adjustments: [], blockedRefs: [], issues: [] },
  })
  const consumer = node('shot-1-video', 'video_generation')
  consumer.mediaSlots = [{ key: 'scene-reference', label: 'Scene', order: 0, required: true,
    slot: 'referenceImages', source: { type: 'plan_node_output', nodeKey: 'shared-image' } }]
  const items = [item('shot-1', [consumer]), item('shot-2', [node('shared-image', 'image_generation'), node('shot-2-video', 'video_generation')])]
  try {
    const full = planItemsToCanvasInsert(items, [], { projectionId: 'plan_1' })
    const original = full.nodes.filter(node => node.data.nodeType === 'flow_group' || node.data.title === 'shot-2-video')
    workflowYjsCommands.insertPlanSubgraph(
      { ...runtime.snapshot(), workflowId: runtime.workflowId }, { nodes: original, edges: [] },
    )
    const before = runtime.snapshot()
    const conversion = planItemsToCanvasInsert(items, before.nodes, { projectionId: 'plan_1', itemKeys: ['shot-1'] })
    const result = workflowYjsCommands.insertPlanSubgraph(
      { ...before, workflowId: runtime.workflowId },
      { nodes: conversion.nodes, edges: conversion.edges, completeItemIdentityKeys: conversion.report.completeItemIdentityKeys },
    )
    expect(result.orphanNodeIds).toEqual([])
    expect(result.insertedNodeIds).toHaveLength(2)
    const after = runtime.snapshot()
    expect(after.nodes.filter(node => node.data.nodeType === 'video_generation')).toHaveLength(2)
    expect(after.nodes.filter(node => node.data.nodeType === 'image_generation')).toHaveLength(1)
    expect(collectWorkflowCanvasGraphViolations(after.nodes, after.edges)).toEqual([])
    const priorVideo = before.nodes.find(node => node.data.title === 'shot-2-video')!
    expect(after.nodes.find(node => node.id === priorVideo.id)?.data).toEqual(priorVideo.data)
    getWorkflowYjsRuntimeForWorkflow(runtime.workflowId)!.undo.undo()
    expect(runtime.snapshot()).toEqual(before)
  } finally {
    disposeRuntime(runtime)
  }
})

const assetChainItem = (key: string, assetId: string, variantId: string, source?: string): PlanItem => ({
  key, title: key, identity: { kind: 'asset_variant', variantId }, status: 'planned',
  report: { adjustments: [], blockedRefs: [], issues: [] },
  edges: source ? [{ fromNodeKey: source, toNodeKey: key }] : [],
  nodes: [{ key, title: key, nodeType: 'image_generation', prompt: key, promptMentions: [],
    taskDraft: { kind: 'image_generation', provider: 'dev', model: 'dev-image', prompt: key, params: {} },
    assetBinding: { storyAssetId: assetId, variantId, refKey: `char_${assetId}` },
    mediaSlots: source ? [{ key: 'source', order: 0, slot: 'inputImages', required: true, source: { type: 'plan_node_output', nodeKey: source } }] : [],
  }],
})

test('an asset with several states forms its own group, a lone image does not, and references, outputs and reinsertion hold', () => {
  const runtime = createRegisteredRuntime('workflow_asset_chain', 0)
  try {
    const items = [assetChainItem('base', 'hero', 'hero-base'), assetChainItem('officer', 'hero', 'hero-officer', 'base'),
      assetChainItem('view', 'hero', 'hero-view', 'officer'), assetChainItem('scene', 'school', 'school-base', 'view'),
      assetChainItem('prop', 'pen', 'pen-base')]
    const conversion = planItemsToCanvasInsert(items, [], { projectionId: 'asset-plan' })
    workflowYjsCommands.insertPlanSubgraph({ ...runtime.snapshot(), workflowId: runtime.workflowId }, conversion)
    const first = runtime.snapshot()
    const groups = first.nodes.filter(node => node.data.nodeType === 'flow_group')
    expect(groups).toHaveLength(1)
    const byTitle = (title: string) => first.nodes.find(node => node.data.title === title && node.data.nodeType === 'image_generation')!
    expect(new Set(['base', 'officer', 'view'].map(title => byTitle(title).parentId)).size).toBe(1)
    expect(byTitle('base').parentId).toBe(groups[0]!.id)
    expect(byTitle('scene').parentId).toBeUndefined()
    expect(byTitle('prop').parentId).toBeUndefined()
    const group = groups.find(node => node.id === byTitle('base').parentId)!
    expect(group.data.config).toEqual({ assetIds: ['hero'] })
    for (const title of ['officer', 'view', 'scene']) {
      const node = byTitle(title)
      if (node.data.nodeType !== 'image_generation') throw new Error('Expected image')
      const source = node.data.mediaSlots?.inputImages?.[0]?.source
      expect(source?.type).toBe('node_output')
      if (source?.type === 'node_output') expect(source.resolve).toBe('run_output')
    }
    expect(collectWorkflowCanvasGraphViolations(first.nodes, first.edges)).toEqual([])
    const base = byTitle('base')
    if (base.data.nodeType !== 'image_generation') throw new Error('Expected image')
    base.data.mediaView = { taskId: 'existing-task', outputResourceId: 'existing-image' }
    delete base.data.config.assetBinding // successful binding clears the pending binding
    const oldOfficer = byTitle('officer')
    if (oldOfficer.data.nodeType !== 'image_generation') throw new Error('Expected image')
    oldOfficer.data.mediaView = { taskId: 'officer-task', outputResourceId: 'officer-image' }
    oldOfficer.data.mediaSlots!.inputImages![0]!.source = { type: 'node_output', nodeId: base.id, resolve: 'current_media' }
    importWorkflowSnapshotToYjs(runtime.y, first)
    const again = planItemsToCanvasInsert(items, runtime.snapshot().nodes, { projectionId: 'asset-plan' })
    workflowYjsCommands.insertPlanSubgraph({ ...runtime.snapshot(), workflowId: runtime.workflowId }, again)
    const second = runtime.snapshot()
    expect(second.nodes.map(node => node.id).sort()).toEqual(first.nodes.map(node => node.id).sort())
    expect(second.edges).toHaveLength(first.edges.length)
    const retained = second.nodes.find(node => node.id === base.id)!
    if (retained.data.nodeType !== 'image_generation') throw new Error('Expected image')
    expect(retained.data.mediaView).toEqual(base.data.mediaView)
    expect(nodeInputDigest(retained)).toBe(nodeInputDigest(base))
    expect(retained.data.config.planItemRef?.storyAssetId).toBe('hero')
    const upgradedOfficer = second.nodes.find(node => node.id === oldOfficer.id)!
    if (upgradedOfficer.data.nodeType !== 'image_generation') throw new Error('Expected image')
    // Regrouping changes where the base image is resolved, not the image the officer uses.
    expect(nodeInputDigest(upgradedOfficer)).toBe(nodeInputDigest(oldOfficer))
    expect(upgradedOfficer.data.mediaView).toEqual(oldOfficer.data.mediaView)
  } finally { disposeRuntime(runtime) }
})

test('a later asset plan merges old groups and includes completed nodes with cleared pending bindings', () => {
  const runtime = createRegisteredRuntime('workflow_asset_group_migration', 0)
  try {
    const first = [assetChainItem('base', 'hero', 'base'), assetChainItem('officer', 'hero', 'officer', 'base')]
    const initial = planItemsToCanvasInsert(first, [], { projectionId: 'old-plan' })
    workflowYjsCommands.insertPlanSubgraph({ ...runtime.snapshot(), workflowId: runtime.workflowId }, initial)
    const old = runtime.snapshot()
    const baseId = initial.report.nodeIdByPlanKey.get('base')!
    const officerId = initial.report.nodeIdByPlanKey.get('officer')!
    const base = old.nodes.find(node => node.id === baseId)!
    const officer = old.nodes.find(node => node.id === officerId)!
    const oldGroup = old.nodes.find(node => node.id === base.parentId)!
    const splitGroup = { ...oldGroup, id: 'legacy-state-group', data: { ...oldGroup.data, config: {} } } as WorkflowCanvasNode
    officer.parentId = splitGroup.id
    for (const node of [base, officer]) if (node.data.nodeType === 'image_generation') delete node.data.config.assetBinding
    importWorkflowSnapshotToYjs(runtime.y, { ...old, nodes: [...old.nodes, splitGroup] })
    const nextItem = assetChainItem('new-view', 'hero', 'view')
    nextItem.nodes[0]!.mediaSlots = [{ key: 'source', order: 0, required: true, slot: 'inputImages', source: { type: 'canvas_node_output', nodeId: officerId } }]
    const next = planItemsToCanvasInsert([nextItem], runtime.snapshot().nodes, { projectionId: 'next-plan' })
    workflowYjsCommands.insertPlanSubgraph({ ...runtime.snapshot(), workflowId: runtime.workflowId }, next)
    const merged = runtime.snapshot()
    expect(merged.nodes.filter(node => node.data.nodeType === 'flow_group')).toHaveLength(1)
    expect(new Set(merged.nodes.filter(node => node.data.nodeType === 'image_generation').map(node => node.parentId)).size).toBe(1)
    expect(merged.nodes.some(node => node.id === splitGroup.id)).toBe(false)
    expect(collectWorkflowCanvasGraphViolations(merged.nodes, merged.edges)).toEqual([])
    getWorkflowYjsRuntimeForWorkflow(runtime.workflowId)!.undo.undo()
    expect(runtime.snapshot().nodes.some(node => node.id === splitGroup.id)).toBe(true)
  } finally { disposeRuntime(runtime) }
})

test('regrouping preserves an existing group with manual children and the selected reference index', () => {
  const runtime = createRegisteredRuntime('workflow_asset_manual_note', 0)
  try {
    const items = [assetChainItem('base', 'hero', 'base'), assetChainItem('state', 'hero', 'state', 'base')]
    const initial = planItemsToCanvasInsert(items, [], { projectionId: 'plan' })
    workflowYjsCommands.insertPlanSubgraph({ ...runtime.snapshot(), workflowId: runtime.workflowId }, initial)
    const before = runtime.snapshot()
    const base = before.nodes.find(node => node.id === initial.report.nodeIdByPlanKey.get('base'))!
    const state = before.nodes.find(node => node.id === initial.report.nodeIdByPlanKey.get('state'))!
    if (base.data.nodeType !== 'image_generation' || state.data.nodeType !== 'image_generation') throw new Error('Expected image')
    base.data.mediaView = { taskId: 'previous', outputIndex: 1 }
    state.data.mediaSlots!.inputImages![0]!.source = { type: 'node_output', nodeId: base.id, resolve: 'current_media' }
    const note: WorkflowCanvasNode = { id: 'manual-note', type: 'text', parentId: base.parentId!, extent: 'parent', position: { x: 32, y: 900 },
      data: { nodeType: 'text', title: 'Note', config: { text: 'Keep my note.' } } }
    importWorkflowSnapshotToYjs(runtime.y, { ...before, nodes: [...before.nodes, note] })
    const next = planItemsToCanvasInsert(items, runtime.snapshot().nodes, { projectionId: 'plan' })
    workflowYjsCommands.insertPlanSubgraph({ ...runtime.snapshot(), workflowId: runtime.workflowId }, next)
    const after = runtime.snapshot()
    expect(new Set(after.nodes.map(node => node.id)).size).toBe(after.nodes.length)
    expect(after.nodes.find(node => node.id === note.id)?.parentId).toBe(note.parentId)
    const target = after.nodes.find(node => node.id === state.id)!
    if (target.data.nodeType !== 'image_generation') throw new Error('Expected image')
    const source = target.data.mediaSlots?.inputImages?.[0]?.source
    expect(source?.type === 'node_output' && source.resolve === 'run_output' ? source.selector.index : undefined).toBe(1)
    expect(collectWorkflowCanvasGraphViolations(after.nodes, after.edges)).toEqual([])
  } finally { disposeRuntime(runtime) }
})

test('tidying a legacy mixed asset group preserves media and manual edits, is idempotent, scoped and undoable', () => {
  const runtime = createRegisteredRuntime('legacy_mixed_asset_tidy', 0)
  try {
    const section = createSectionGroupNode({ episodeId: 'episode-a', kind: 'episode_assets' }, 'Assets A', 0)
    const otherSection = createSectionGroupNode({ episodeId: 'episode-b', kind: 'episode_assets' }, 'Assets B', 1)
    otherSection.position = { x: 5000, y: 0 }
    const group = createWorkflowCanvasNode('flow_group', 0)
    group.id = 'legacy-mixed'; group.parentId = section.id
    if (group.data.nodeType !== 'flow_group') throw new Error('Expected group')
    group.data.config = { assetIds: ['hero', 'room'] }
    const items = [assetChainItem('hero-base', 'hero', 'hero-base'), assetChainItem('room-base', 'room', 'room-base', 'hero-base')]
    const conversion = planItemsToCanvasInsert(items, [], { projectionId: 'legacy' })
    const images = conversion.nodes.filter(node => node.data.nodeType === 'image_generation')
    for (const image of images) {
      image.parentId = group.id
      if (image.data.nodeType !== 'image_generation') throw new Error('Expected image')
      image.data.config.task!.prompt = 'Hand-edited prompt'
      image.data.mediaView = { taskId: `saved-${image.id}`, outputResourceId: `image-${image.id}`, outputIndex: 1 }
    }
    const note: WorkflowCanvasNode = { id: 'manual-note', type: 'text', parentId: group.id, position: { x: 30, y: 900 },
      data: { nodeType: 'text', title: 'Note', config: { text: 'Keep this note' } } }
    const otherGroup = { ...structuredClone(group), id: 'other-legacy', parentId: otherSection.id }
    const otherImage = { ...structuredClone(images.find(node => node.id === conversion.report.nodeIdByPlanKey.get('hero-base'))!), id: 'other-image', parentId: otherGroup.id }
    importWorkflowSnapshotToYjs(runtime.y, { nodes: [section, otherSection, group, ...images, note, otherGroup, otherImage], edges: conversion.edges })
    const before = runtime.snapshot()
    workflowYjsCommands.reflowSectionGroup({ ...before, workflowId: runtime.workflowId }, section.id)
    const after = runtime.snapshot()
    const changedImages = images.map(image => after.nodes.find(node => node.id === image.id)!)
    // Each identity has one image: both sit in the section itself, and the legacy group keeps only the note.
    expect(changedImages.map(node => node.parentId)).toEqual([section.id, section.id])
    const legacy = after.nodes.find(node => node.id === group.id)!
    if (legacy.data.nodeType !== 'flow_group') throw new Error('Expected group')
    expect(legacy.data.config.assetIds).toBeUndefined()
    for (const [index, image] of changedImages.entries()) {
      const original = images[index]!
      if (image.data.nodeType !== 'image_generation' || original.data.nodeType !== 'image_generation') throw new Error('Expected image')
      expect(image.data.config).toEqual(original.data.config)
      expect(image.data.mediaView).toEqual(original.data.mediaView)
    }
    expect(after.nodes.find(node => node.id === note.id)).toEqual(before.nodes.find(node => node.id === note.id))
    expect(after.nodes.find(node => node.id === otherGroup.id)).toEqual(before.nodes.find(node => node.id === otherGroup.id))
    expect(after.nodes.find(node => node.id === otherImage.id)).toEqual(before.nodes.find(node => node.id === otherImage.id))
    expect(after.edges).toEqual(before.edges)
    expect(collectWorkflowCanvasGraphViolations(after.nodes, after.edges)).toEqual([])
    workflowYjsCommands.reflowSectionGroup({ ...after, workflowId: runtime.workflowId }, section.id)
    expect(runtime.snapshot()).toEqual(after)
    getWorkflowYjsRuntimeForWorkflow(runtime.workflowId)!.undo.undo()
    expect(runtime.snapshot()).toEqual(before)
  } finally { disposeRuntime(runtime) }
})

test('video modes retain mixed uploads and connected images, their ordering, edges and undo state', () => {
  const runtime = createRegisteredRuntime('video_input_modes', 0)
  try {
    const local = createWorkflowCanvasNode('local_upload', 0)
    if (local.data.nodeType !== 'local_upload') throw new Error('upload fixture')
    local.data.config = { kind: 'image', mediaObjectId: 'uploaded-a' }
    const generated = createWorkflowCanvasNode('image_generation', 1)
    const spare = createWorkflowCanvasNode('local_upload', 2)
    if (spare.data.nodeType !== 'local_upload') throw new Error('upload fixture')
    spare.data.config = { kind: 'image', mediaObjectId: 'uploaded-c' }
    importWorkflowSnapshotToYjs(runtime.y, { nodes: [local, generated, spare], edges: [] })
    const stale = { nodes: [], edges: [], workflowId: runtime.workflowId }
    const id = workflowYjsCommands.addMediaGenerationNode(stale, { nodeType: 'video_generation', videoInputMode: 'frames',
      task: { kind: 'video_generation', provider: 'volcengine', model: 'doubao-seedance-2-0-260128', params: {}, prompt: 'Motion' } })
    for (const source of [local, generated, spare]) workflowYjsCommands.addMediaConnection(stale, { sourceId: source.id, targetId: id })
    const getVideo = () => {
      const node = runtime.snapshot().nodes.find(node => node.id === id)!
      if (node.data.nodeType !== 'video_generation') throw new Error('missing video')
      return node
    }
    const originalEdges = runtime.snapshot().edges
    expect(originalEdges).toHaveLength(3)
    const first = effectiveNodeMediaSlots(getVideo().data).firstFrame![0]!
    const last = effectiveNodeMediaSlots(getVideo().data).lastFrame![0]!
    expect(first.source).toEqual({ type: 'media_object', mediaObjectId: 'uploaded-a' })
    expect(last.source).toEqual({ type: 'node_output', nodeId: generated.id, resolve: 'current_media' })
    workflowYjsCommands.setVideoInputMode(stale, id, 'references')
    const refs = effectiveNodeMediaSlots(getVideo().data).referenceImages!
    expect(refs).toHaveLength(3)
    const reversed = refs.map(item => item.id).reverse()
    workflowYjsCommands.reorderSlotItems(stale, id, 'referenceImages', reversed)
    expect(effectiveNodeMediaSlots(getVideo().data).referenceImages!.map(item => item.id)).toEqual(reversed)
    workflowYjsCommands.setVideoInputMode(stale, id, 'frames')
    expect(effectiveNodeMediaSlots(getVideo().data).firstFrame![0]!.id).toBe(first.id)
    expect(effectiveNodeMediaSlots(getVideo().data).lastFrame![0]!.id).toBe(last.id)
    expect(runtime.snapshot().edges).toEqual(originalEdges)
    expect(collectWorkflowCanvasGraphViolations(runtime.snapshot().nodes, runtime.snapshot().edges)).toEqual([])
    getWorkflowYjsRuntimeForWorkflow(runtime.workflowId)!.undo.undo()
    expect(effectiveNodeMediaSlots(getVideo().data).referenceImages!.map(item => item.id)).toEqual(reversed)
    getWorkflowYjsRuntimeForWorkflow(runtime.workflowId)!.undo.redo()
    expect(effectiveNodeMediaSlots(getVideo().data).firstFrame![0]!.id).toBe(first.id)
    const beforePatch = getVideo()
    if (beforePatch.data.nodeType !== 'video_generation') throw new Error('video fixture')
    workflowYjsCommands.applyNodeFormPatch({ ...runtime.snapshot(), workflowId: runtime.workflowId }, id,
      { ...beforePatch.data.config.task!, prompt: 'Revised motion' }, effectiveNodeMediaSlots(beforePatch.data))
    expect(runtime.snapshot().edges).toHaveLength(3)
    workflowYjsCommands.setVideoInputMode(stale, id, 'references')
    expect(effectiveNodeMediaSlots(getVideo().data).referenceImages!.map(item => item.id)).toEqual(reversed)
    workflowYjsCommands.setVideoInputMode(stale, id, 'frames')
    workflowYjsCommands.setVideoFrame(stale, id, 'firstFrame', reversed[0]!)
    expect(effectiveNodeMediaSlots(getVideo().data).firstFrame![0]!.id).toBe(reversed[0]!)
    // Removing a projected frame must find its original retained slot and matching edge.
    workflowYjsCommands.removeSlotItem(stale, id, 'firstFrame', reversed[0]!)
    expect(effectiveNodeMediaSlots(getVideo().data).firstFrame).toEqual([])
    expect(runtime.snapshot().edges).toHaveLength(2)
    expect(collectWorkflowCanvasGraphViolations(runtime.snapshot().nodes, runtime.snapshot().edges)).toEqual([])
  } finally { disposeRuntime(runtime) }
})

test('a single connected image can start in reference mode, including inside an executable group', () => {
  const runtime = createRegisteredRuntime('video_single_reference', 0)
  try {
    const group = createWorkflowCanvasNode('flow_group', 0)
    const image = createWorkflowCanvasNode('image_generation', 1)
    image.parentId = group.id
    image.extent = 'parent'
    if (image.data.nodeType !== 'image_generation') throw new Error('image fixture')
    image.data.mediaView = { outputIndex: 2 }
    importWorkflowSnapshotToYjs(runtime.y, { nodes: [group, image], edges: [] })
    const id = workflowYjsCommands.addConnectedMediaGenerationNode({ ...runtime.snapshot(), workflowId: runtime.workflowId }, {
      nodeType: 'video_generation', videoInputMode: 'references', sourceId: image.id, position: { x: 500, y: 80 },
      task: { kind: 'video_generation', provider: 'volcengine', model: 'doubao-seedance-2-0-260128', params: {}, prompt: 'Motion' },
    })!
    const node = runtime.snapshot().nodes.find(node => node.id === id)!
    const item = effectiveNodeMediaSlots(node.data).referenceImages![0]!
    expect(item.source).toEqual({ type: 'node_output', nodeId: image.id, resolve: 'run_output',
      selector: { resourceKind: 'image', role: 'generated_image', index: 2 } })
    workflowYjsCommands.setVideoInputMode({ ...runtime.snapshot(), workflowId: runtime.workflowId }, id, 'frames')
    const frame = effectiveNodeMediaSlots(runtime.snapshot().nodes.find(node => node.id === id)!.data).firstFrame![0]!
    expect(frame.source).toEqual(item.source)
    expect(collectWorkflowCanvasGraphViolations(runtime.snapshot().nodes, runtime.snapshot().edges)).toEqual([])
  } finally { disposeRuntime(runtime) }
})

test('a connected video source starts a usable reference node regardless of the last image mode', () => {
  const runtime = createRegisteredRuntime('video_source_reference_mode', 0)
  try {
    const source = createWorkflowCanvasNode('local_upload', 0)
    if (source.data.nodeType !== 'local_upload') throw new Error('source fixture')
    source.data.config = { kind: 'video', mediaObjectId: 'uploaded-video' }
    importWorkflowSnapshotToYjs(runtime.y, { nodes: [source], edges: [] })
    const id = workflowYjsCommands.addConnectedMediaGenerationNode({ ...runtime.snapshot(), workflowId: runtime.workflowId }, {
      nodeType: 'video_generation', videoInputMode: 'frames', sourceId: source.id, position: { x: 500, y: 80 },
      task: { kind: 'video_generation', provider: 'volcengine', model: 'doubao-seedance-2-0-260128', params: {}, prompt: 'Motion' },
    })!
    const node = runtime.snapshot().nodes.find(node => node.id === id)!
    expect(effectiveNodeMediaSlots(node.data).referenceVideos![0]!.source).toEqual({ type: 'media_object', mediaObjectId: 'uploaded-video' })
    expect(node.data.nodeType === 'video_generation' && node.data.config.videoInput?.mode).toBe('references')
  } finally { disposeRuntime(runtime) }
})
