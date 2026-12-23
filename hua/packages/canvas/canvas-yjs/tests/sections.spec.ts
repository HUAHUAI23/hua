import { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PeerId, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { Context } from '@deepseek-ai/cordis'
import { collectSectionMemberIds, ensureSection, type CanvasOrigin } from '@hua/canvas'
import { CanvasSectionSchema, type CanvasNode } from '@hua/contracts'
import { newEdgeId, newNodeId, uuidv7 } from '@hua/ids'
import { expect, it, onTestFinished } from 'vitest'
import { openTestDatabase } from '../../../foundation/db/src/index.ts'
import { CANVAS_MIGRATIONS, CanvasRemoteController, CanvasServiceController, CanvasYjsProviderService } from '../src/index.ts'

const origin = { author: 'person', clientId: 'person' } as const
const other = { author: 'person', clientId: 'other' } as const
const section = CanvasSectionSchema.parse({ kind: 'episode_assets', episodeId: { scriptId: uuidv7(), episode: 1 } })

function setup() {
  const { database, cleanup } = openTestDatabase()
  database.registerMigrations('canvas', CANVAS_MIGRATIONS)
  const config = { snapshotUpdateThreshold: 50, snapshotIdleMs: 30_000, maxFrameBytes: 1_048_576, ackTimeoutMs: 30_000 }
  const provider = new CanvasYjsProviderService(database, config)
  const context = new Context()
  const canvas = new CanvasServiceController(context, provider)
  onTestFinished(async () => {
    await context.fiber.dispose()
    provider.dispose()
    cleanup()
  })
  const { id } = canvas.create({ title: 'Sections' })
  const ensure = (author: CanvasOrigin = origin) => ensureSection(canvas, id, section, 'Assets', author)
  const read = () => canvas.read(id)
  return { canvas, provider, id, ensure, read }
}

it('resolves the authoritative section without overwriting a rename or adding undo steps', () => {
  const { id, canvas, read, ensure } = setup()
  const groupId = ensure()
  canvas.apply(id, [{ op: 'update_node', nodeId: groupId, patch: { nodeType: 'node_group', title: 'Custom' } }], other)
  const before = read()
  expect(ensure(other)).toBe(groupId)
  expect(read()).toEqual(before)
  expect(read().nodes[0]?.data).toEqual({ nodeType: 'node_group', title: 'Custom', config: { section } })
  expect(() => canvas.apply(id, [{ op: 'ungroup', groupId }], origin)).toThrow()
  canvas.undo(id, other)
  expect(read().nodes[0]?.data.title).toBe('Assets')
  canvas.undo(id, origin)
  expect(read().nodes).toEqual([])
  canvas.redo(id, origin)
  expect(ensure()).toBe(groupId)
})

it('distinguishes kind, episode number and work within the same batch', () => {
  const { id, canvas, read } = setup()
  const { created } = canvas.apply(id, [
    section, section, { ...section, kind: 'episode_shots' as const },
    { ...section, episodeId: { ...section.episodeId, episode: 2 } },
    CanvasSectionSchema.parse({ ...section, episodeId: { scriptId: uuidv7(), episode: 1 } }),
  ].map((value, index) => ({ op: 'ensure_section', section: value, tempId: String(index), title: 'Group' })), origin)
  expect(created[0]).toBe(created[1])
  expect(new Set(Object.values(created)).size).toBe(4)
  expect(read().nodes).toHaveLength(4)
  canvas.undo(id, origin)
  expect(read().nodes).toEqual([])
})

it('keeps populated concurrent sections and references, removing only empty duplicates in one undo step', () => {
  const { canvas, provider, id, read, ensure } = setup()
  const empty = ensure(other)
  const small = newNodeId()
  const large = newNodeId()
  const linked = newNodeId()
  const nested = newNodeId()
  const child = newNodeId()
  const root = read().nodes[0]!
  const nodes: CanvasNode[] = [
    ...[small, large, linked].map(id => ({ ...root, id })),
    { ...root, id: nested, data: { nodeType: 'node_group', title: 'Nested' }, frame: { ...root.frame, parentId: large } },
    ...[nested, small].map(parentId => ({
      ...root, id: parentId === nested ? child : newNodeId(), data: { nodeType: 'text' as const, title: 'Note', text: '' },
      frame: { ...root.frame, parentId },
    })),
  ]
  provider.transact(id, other, [
    ...nodes.map(node => ({ kind: 'write_node' as const, node })),
    { kind: 'write_edge', edge: { id: newEdgeId(), kind: 'reference', source: linked, target: small } },
  ])
  const before = read()
  expect(ensure()).toBe(large)
  expect(read().nodes).toEqual(before.nodes.filter(node => node.id !== empty))
  expect(read().edges).toEqual(before.edges)
  expect(collectSectionMemberIds(read().nodes, large)).toEqual([large, nested, child])
  expect(collectSectionMemberIds(read().nodes, empty)).toEqual([])
  canvas.undo(id, origin)
  expect(read().nodes).toEqual(before.nodes)
  canvas.redo(id, origin)
  expect(read().nodes).toEqual(before.nodes.filter(node => node.id !== empty))
})

it('wraps direct children after the tallest item and restores all frames on undo', () => {
  const { id, canvas, ensure, read } = setup()
  const sectionId = ensure()
  const neighbour = ensureSection(canvas, id, { ...section, kind: 'episode_shots' }, 'Shots', other)
  const { created } = canvas.apply(id, [876, 390, 876].map((width, index) => ({
    op: 'add_node', tempId: String(index), node: { nodeType: 'image_generation', title: String(index) },
    frame: { position: { x: 0, y: 0 }, size: { width, height: index === 1 ? 292 : 388 } },
  })), other)
  const before = read()
  const nodeIds = Object.values(created)
  const insert = () => canvas.apply(id, [{ op: 'insert_section_nodes', sectionId, nodeIds }], origin)
  insert()
  const after = read()
  const frame = (nodeId: string) => after.nodes.find(n => n.id === nodeId)!.frame
  expect(nodeIds.map(nodeId => frame(nodeId).position)).toEqual([{ x: 152, y: 304 }, { x: 1268, y: 304 }, { x: 152, y: 932 }])
  expect(frame(sectionId).size).toEqual({ width: 1570, height: 1112 })
  expect(frame(neighbour).position.x).toBe(1930)
  expect(insert().seq).toBe(after.seq)
  canvas.undo(id, origin)
  expect(read().nodes).toEqual(before.nodes)
  canvas.redo(id, origin)
  expect(read().nodes).toEqual(after.nodes)
})

it('preserves the reflowed row when appending also shifts the section past its neighbour', () => {
  const { canvas, id, read } = setup()
  const { created } = canvas.apply(id, [
    { op: 'ensure_section', section, title: 'Assets', tempId: 'assets' },
    { op: 'ensure_section', section: { ...section, kind: 'episode_shots' }, title: 'Shots', tempId: 'shots' },
    { op: 'add_node', tempId: 'old', node: { nodeType: 'text', title: 'T' } },
    { op: 'insert_section_nodes', sectionTempId: 'shots', nodeIds: [], memberTempIds: ['old'] },
  ], origin)
  canvas.apply(id, [{ op: 'move', frames: {
    [created.assets!]: { position: { x: 500, y: 240 } },
    [created.old!]: { position: { x: 1376, y: 304 } },
  } }], origin)
  const before = read()
  const appended = canvas.apply(id, [
    { op: 'add_node', tempId: 'new', node: { nodeType: 'text', title: 'X' } },
    { op: 'insert_section_nodes', sectionId: created.shots!, nodeIds: [], memberTempIds: ['new'] },
  ], origin)
  const after = read()
  const positions = [created.shots, created.old, appended.created.new].map(nodeId =>
    after.nodes.find(node => node.id === nodeId)!.frame.position)
  expect(positions).toEqual([{ x: 1260, y: 240 }, { x: 1292, y: 304 }, { x: 1756, y: 304 }])
  canvas.undo(id, origin)
  expect(read().nodes).toEqual(before.nodes)
  canvas.redo(id, origin)
  expect(read().nodes).toEqual(after.nodes)
})

it('creates a section and lays out nested groups in one Agent call without flattening the flow', () => {
  const { canvas, id, read } = setup()
  const agent = { author: 'agent', sessionId: SessionId('session'), callId: 'insert' } as const
  canvas.bindSession(id, agent.sessionId)
  const result = canvas.apply(id, [
    { op: 'ensure_section', section, title: 'Section', tempId: 'section' },
    { op: 'add_node', tempId: 'a', node: { nodeType: 'image_generation', title: 'A' } },
    { op: 'add_node', tempId: 'b', node: { nodeType: 'video_generation', title: 'B' } },
    { op: 'group', nodeIds: [], memberTempIds: ['a', 'b'], kind: 'flow_group', tempId: 'flow' },
    { op: 'group', nodeIds: [], memberTempIds: ['flow'], kind: 'node_group', tempId: 'visual' },
    { op: 'insert_section_nodes', sectionTempId: 'section', nodeIds: [], memberTempIds: ['visual'] },
  ], agent)
  const { created } = result
  expect(result.seq).toBe(1)
  const after = read()
  const frame = (key: string) => after.nodes.find(n => n.id === created[key])!.frame
  expect(frame('visual').parentId).toBe(created.section)
  expect(frame('flow').parentId).toBe(created.visual)
  expect(frame('a').parentId).toBe(created.flow)
  expect(frame('b').position.x - frame('a').position.x).toBe(630)
  expect(collectSectionMemberIds(after.nodes, created.section!)).toHaveLength(5)
  expect(canvas.undoAgentCall(id, agent.callId)).toBe('undone')
  expect(read().nodes).toEqual([])
  expect(canvas.redoAgentCall(id, agent.callId)).toBe('available')
  expect(read().nodes).toEqual(after.nodes)
})

it('rejects nested sections and a foreign group member without a partial insert', () => {
  const { canvas, id, ensure, read } = setup()
  const sectionId = ensure()
  const otherId = ensureSection(canvas, id, { ...section, kind: 'episode_shots' }, 'Shots', other)
  const { created } = canvas.apply(id, [
    { op: 'add_node', node: { nodeType: 'text', title: 'Note' }, tempId: 'note' },
    { op: 'insert_section_nodes', sectionId, nodeIds: [], memberTempIds: ['note'] },
  ], origin)
  const before = read()
  for (const nodeId of [sectionId, otherId, created.note!]) {
    expect(() => canvas.apply(id, [
      { op: 'add_node', node: { nodeType: 'text', title: 'New' }, tempId: 'new' },
      { op: 'insert_section_nodes', sectionId: otherId, nodeIds: [nodeId], memberTempIds: ['new'] },
    ], origin)).toThrow()
    expect(read()).toEqual(before)
  }
})

it('keeps a flow before its sibling when appending to a mixed row', () => {
  const { canvas, id, ensure, read } = setup()
  const sectionId = ensure()
  const { created } = canvas.apply(id, [
    { op: 'add_node', tempId: 'note', node: { nodeType: 'text', title: 'Sibling' } },
    { op: 'add_node', tempId: 'image', node: { nodeType: 'image_generation', title: 'Image' } },
    { op: 'group', nodeIds: [], memberTempIds: ['image'], kind: 'flow_group', tempId: 'flow' },
    { op: 'insert_section_nodes', sectionId, nodeIds: [], memberTempIds: ['flow', 'note'] },
  ], origin)
  const positions = () => [created.image, created.note].map(member => read().nodes.find(node => node.id === member)!.frame.position.x)
  const before = positions()
  expect(before[0]).toBeLessThan(before[1]!)
  canvas.apply(id, [
    { op: 'add_node', tempId: 'new', node: { nodeType: 'text', title: 'New' } },
    { op: 'insert_section_nodes', sectionId, nodeIds: [], memberTempIds: ['new'] },
  ], origin)
  expect(positions()).toEqual(before)
})

it('places remote person creations, duplicates, and pastes inside the focused section without copying section shells', () => {
  const { canvas, id, ensure, read } = setup()
  const context = new Context()
  const controller = new AbortController()
  onTestFinished(async () => {
    controller.abort()
    await context.fiber.dispose()
  })
  context.provide('canvas', canvas)
  context.provide('canvasYjs', {} as never)
  context.provide('huaDb', {} as never)
  context.provide('remoteAccess', {} as never)
  context.provide('typert', {} as never)
  context.provide('typertGateway', {} as never)
  const invocation: RemoteInvocation = {
    request: { namespace: 'canvas', method: 'edit', args: {} },
    service: 'canvasRemote',
    signal: controller.signal,
    peer: {
      id: 'person' as PeerId,
      ctx: context,
      principal: { kind: 'owner' },
      interactions: 'answer',
      signal: controller.signal,
      dispose: async () => {},
    },
    uplinkWindow: { maxBytes: 256, frameOverheadBytes: 54 },
    uplink: () => (async function* () {})(),
  }
  const remote = new CanvasRemoteController(context.extend({ invocation }), {
    maxFrameBytes: 1_048_576,
    ackTimeoutMs: 30_000,
  })
  const target = { canvasId: id }
  const sectionId = ensure()

  // Empty section cannot be copied on its own.
  expect(() => remote.edit(target, { op: 'copy_nodes', nodeIds: [sectionId] })).toThrow()
  // 工作台打开阶段时按分集定位，不看标题。
  const { scriptId, episode } = section.episodeId
  const locate = { op: 'ensure_section', kind: section.kind, scriptId, episode, title: '第 1 集' } as const
  expect(remote.edit(target, locate)).toEqual({ seq: read().seq, nodeId: sectionId })
  expect(() => remote.edit(target, { ...locate, scriptId: 'script' })).toThrow('Canvas section is invalid')
  expect(() => remote.edit(target, { ...locate, episode: 0 })).toThrow('Canvas section is invalid')

  // Creating text, image, and flow_group while focused attaches top-level items to the section.
  remote.edit(target, { op: 'add', title: 'Note', text: 'Inside section', sectionId })
  const imgReceipt = remote.edit(target, { op: 'add_image', title: 'Asset 1', x: 40, y: 80, sectionId })
  const flowReceipt = remote.edit(target, {
    op: 'add_node',
    node: { nodeType: 'flow_group', member: { nodeType: 'image_generation', title: 'Flow shot' } },
    x: 420,
    y: 80,
    sectionId,
  })

  expect(typeof imgReceipt).toBe('object')
  expect(typeof flowReceipt).toBe('object')
  const createdImageId = typeof imgReceipt === 'object' ? imgReceipt.nodeId : ''
  const createdFlowId = typeof flowReceipt === 'object' ? flowReceipt.nodeId : ''

  const afterCreate = read().nodes
  const noteNode = afterCreate.find(node => node.data.nodeType === 'text')!
  const imageNode = afterCreate.find(node => node.id === createdImageId)!
  const flowNode = afterCreate.find(node => node.id === createdFlowId)!
  expect(noteNode.frame.parentId).toBe(sectionId)
  expect(imageNode.frame.parentId).toBe(sectionId)
  expect(flowNode.frame.parentId).toBe(sectionId)

  // Copying/duplicating the populated section copies its members into the target section without duplicating the section shell.
  const otherSectionId = ensureSection(canvas, id, { ...section, kind: 'episode_shots' }, 'Shots', other)
  remote.edit(target, { op: 'copy_nodes', nodeIds: [sectionId] })
  remote.edit(target, { op: 'paste_nodes', sectionId: otherSectionId })
  remote.edit(target, { op: 'duplicate_nodes', nodeIds: [createdImageId], sectionId: otherSectionId })

  const finalNodes = read().nodes
  expect(finalNodes.filter(node => node.data.nodeType === 'node_group' && Boolean(node.data.config?.section))).toHaveLength(2)
  const otherMembers = collectSectionMemberIds(finalNodes, otherSectionId)
  // Shots section (1) + pasted (note + image + flow_group + flow member = 4) + duplicated image (1) = 6 IDs total.
  expect(otherMembers).toHaveLength(6)
})
