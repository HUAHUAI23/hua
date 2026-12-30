import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { assert, expect, it } from 'vitest'
import { host } from './host.ts'

it('connects, disconnects, groups, ungroups, moves and removes nodes on the bound Host canvas with one undo per call', async () => {
  const { ctx, open, create } = await host()
  const agent = await open('canvas-graph')
  const { id } = ctx.canvas.create({ title: '分镜' })
  ctx.canvas.bindSession(id, agent.session.id)
  const { created: { a, b } } = ctx.canvas.apply(id, [
    { op: 'add_node', tempId: 'a', node: { nodeType: 'video_generation', title: '开场' } },
    { op: 'add_node', tempId: 'b', node: { nodeType: 'video_generation', title: '接续' } },
  ], { author: 'person', clientId: 'canvas' })
  assert.isDefined(a)
  assert.isDefined(b)
  const invoke = (name: string, args: unknown, call = name) => executeModelToolFixture(ctx, {
    name, agent, arguments: args, callId: ToolCallId(call), signal: new AbortController().signal,
  })
  for (const name of ['canvas_connect', 'canvas_disconnect', 'canvas_group', 'canvas_ungroup', 'canvas_move_nodes', 'canvas_remove_nodes', 'canvas_select_output']) {
    expect(ctx.huaTools.get(name, agent)).toMatchObject({ sideEffect: 'draft', kind: 'instant' })
  }
  const edge = { kind: 'continuation', source: a, target: b }
  const before = ctx.canvas.read(id)
  expect((await invoke('canvas_connect', { edges: [{ ...edge, targetSlot: 'firstFrame' }] }, 'bad-edge')).isError).toBe(true)
  expect((await invoke('canvas_remove_nodes', { nodeIds: [a, a] }, 'duplicate')).isError).toBe(true)
  expect((await invoke('canvas_group', { nodeIds: [] }, 'empty')).isError).toBe(true)
  expect(ctx.canvas.read(id)).toEqual(before)

  const position = { x: 40, y: 90 }
  const size = { width: 700, height: 400 }
  expect((await invoke('canvas_group', { nodeIds: [], position }, 'empty-flow')).isError).toBe(false)
  const groupId = ctx.canvas.read(id).nodes.find(node => node.data.nodeType === 'node_group')!.id
  expect((await invoke('canvas_move_nodes', { moves: [{ nodeId: groupId, size }] }, 'resize')).isError).toBe(false)
  expect(await invoke('canvas_group', { nodeIds: [a, b], groupId }, 'attach')).toMatchObject({ isError: false, value: { groupId } })
  expect(ctx.canvas.read(id).nodes.filter(node => node.frame.parentId === groupId)).toHaveLength(2)
  expect((await invoke('canvas_move_nodes', { moves: [{ nodeId: a }, { nodeId: b }], detach: true }, 'detach')).isError).toBe(false)
  expect(ctx.canvas.read(id).nodes.find(node => node.id === groupId)?.frame).toEqual({ position, size })
  expect((await invoke('canvas_ungroup', { groupIds: [groupId] }, 'delete-empty')).isError).toBe(false)

  const connected = await invoke('canvas_connect', { edges: [edge] })
  expect(connected.isError).toBe(false)
  const committedEdge = ctx.canvas.read(id).edges[0]
  assert.isDefined(committedEdge)
  expect(committedEdge).toMatchObject(edge)

  expect((await invoke('canvas_move_nodes', { moves: [{ nodeId: b, position: { x: 640, y: 120 }, size: { width: 420, height: 300 } }] })).isError).toBe(false)
  expect(ctx.canvas.read(id).nodes.find(node => node.id === b)?.frame).toEqual({
    position: { x: 640, y: 120 },
    size: { width: 420, height: 300 },
  })

  const grouped = await invoke('canvas_group', { nodeIds: [a, b], title: '双镜组' })
  const snapshot = ctx.canvas.read(id)
  const group = snapshot.nodes.find(node => node.data.nodeType === 'node_group')
  assert.isDefined(group)
  expect(group.data.title).toBe('双镜组')
  expect(grouped).toMatchObject({ isError: false, value: { groupId: group.id, seq: snapshot.seq } })
  expect(snapshot.nodes.filter(node => node.frame.parentId === group.id).map(node => node.id).sort()).toEqual([a, b].sort())

  expect((await invoke('canvas_remove_nodes', { nodeIds: [group.id] }, 'reject-group-remove')).isError).toBe(true)
  expect((await invoke('canvas_remove_nodes', { nodeIds: [a, b] }, 'empty-group')).isError).toBe(false)
  expect(ctx.canvas.read(id).nodes).toEqual([group])
  expect(ctx.canvas.undoAgentCall(id, 'empty-group')).toBe('undone')

  expect((await invoke('canvas_ungroup', { groupIds: [group.id] })).isError).toBe(false)
  expect(ctx.canvas.read(id).nodes.some(node => node.id === group.id)).toBe(false)

  expect((await invoke('canvas_disconnect', { edgeIds: [committedEdge.id] })).isError).toBe(false)
  expect(ctx.canvas.read(id).edges).toEqual([])
  expect(ctx.canvas.undoAgentCall(id, 'canvas_disconnect')).toBe('undone')
  expect(ctx.canvas.read(id).edges).toMatchObject([edge])

  expect((await invoke('canvas_remove_nodes', { nodeIds: [b] })).isError).toBe(false)
  expect(ctx.canvas.read(id)).toMatchObject({ nodes: [{ id: a }], edges: [] })
  expect(ctx.canvas.undoAgentCall(id, 'canvas_remove_nodes')).toBe('undone')
  expect(ctx.canvas.read(id).edges).toMatchObject([edge])
  expect(create).not.toHaveBeenCalled()
})
