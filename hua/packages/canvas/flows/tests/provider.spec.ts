import type { ReadableStream } from 'node:stream/web'
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PeerId, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import * as canvas from '@hua/canvas-yjs'
import { ModelKeySchema, ScriptIdSchema, type CanvasNode, type NodeMediaView, type PriceSpec } from '@hua/contracts'
import { openTestDatabase } from '@hua/db'
import { Config as factsConfig, HuaFactsService } from '@hua/facts'
import { GenTaskError, type GenTask, type GenTasks } from '@hua/gen-tasks'
import type { CostEstimate } from '@hua/generation'
import { newEdgeId, newGenTaskId, newMediaObjectId, newNodeId, newSlotItemId, uuidv7, type GenTaskId, type NodeId } from '@hua/ids'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import * as flows from '../src/index.ts'
import { FlowStore } from '../src/store.ts'
import { singleNodeContract } from './contract.ts'

const origin = { author: 'person', clientId: 'local' } as const
const model = ModelKeySchema.parse('mock')

async function setup(mediaView: NodeMediaView = { versions: [] }, kind: 'image' | 'video' = 'image', config?: flows.Config) {
  const { database, cleanup } = openTestDatabase()
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    cleanup()
  })
  ctx.provide('huaDb', database)
  const importStream = vi.fn()
  ctx.provide('mediaStore', {
    importStream, restore: vi.fn(), unref: vi.fn(),
    registerOwnerKind: () => () => {}, registerOwnerScope: () => () => {},
  })
  canvas.apply(ctx, canvas.Config({}))
  const canvasId = ctx.canvas.create({ title: 'Test' }).id
  const nodeId = newNodeId()
  const nodeType: 'image_generation' | 'video_generation' = kind === 'image' ? 'image_generation' : 'video_generation'
  const input = newMediaObjectId()
  const slot = { id: newSlotItemId(), order: 0, required: true, source: { type: 'media_object' as const, mediaObjectId: input } }
  ctx.canvasYjs.transact(canvasId, origin, [{
    kind: 'write_node', node: {
      id: nodeId, createdBy: 'person', frame: { position: { x: 1, y: 2 } },
      data: {
        nodeType, title: 'Shot', model, prompt: 'sky', params: { size: 'large', prompt: 'stale' }, mediaView,
        mediaSlots: kind === 'image' ? { inputImages: [slot] } : { firstFrame: [slot] },
      },
    },
  }])
  ctx.provide('connections', { resolveSource: () => 'byok' })
  const capabilities = { outputKind: kind, maxInputImages: 4, supportsFirstFrame: true, supportsReferenceImages: true }
  ctx.provide('generation', { spec: (key: string) => key === 'remote-video'
    ? { kind: 'video', capabilities: { outputKind: 'video', referenceVideoRequiresHttps: true } }
    : key === 'mock-video'
    ? { kind: 'video', capabilities: { outputKind: 'video' } }
    : { kind, capabilities } })
  const derive = vi.fn<(...args: Parameters<typeof ctx.mediaDerive.derive>) => Promise<{ bytes: Buffer }>>()
  ctx.provide('mediaDerive', { derive })
  const tasks = new Map<GenTaskId, GenTask>()
  const create = vi.fn((request: Parameters<GenTasks['create']>[0]): GenTask => {
    const task: GenTask = {
      ...request, id: newGenTaskId(), model, status: 'queued', statusVersion: 1, attempt: 0, config: {},
      createdAt: 0, updatedAt: 0, deadlineAt: 1, resources: [], estimate: { amount: 0, currency: 'USD', metrics: {} },
    }
    tasks.set(task.id, task)
    return task
  })
  function settle(id: GenTaskId, status: GenTask['status'], resources: GenTask['resources'] = []) {
    const task = tasks.get(id)
    if (!task) throw new Error('Missing fixture task')
    const result = { ...task, status, resources }
    tasks.set(id, result)
    ctx.emit('hua/task/settled', result)
  }
  const cancel = vi.fn(async (id: GenTaskId) => { settle(id, 'cancelled') })
  ctx.provide('genTasks', { blockSubmission: vi.fn(), create, get: (id: GenTaskId) => tasks.get(id), cancel, list: () => [...tasks.values()] })
  const events: flows.FlowRunView[] = []
  ctx.on('hua/canvas/run-state', view => {
    expect(ctx.flows.status(view.id)).toEqual(view)
    events.push(view)
  })
  const plugin = ctx.plugin(flows, config)
  await plugin
  return {
    ctx, plugin, flows: ctx.flows, canvasId, nodeId, nodeType, events, create, cancel, settle, input, database,
    derive, importStream, capabilities,
  }
}

describe('Host single-node service', () => {
  singleNodeContract(setup)
})

it('uses the connected person for Remote selection and the Host origin for Agent edits', async () => {
  const taskId = newGenTaskId()
  const mediaIds = [newMediaObjectId(), newMediaObjectId()]
  const { ctx, canvasId, nodeId } = await setup({ versions: [{ taskId, mediaIds }] })
  const target = { canvasId }
  const selected = { taskId, index: 1 }
  const before = ctx.canvas.read(canvasId).seq
  expect(() => {
    new flows.FlowsRemoteController(ctx).selectOutput(target, nodeId, selected)
  }).toThrow(expect.objectContaining({ code: 'HUA_FLOW_TARGET_INVALID' }))
  const signal = new AbortController().signal
  const invocation: RemoteInvocation = {
    request: { namespace: 'flows', method: 'selectOutput', args: {} }, service: 'flowsRemote', signal,
    peer: { id: 'peer' as PeerId, ctx, principal: { kind: 'owner' }, interactions: 'answer', signal, dispose: async () => {} },
    uplink: () => { throw new Error('Unexpected uplink') },
  }
  const remote = new flows.FlowsRemoteController(ctx.isolate('flowsRemote').extend({ invocation }))
  expect(() => {
    remote.selectOutput(target, nodeId, { taskId, index: -1 })
  }).toThrow(expect.objectContaining({ code: 'HUA_FLOW_TARGET_INVALID' }))
  expect(ctx.canvas.read(canvasId).seq).toBe(before)
  remote.selectOutput(target, nodeId, selected)
  expect(ctx.flows.effectiveOutput(canvasId, nodeId)).toEqual([mediaIds[1]])
  const agent = { author: 'agent', sessionId: 'session', callId: 'select' } as const
  ctx.flows.selectOutput(canvasId, nodeId, { taskId, index: 0 }, agent)
  expect(ctx.flows.effectiveOutput(canvasId, nodeId)).toEqual([mediaIds[0]])
  remote.selectOutput(target, nodeId, null)
  expect(ctx.flows.effectiveOutput(canvasId, nodeId)).toEqual(mediaIds)
  const person = { author: 'person', clientId: 'peer' }
  expect(ctx.canvas.describeChanges(canvasId, before)).toMatchObject([
    { kind: 'output_selected', origin: person }, { kind: 'output_selected', origin: agent },
    { kind: 'output_selected', origin: person },
  ])
})

it('records only actual selection changes with the initiating person or Agent', async () => {
  const taskId = newGenTaskId()
  const mediaIds = [newMediaObjectId(), newMediaObjectId()]
  const { ctx, canvasId, nodeId, nodeType } = await setup({ versions: [{ taskId, mediaIds }] })
  const agent = { author: 'agent', sessionId: 'session', callId: 'select' } as const
  const before = ctx.canvas.read(canvasId).seq
  const select = (index: number | null, author: typeof origin | typeof agent) => ctx.canvas.apply(canvasId, [{
    op: 'update_node', nodeId, patch: { nodeType, selectedOutput: index === null ? null : { taskId, index } },
  }], author).seq
  const first = select(0, origin)
  expect(select(0, origin)).toBe(first)
  const second = select(1, agent)
  expect(ctx.flows.effectiveOutput(canvasId, nodeId)).toEqual([mediaIds[1]])
  const cleared = select(null, origin)
  expect(ctx.flows.effectiveOutput(canvasId, nodeId)).toEqual(mediaIds)
  const change = { kind: 'output_selected', nodeId, field: 'mediaView' }
  expect(ctx.canvas.describeChanges(canvasId, before)).toMatchObject([
    { ...change, seq: first, origin }, { ...change, seq: second, origin: agent }, { ...change, seq: cleared, origin },
  ])
  expect(ctx.canvas.describeChanges(canvasId, before, { excludeOrigin: 'agent' }).map(item => item.seq))
    .toEqual([first, cleared])
})

it('follows the first success and then the latest completed success', async () => {
  const { ctx, canvasId, nodeId, settle } = await setup()
  const start = () => {
    const run = ctx.flows.run(canvasId, { nodeId }, origin)
    const taskId = ctx.flows.status(run.id).nodes[0]?.genTaskId
    if (!taskId) throw new Error('No binding')
    return taskId
  }
  const first = start()
  expect(ctx.flows.effectiveOutput(canvasId, nodeId)).toBeUndefined()
  const firstMedia = newMediaObjectId()
  settle(first, 'succeeded', [{ ordinal: 0, mediaId: firstMedia, role: 'output', slot: 'main' }])
  expect(ctx.flows.effectiveOutput(canvasId, nodeId)).toEqual([firstMedia])

  const earlier = start()
  const later = start()
  const laterMedia = newMediaObjectId()
  settle(later, 'succeeded', [{ ordinal: 0, mediaId: laterMedia, role: 'output', slot: 'main' }])
  expect(ctx.flows.effectiveOutput(canvasId, nodeId)).toEqual([laterMedia])
  const latest = [newMediaObjectId(), newMediaObjectId()]
  settle(earlier, 'succeeded', latest.map((mediaId, ordinal) => ({ ordinal, mediaId, role: 'output', slot: 'main' })))
  expect(ctx.flows.effectiveOutput(canvasId, nodeId)).toEqual(latest)
})

it('keeps the canvas free of output versions when every attempt fails', async () => {
  const { ctx, canvasId, nodeId, settle } = await setup()
  const before = ctx.canvas.read(canvasId)
  for (let attempt = 0; attempt < 2; attempt++) {
    const run = ctx.flows.run(canvasId, { nodeId }, origin)
    const taskId = ctx.flows.status(run.id).nodes[0]?.genTaskId
    if (!taskId) throw new Error('No binding')
    settle(taskId, 'failed')
    expect(ctx.flows.effectiveOutput(canvasId, nodeId)).toBeUndefined()
  }
  expect(ctx.canvas.read(canvasId)).toEqual(before)
})

it.each(['image', 'video'] as const)('appends %s results once, preserving user selection and concurrent edits', async kind => {
  const prior = { taskId: newGenTaskId(), mediaIds: [newMediaObjectId(), newMediaObjectId()] }
  const selected = { taskId: prior.taskId, index: 1 }
  const { ctx, canvasId, nodeId, nodeType, events, create, settle, input } = await setup({ versions: [prior] }, kind)
  const agent = { author: 'agent', sessionId: 'session', callId: 'call' } as const
  const run = ctx.flows.run(canvasId, { nodeId }, agent)
  expect(create).toHaveBeenCalledWith({
    origin: { kind: 'canvas_node', canvasId, nodeId, initiator: agent }, source: 'byok',
    idempotencyKey: `${run.id}:${nodeId}`,
    draft: {
      model, params: { size: 'large', prompt: 'sky' },
      media: [{ kind: 'image', mediaObjectId: input, role: kind === 'image' ? 'reference' : 'first_frame' }],
    },
  })
  const taskId = ctx.flows.nodeState(canvasId, nodeId)?.genTaskId
  if (!taskId) throw new Error('No binding')
  ctx.flows.selectOutput(canvasId, nodeId, selected, origin)
  const { seq } = ctx.canvas.apply(canvasId, [{
    op: 'update_node', nodeId, patch: { nodeType, prompt: 'edited' },
  }], origin)
  const mediaIds = [newMediaObjectId(), newMediaObjectId()]
  const outputs = mediaIds.map((mediaId, ordinal) => ({ ordinal, mediaId, role: 'output', slot: 'main' }))
  settle(taskId, 'succeeded', [{ ordinal: 0, mediaId: input, role: 'input', slot: 'source' }, ...outputs.reverse()])
  settle(taskId, 'succeeded', outputs)
  expect(events.map(event => event.status)).toEqual(['running', 'succeeded'])
  expect(ctx.canvas.read(canvasId)).toMatchObject({
    seq: seq + 1, nodes: [{ data: { prompt: 'edited', mediaView: { selected, versions: [prior, { taskId, mediaIds }] } } }],
  })
  expect(ctx.canvas.describeChanges(canvasId, seq)).toMatchObject([{
    kind: 'field_changed', nodeId, field: 'mediaView', origin: { author: 'plan', planRunId: run.id },
  }])
  expect(ctx.flows.effectiveOutput(canvasId, nodeId)).toEqual([prior.mediaIds[1]])
  ctx.flows.selectOutput(canvasId, nodeId, null, origin)
  expect(ctx.flows.effectiveOutput(canvasId, nodeId)).toEqual(mediaIds)
})

it.each(['failed', 'cancelled', 'unknown'] as const)('keeps the last success after %s', async status => {
  const prior = { taskId: newGenTaskId(), mediaIds: [newMediaObjectId()] }
  const { ctx, canvasId, nodeId, events, settle, cancel } = await setup({ versions: [prior] })
  const before = ctx.canvas.read(canvasId)
  const run = ctx.flows.run(canvasId, { nodeId }, origin)
  const taskId = ctx.flows.nodeState(canvasId, nodeId)?.genTaskId
  if (!taskId) throw new Error('No binding')
  if (status === 'cancelled') await ctx.flows.cancel(run.id)
  else settle(taskId, status)
  await ctx.flows.cancel(run.id)
  expect(cancel).toHaveBeenCalledTimes(status === 'cancelled' ? 1 : 0)
  expect(events.map(event => event.status)).toEqual(['running', status])
  expect(ctx.flows.status(run.id).nodes[0]).toMatchObject({
    status, ...(status === 'failed' && { errorCode: 'HUA_FLOW_TASK_FAILED' }),
  })
  expect(ctx.canvas.read(canvasId)).toEqual(before)
  expect(ctx.flows.effectiveOutput(canvasId, nodeId)).toEqual(prior.mediaIds)
})

it('reconciles a missed settlement and does not duplicate an already committed version on reload', async () => {
  const { ctx, plugin, canvasId, nodeId, settle, create, database } = await setup()
  const { id } = ctx.flows.run(canvasId, { nodeId }, origin)
  const taskId = ctx.flows.nodeState(canvasId, nodeId)?.genTaskId
  if (!taskId) throw new Error('No binding')
  await plugin.dispose()
  const mediaId = newMediaObjectId()
  settle(taskId, 'succeeded', [{ role: 'output', ordinal: 0, slot: 'main', mediaId }])
  const reloaded = ctx.plugin(flows)
  await reloaded
  expect(ctx.flows.status(id).status).toBe('succeeded')
  expect(ctx.flows.effectiveOutput(canvasId, nodeId)).toEqual([mediaId])
  await reloaded.dispose()
  const before = ctx.canvas.read(canvasId)
  database.transaction(db => {
    db.exec(`
      UPDATE flow_runs SET status='running', settled_at=NULL;
      UPDATE flow_node_states SET status='running', settled_at=NULL;
    `)
  })
  await ctx.plugin(flows)
  expect(ctx.flows.status(id).status).toBe('succeeded')
  expect(ctx.canvas.read(canvasId)).toEqual(before)
  expect(create).toHaveBeenCalledTimes(1)
})

it('records a safe failure when draft submission is rejected', async () => {
  const { ctx, canvasId, nodeId, create, events } = await setup()
  create.mockImplementationOnce(() => { throw new Error('private provider details') })
  expect(() => ctx.flows.run(canvasId, { nodeId }, origin)).toThrow(expect.objectContaining({ code: 'HUA_FLOW_TASK_FAILED' }))
  expect(ctx.flows.nodeState(canvasId, nodeId)).toMatchObject({ status: 'failed', errorCode: 'HUA_FLOW_TASK_FAILED' })
  expect(JSON.stringify(events)).not.toContain('private provider details')
})

it('never recreates a removed node when generation succeeds', async () => {
  const { ctx, canvasId, nodeId, settle } = await setup()
  ctx.flows.run(canvasId, { nodeId }, origin)
  const taskId = ctx.flows.nodeState(canvasId, nodeId)?.genTaskId
  if (!taskId) throw new Error('No binding')
  ctx.canvas.apply(canvasId, [{ op: 'remove_node', nodeId }], origin)
  settle(taskId, 'succeeded', [{ role: 'output', ordinal: 0, slot: 'main', mediaId: newMediaObjectId() }])
  expect(ctx.flows.nodeState(canvasId, nodeId)).toMatchObject({ status: 'failed', errorCode: 'HUA_FLOW_TARGET_INVALID' })
  expect(ctx.canvas.read(canvasId).nodes).toEqual([])
})

it('streams only the requested canvas in commit order and releases an idle subscription on abort', async () => {
  const { ctx, canvasId, nodeId, events } = await setup()
  const remote = new flows.FlowsRemoteController(ctx)
  const abort = new AbortController()
  const stream = remote.follow({ canvasId }, abort.signal)[Symbol.asyncIterator]()
  const next = stream.next()
  const other = ctx.canvas.create({ title: 'Other' }).id
  const node = ctx.canvas.read(canvasId).nodes[0]
  if (!node) throw new Error('Missing fixture node')
  ctx.canvasYjs.transact(other, origin, [{ kind: 'write_node', node }])
  ctx.flows.run(other, { nodeId }, origin)
  const run = ctx.flows.run(canvasId, { nodeId }, origin)
  await ctx.flows.cancel(run.id)
  expect(await next).toEqual({ done: false, value: events[1] })
  expect(await stream.next()).toEqual({ done: false, value: events[2] })
  const idle = stream.next()
  abort.abort()
  expect((await idle).done).toBe(true)
})

async function setupGroup(
  members: readonly string[], edges: readonly (readonly [string, string])[], groupConcurrency = 2, kind: 'image' | 'video' = 'image',
) {
  const fixture = await setup({ versions: [] }, kind, { groupConcurrency })
  const { ctx, canvasId, create, settle } = fixture
  const groupId = newNodeId()
  const nodes = new Map(members.map(label => [label, newNodeId()]))
  function id(label: string): NodeId {
    const nodeId = nodes.get(label)
    if (!nodeId) throw new Error('Missing graph fixture member')
    return nodeId
  }
  const frame = { position: { x: 0, y: 0 } }
  const group: CanvasNode = {
    id: groupId, createdBy: 'person', frame, data: { nodeType: 'node_group', title: 'Group' },
  }
  const generators = [...nodes].map(([prompt, nodeId]): CanvasNode => ({
    id: nodeId, createdBy: 'person', frame: { ...frame, parentId: groupId },
    data: {
      nodeType: fixture.nodeType, title: prompt, prompt, model, params: {},
      mediaSlots: {}, mediaView: { versions: [] },
    },
  }))
  ctx.canvasYjs.transact(canvasId, origin, [group, ...generators].map(node => ({ kind: 'write_node', node })))
  if (edges.length) {
    ctx.canvas.apply(canvasId, edges.map(([source, target]) => ({
      op: 'connect', edge: kind === 'video'
        ? { kind: 'continuation', source: id(source), target: id(target) }
        : { kind: 'media', source: id(source), target: id(target), targetSlot: 'inputImages' },
    })), origin)
  }

  function task(label: string): GenTask {
    const result = create.mock.results.findLast(({ type, value }) => type === 'return' && value.origin.nodeId === id(label))
    if (!result || result.type !== 'return') throw new Error('Member was not submitted')
    return result.value
  }
  function succeed(label: string) {
    const mediaId = newMediaObjectId()
    settle(task(label).id, 'succeeded', [{ role: 'output', ordinal: 0, slot: 'main', mediaId }])
    return mediaId
  }
  const submitted = () => create.mock.calls.map(([request]) => request.draft.params?.prompt)
  const runGroup = () => ctx.flows.run(canvasId, { groupId }, origin)
  return { ...fixture, groupId, id, task, succeed, submitted, runGroup }
}

it('blocks manual HTTPS-only reference video runs before submitting any upstream member', async () => {
  vi.stubEnv('HUA_MODEL_MODE', 'real')
  onTestFinished(() => { vi.unstubAllEnvs() })
  const { ctx, id, canvasId, runGroup, create } = await setupGroup(['A', 'B'], [], 2, 'video')
  ctx.canvas.apply(canvasId, [
    { op: 'update_node', nodeId: id('B'), patch: {
      nodeType: 'video_generation', model: ModelKeySchema.parse('remote-video'),
    } },
    { op: 'connect', edge: { kind: 'media', source: id('A'), target: id('B'), targetSlot: 'referenceVideos' } },
  ], origin)
  expect(runGroup).toThrow(/公网 HTTPS/)
  expect(() => ctx.flows.run(canvasId, { nodeId: id('B') }, origin)).toThrow(/公网 HTTPS/)
  expect(create).not.toHaveBeenCalled()
})

it('runs A before B and uses the committed output when B starts', async () => {
  const { ctx, canvasId, create, id, task, succeed, submitted, runGroup } = await setupGroup(['A', 'B'], [['A', 'B']])
  const run = runGroup()
  expect(submitted()).toEqual(['A'])
  expect(ctx.flows.nodeState(canvasId, id('B'))).toMatchObject({ runId: run.id, status: 'queued' })
  const mediaObjectId = succeed('A')
  expect(submitted()).toEqual(['A', 'B'])
  expect(create.mock.calls[1]?.[0].draft.media).toMatchObject([{ kind: 'image', mediaObjectId }])
  expect(task('B').idempotencyKey).toBe(`${run.id}:${id('B')}`)
  succeed('B')
  expect(ctx.flows.status(run.id).status).toBe('succeeded')
})

const assistant = { author: 'agent', sessionId: SessionId('group-history'), callId: 'attach' } as const

it.each([origin, assistant])('rejects structural edits by $author during a run without changing the graph', async editor => {
  const { ctx, canvasId, groupId, id, runGroup, succeed, create } = await setupGroup(['A'], [])
  const run = runGroup()
  const before = ctx.canvas.read(canvasId)
  expect(() => ctx.canvas.apply(canvasId, [{ op: 'ungroup', groupId }], editor)).toThrow(/current run/)
  expect(() => ctx.canvas.apply(canvasId, [{ op: 'remove_node', nodeId: id('A') }], editor)).toThrow(/current run/)
  expect(() => ctx.canvas.apply(canvasId, [{ op: 'group', nodeIds: [groupId] }], editor)).toThrow(/current run/)
  expect(ctx.canvas.read(canvasId)).toEqual(before)
  expect(ctx.flows.status(run.id).status).toBe('running')
  expect(create).toHaveBeenCalledTimes(1)
  succeed('A')
  ctx.canvas.apply(canvasId, [{ op: 'ungroup', groupId }], editor)
})

it.each([origin, assistant])('preserves $author undo and redo when a running group blocks replay', async editor => {
  const { ctx, canvasId, groupId, runGroup, succeed } = await setupGroup(['A'], [])
  const { created } = ctx.canvas.apply(canvasId, [{ op: 'add_node', tempId: 'b', node: { nodeType: 'text', title: 'B' } }], origin)
  const { seq } = ctx.canvas.apply(canvasId, [{ op: 'attach_to_group', groupId, nodeIds: [created.b!] }], editor)
  function undo() {
    if (editor.author === 'person') ctx.canvas.undo(canvasId, editor)
    else ctx.canvas.undoAgentCall(canvasId, editor.callId, seq)
  }
  function redo() {
    if (editor.author === 'person') ctx.canvas.redo(canvasId, editor)
    else ctx.canvas.redoAgentCall(canvasId, editor.callId, seq)
  }
  const parent = () => ctx.canvas.read(canvasId).nodes.find(node => node.id === created.b)?.frame.parentId
  for (const replay of [undo, redo]) {
    const run = runGroup()
    const before = ctx.canvas.read(canvasId)
    expect(replay).toThrow(/current run/)
    expect(ctx.canvas.read(canvasId)).toEqual(before)
    expect(ctx.flows.status(run.id).status).toBe('running')
    succeed('A')
    replay()
    expect(parent()).toBe(replay === undo ? undefined : groupId)
  }
})

it('keeps group membership fixed during a run and allows changes after settlement', async () => {
  const { ctx, canvasId, groupId, id, runGroup, succeed } = await setupGroup(['A'], [])
  const { created } = ctx.canvas.apply(canvasId, [{ op: 'add_node', tempId: 'text', node: { nodeType: 'text', title: 'Text' } }], origin)
  const attach = () => ctx.canvas.apply(canvasId, [{ op: 'attach_to_group', groupId, nodeIds: [created.text!] }], origin)
  runGroup()
  expect(attach).toThrow(/current run/)
  expect(() => ctx.canvas.apply(canvasId, [{ op: 'move', detach: true, frames: { [id('A')]: { position: { x: 0, y: 0 } } } }], origin)).toThrow(/current run/)
  succeed('A')
  attach()
  expect(ctx.canvas.read(canvasId).nodes.find(node => node.id === created.text)?.frame.parentId).toBe(groupId)
})

it.each(['succeeded', 'failed'])('runs only selected members and gates both consumers on A (%s)', async outcome => {
  const { ctx, canvasId, create, groupId, id, task, settle, succeed, submitted } = await setupGroup(
    ['A', 'B', 'C', 'D'], [['A', 'B'], ['A', 'C'], ['A', 'D']],
  )
  const run = ctx.flows.run(canvasId, { groupId, memberIds: [id('C'), id('B'), id('A')] }, origin)
  expect(submitted()).toEqual(['A'])
  if (outcome === 'succeeded') {
    const mediaObjectId = succeed('A')
    expect(submitted()).toEqual(['A', 'B', 'C'])
    for (const [request] of create.mock.calls.slice(1)) {
      expect(request.draft.media).toMatchObject([{ kind: 'image', mediaObjectId }])
    }
    succeed('B')
    succeed('C')
  } else {
    settle(task('A').id, 'failed')
    expect(submitted()).toEqual(['A'])
    for (const label of ['B', 'C']) {
      expect(ctx.flows.nodeState(canvasId, id(label))).toMatchObject({ status: 'skipped', errorCode: 'HUA_FLOW_UPSTREAM_FAILED' })
    }
  }
  expect(ctx.flows.status(run.id).status).toBe(outcome)
  expect(ctx.flows.nodeState(canvasId, id('D'))).toBeUndefined()
})

type SceneScope = 'standalone' | 'single-member group' | 'two-member group'

/** Lead -> Scene spans the scene's own scope, Prop is unrelated, and Clip is a video dropped into the section. */
async function setupSection(scope: SceneScope) {
  const fixture = await setup({ versions: [] }, 'image', { groupConcurrency: 4 })
  const { ctx, canvasId, create, settle } = fixture
  const add = (title: string, nodeType: 'image_generation' | 'video_generation' = 'image_generation') => ({
    op: 'add_node' as const, tempId: title, node: { nodeType, title, prompt: title, model: nodeType === 'video_generation' ? ModelKeySchema.parse('mock-video') : model },
  })
  const grouped = scope !== 'standalone'
  const pair = scope === 'two-member group'
  // Scene precedes Lead so canvas order alone cannot produce the expected schedule.
  const { created } = ctx.canvas.apply(canvasId, [
    { op: 'ensure_section', tempId: 'section', title: 'Assets', section: { kind: 'episode_assets', episodeId: { scriptId: ScriptIdSchema.parse(uuidv7()), episode: 1 } } },
    add('Scene'), ...(pair ? [add('Detail')] : []), add('Lead'), add('Prop'), add('Clip', 'video_generation'),
    ...(grouped ? [{
      op: 'group' as const, tempId: 'scope',
      title: 'Scene group', nodeIds: [], memberTempIds: ['Scene', ...(pair ? ['Detail'] : [])],
    }] : []),
    { op: 'insert_section_nodes', sectionTempId: 'section', nodeIds: [], memberTempIds: [grouped ? 'scope' : 'Scene', 'Lead', 'Prop', 'Clip'] },
  ], origin)
  const id = (label: string): NodeId => {
    const nodeId = created[label]
    if (!nodeId) throw new Error('Missing section fixture member')
    return nodeId
  }
  ctx.canvas.apply(canvasId, [
    { op: 'connect', edge: { kind: 'media', source: id('Lead'), target: id('Scene'), targetSlot: 'inputImages' } },
  ], origin)
  function finish(label: string, status: 'succeeded' | 'failed' = 'succeeded') {
    const result = create.mock.results.findLast(({ type, value }) => type === 'return' && value.origin.nodeId === id(label))
    if (!result || result.type !== 'return') throw new Error('Member was not submitted')
    const mediaId = newMediaObjectId()
    settle(result.value.id, status, status === 'succeeded' ? [{ role: 'output', ordinal: 0, slot: 'main', mediaId }] : [])
    return mediaId
  }
  const submitted = () => create.mock.calls.map(([request]) => request.draft.params?.prompt)
  const inputs = (label: string) => create.mock.calls.findLast(([request]) => request.draft.params?.prompt === label)?.[0].draft.media
  const runSection = () => ctx.flows.run(canvasId, { groupId: id('section') }, origin)
  return { ctx, canvasId, id, finish, submitted, inputs, runSection }
}

it.each(['standalone', 'single-member group', 'two-member group'] as const)(
  'runs a legacy group including its videos as one plan and waits for fresh upstream images on first run and rerun (%s)', async scope => {
    const { ctx, finish, submitted, inputs, runSection } = await setupSection(scope)
    const roots = [...(scope === 'two-member group' ? ['Detail'] : []), 'Lead', 'Prop', 'Clip'].toSorted()
    let count = 0
    // The second pass starts with an existing Lead image that the scene must not consume.
    for (let pass = 0; pass < 2; pass++) {
      const run = runSection()
      expect(submitted().slice(count).toSorted()).toEqual(roots)
      for (const root of roots) if (root !== 'Lead') finish(root)
      expect(submitted().slice(count)).not.toContain('Scene')
      const mediaObjectId = finish('Lead')
      expect(submitted().slice(count).at(-1)).toBe('Scene')
      expect(inputs('Scene')).toMatchObject([{ kind: 'image', mediaObjectId }])
      finish('Scene')
      expect(ctx.flows.status(run.id).status).toBe('succeeded')
      count += roots.length + 1
      expect(submitted()).toHaveLength(count)
    }
  },
)

it('skips a scene in another group when its upstream asset fails, without stopping unrelated assets', async () => {
  const { ctx, canvasId, id, finish, submitted, runSection } = await setupSection('two-member group')
  const run = runSection()
  finish('Lead', 'failed')
  expect(ctx.flows.nodeState(canvasId, id('Scene'))).toMatchObject({ runId: run.id, status: 'skipped', errorCode: 'HUA_FLOW_UPSTREAM_FAILED' })
  finish('Prop')
  finish('Detail')
  finish('Clip')
  expect(submitted()).not.toContain('Scene')
  expect(ctx.flows.nodeState(canvasId, id('Prop'))).toMatchObject({ status: 'succeeded' })
  expect(ctx.flows.status(run.id).status).toBe('failed')
})

it('runs the ready branches of a diamond in parallel and waits for both before the join', async () => {
  const { ctx, succeed, submitted, runGroup } = await setupGroup(['A', 'B', 'C', 'D'], [['A', 'B'], ['A', 'C'], ['B', 'D'], ['C', 'D']])
  const run = runGroup()
  expect(submitted()).toEqual(['A'])
  succeed('A')
  expect(submitted()).toEqual(['A', 'B', 'C'])
  succeed('C')
  expect(submitted()).toEqual(['A', 'B', 'C'])
  succeed('B')
  expect(submitted()).toEqual(['A', 'B', 'C', 'D'])
  succeed('D')
  expect(ctx.flows.status(run.id).status).toBe('succeeded')
})

it('enforces the configured limit even when multiple roots are ready', async () => {
  const { ctx, succeed, submitted, runGroup } = await setupGroup(['A', 'B', 'C'], [], 1)
  const run = runGroup()
  expect(submitted()).toEqual(['A'])
  succeed('A')
  expect(submitted()).toEqual(['A', 'B'])
  succeed('B')
  expect(submitted()).toEqual(['A', 'B', 'C'])
  succeed('C')
  expect(ctx.flows.status(run.id).status).toBe('succeeded')
  expect(flows.Config.safeParse({ groupConcurrency: 0 }).success).toBe(false)
})

it('skips transitive descendants of a failed branch while the other branch continues', async () => {
  const { ctx, events, id, settle, task, succeed, submitted, runGroup } = await setupGroup(['A', 'B', 'C', 'D', 'E'],
    [['A', 'B'], ['B', 'C'], ['D', 'E']])
  const run = runGroup()
  expect(submitted()).toEqual(['A', 'D'])
  settle(task('A').id, 'failed')
  const failure = events.at(-1)
  expect(failure?.status).toBe('running')
  for (const label of ['B', 'C']) {
    expect(failure?.nodes.find(node => node.nodeId === id(label)))
      .toMatchObject({ status: 'skipped', errorCode: 'HUA_FLOW_UPSTREAM_FAILED' })
  }
  succeed('D')
  expect(submitted()).toEqual(['A', 'D', 'E'])
  succeed('E')
  expect(ctx.flows.status(run.id).status).toBe('failed')
})

it('rejects a cycle before persisting any run or submitting any member', async () => {
  const { ctx, canvasId, database, events, id, submitted, runGroup } = await setupGroup(['A', 'B', 'C'], [['A', 'B']])
  const snapshot = ctx.canvas.read(canvasId)
  const backEdge = {
    kind: 'media' as const, id: newEdgeId(), source: id('B'), target: id('A'),
    targetSlot: 'inputImages' as const, targetSlotItemId: newSlotItemId(),
  }
  // Y.Doc rejects execution cycles. Inject a cyclic snapshot at the service boundary.
  vi.spyOn(ctx.canvas, 'read').mockReturnValueOnce({ ...snapshot, edges: [...snapshot.edges, backEdge] })
  expect(runGroup).toThrow(expect.objectContaining({ code: 'HUA_FLOW_CYCLE_DETECTED' }))
  expect(submitted()).toEqual([])
  expect(events).toEqual([])
  expect(database.read(db => db.all('SELECT id FROM flow_runs'))).toEqual([])
})

it('cancels queued members before active tasks can release their successors', async () => {
  const { ctx, cancel, task, submitted, runGroup } = await setupGroup(['A', 'B', 'C'], [['A', 'C'], ['B', 'C']])
  const run = runGroup()
  await ctx.flows.cancel(run.id)
  expect(cancel.mock.calls).toEqual([[task('A').id], [task('B').id]])
  expect(submitted()).toEqual(['A', 'B'])
  expect(ctx.flows.status(run.id)).toMatchObject({
    status: 'cancelled', nodes: [{ status: 'cancelled' }, { status: 'cancelled' }, { status: 'cancelled' }],
  })
})

it('组成员停止后立即释放排队后继，重载后保留迟到成功并派发独立分支', async () => {
  const { ctx, plugin, task, id, succeed, submitted, runGroup } = await setupGroup(
    ['A', 'B', 'C', 'D'], [['A', 'B'], ['B', 'C']], 1,
  )
  const run = runGroup()
  const state = (label: string) => ctx.flows.status(run.id).nodes.find(node => node.nodeId === id(label))?.status
  ctx.emit('hua/task/cancel-requested', task('A'))
  expect(['A', 'B', 'C', 'D'].map(state)).toEqual(['running', 'cancelled', 'cancelled', 'queued'])
  await plugin.dispose()
  succeed('A')
  await ctx.plugin(flows, { groupConcurrency: 1 })
  expect(submitted()).toEqual(['A', 'D'])
  succeed('D')
  expect(['A', 'B', 'C', 'D'].map(state)).toEqual(['succeeded', 'cancelled', 'cancelled', 'succeeded'])
  expect(ctx.flows.status(run.id).status).toBe('cancelled')
})

it('resumes waiting members after reload using the accepted graph despite canvas edits', async () => {
  const { ctx, canvasId, plugin, succeed, submitted, runGroup } = await setupGroup(['A', 'B'], [['A', 'B']])
  const run = runGroup()
  const edge = ctx.canvas.read(canvasId).edges[0]
  if (!edge) throw new Error('Missing fixture edge')
  await plugin.dispose()
  ctx.canvas.apply(canvasId, [{ op: 'disconnect', edgeId: edge.id }], origin)
  const reloaded = ctx.plugin(flows)
  await reloaded
  expect(submitted()).toEqual(['A'])
  await reloaded.dispose()
  succeed('A')
  await ctx.plugin(flows)
  expect(submitted()).toEqual(['A', 'B'])
  succeed('B')
  expect(ctx.flows.status(run.id).status).toBe('succeeded')
})

it('cancels a task whose ID is still being bound and submits no more group members', async () => {
  const { ctx, create, cancel, task, submitted, runGroup } = await setupGroup(['A', 'B'], [])
  const submit = create.getMockImplementation()
  if (!submit) throw new Error('Missing fixture submit implementation')
  let cancellation: Promise<void> | undefined
  create.mockImplementationOnce(request => {
    const run = ctx.flows.nodeState(request.origin.canvasId, request.origin.nodeId)
    expect(run).toMatchObject({ status: 'running' })
    if (!run) throw new Error('No reservation for starting member')
    cancellation = ctx.flows.cancel(run.runId)
    return submit(request)
  })
  const run = runGroup()
  await cancellation
  expect(cancel.mock.calls).toEqual([[task('A').id]])
  expect(submitted()).toEqual(['A'])
  expect(ctx.flows.status(run.id).status).toBe('cancelled')
})

it('checks the resolved request before reserving a billable run', async () => {
  const { ctx, canvasId, nodeId, create, database } = await setup()
  const accepts = vi.fn<(request: flows.NodeTaskRequest) => flows.TaskAuthorization | undefined>(() => undefined)
  expect(() => ctx.flows.run(canvasId, { nodeId }, origin, accepts)).toThrow('HUA_FLOW_TARGET_INVALID')
  expect(accepts).toHaveBeenCalledTimes(1)
  const request = accepts.mock.calls[0]?.[0]
  expect(request).toMatchObject({ source: 'byok', draft: { model } })
  expect(request?.draft.params).toEqual({ size: 'large', prompt: 'sky' })
  expect(new FlowStore(database).active()).toHaveLength(0)
  expect(create).not.toHaveBeenCalled()
})

it('never recreates an unbound Agent task from current canvas data after restart', async () => {
  const { ctx, plugin, database, canvasId, nodeId, create } = await setup()
  await plugin.dispose()
  const agent = { author: 'agent', sessionId: 'session', callId: 'call' } as const
  const id = new FlowStore(database).start(canvasId, agent, { nodeId })
  await ctx.plugin(flows)
  expect(ctx.flows.status(id).status).toBe('unknown')
  expect(create).not.toHaveBeenCalled()
})

it('resumes a reservation interrupted before task creation using the original key', async () => {
  const { ctx, plugin, database, canvasId, nodeId, create, settle } = await setup()
  await plugin.dispose()
  const id = new FlowStore(database).start(canvasId, origin, { nodeId })
  const cli = ctx.plugin(flows, { recoverOnStartup: false })
  await cli
  expect(ctx.flows.status(id).status).toBe('running')
  expect(create).not.toHaveBeenCalled()
  await cli.dispose()
  await ctx.plugin(flows)
  expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ idempotencyKey: `${id}:${nodeId}` }))
  const taskId = ctx.flows.nodeState(canvasId, nodeId)?.genTaskId
  if (!taskId) throw new Error('No recovered task')
  settle(taskId, 'succeeded', [{ role: 'output', ordinal: 0, slot: 'main', mediaId: newMediaObjectId() }])
  expect(ctx.flows.status(id).status).toBe('succeeded')
})

it('binds a committed task after a crash without creating it twice', async () => {
  const { ctx, plugin, database, canvasId, task, succeed, submitted, runGroup } = await setupGroup(['A', 'B'], [['A', 'B']])
  const run = runGroup()
  await plugin.dispose()
  database.transaction(db => db.run('UPDATE flow_node_states SET gen_task_id = NULL WHERE run_id = ?', [run.id]))
  await ctx.plugin(flows)
  expect(ctx.flows.nodeState(canvasId, task('A').origin.nodeId)?.genTaskId).toBe(task('A').id)
  succeed('A')
  succeed('B')
  expect(submitted()).toEqual(['A', 'B'])
  expect(ctx.flows.status(run.id).status).toBe('succeeded')
})

it('never replaces a missing bound task and skips its downstream nodes', async () => {
  const { ctx, plugin, database, submitted, runGroup } = await setupGroup(['A', 'B'], [['A', 'B']])
  const run = runGroup()
  await plugin.dispose()
  database.transaction(db => db.run("UPDATE flow_node_states SET gen_task_id = ? WHERE status = 'running'", [newGenTaskId()]))
  await ctx.plugin(flows)
  expect(ctx.flows.status(run.id)).toMatchObject({
    status: 'unknown', nodes: [{ status: 'unknown' }, { status: 'skipped' }],
  })
  expect(submitted()).toEqual(['A'])
})

it('retries a pending cancellation on reload even when no queued member remains', async () => {
  const { ctx, plugin, cancel, runGroup, submitted } = await setupGroup(['A'], [])
  const run = runGroup()
  cancel.mockRejectedValueOnce(new GenTaskError('HUA_TASK_CANCEL_UNCONFIRMED'))
  await expect(ctx.flows.cancel(run.id)).rejects.toMatchObject({ code: 'HUA_TASK_CANCEL_UNCONFIRMED' })
  await plugin.dispose()
  await ctx.plugin(flows)
  expect(cancel).toHaveBeenCalledTimes(2)
  expect(ctx.flows.status(run.id).status).toBe('cancelled')
  expect(submitted()).toEqual(['A'])
})

it('cancels a sent submission once it receives a remote ID', async () => {
  const { ctx, task, cancel, runGroup, submitted, settle } = await setupGroup(['A', 'B'], [['A', 'B']])
  const run = runGroup()
  const a = task('A')
  settle(a.id, 'submitting')
  cancel.mockRejectedValueOnce(new GenTaskError('HUA_TASK_STATE_CONFLICT'))
  await Promise.all([ctx.flows.cancel(run.id), ctx.flows.cancel(run.id)])
  expect(cancel).toHaveBeenCalledOnce()
  expect(ctx.flows.status(run.id).nodes[1]?.status).toBe('cancelled')
  ctx.emit('hua/task/updated', { ...a, status: 'running', providerTaskId: 'remote' }, 'submitting')
  expect(cancel).toHaveBeenCalledTimes(2)
  expect(ctx.flows.status(run.id).status).toBe('cancelled')
  expect(submitted()).toEqual(['A'])
})

it('does not submit an unbound reservation after cancellation survives a restart', async () => {
  const { ctx, plugin, database, canvasId, nodeId, create } = await setup()
  await plugin.dispose()
  const store = new FlowStore(database)
  const id = store.start(canvasId, origin, { nodeId })
  store.requestCancellation(id, ctx.genTasks)
  await ctx.plugin(flows)
  expect(ctx.flows.status(id).status).toBe('cancelled')
  expect(create).not.toHaveBeenCalled()
})

function shots() {
  return setupGroup(['A', 'B', 'C'], [['A', 'B'], ['B', 'C']], 2, 'video')
}

it('derives and imports each predecessor’s tail before submitting the next of three shots', async () => {
  const { ctx, canvasId, id, create, runGroup, submitted, succeed, derive, importStream } = await shots()
  const frames = [newMediaObjectId(), newMediaObjectId()]
  const pngs = [Buffer.from('tail A'), Buffer.from('tail B')] as const
  const imported: Uint8Array[] = []
  derive.mockResolvedValueOnce({ bytes: pngs[0] }).mockResolvedValueOnce({ bytes: pngs[1] })
  importStream.mockImplementation(async (stream: ReadableStream<Uint8Array>) => {
    const imageId = frames[imported.length]
    for await (const chunk of stream) imported.push(chunk)
    return { id: imageId }
  })
  const run = runGroup()
  expect(submitted()).toEqual(['A'])
  expect(derive).not.toHaveBeenCalled()
  const first = succeed('A')
  await vi.waitFor(() => {
    expect(submitted()).toEqual(['A', 'B'])
  })
  const second = succeed('B')
  await vi.waitFor(() => {
    expect(submitted()).toEqual(['A', 'B', 'C'])
  })
  const third = succeed('C')
  expect(derive.mock.calls).toEqual([
    [first, { kind: 'tail_frame' }, expect.any(AbortSignal)],
    [second, { kind: 'tail_frame' }, expect.any(AbortSignal)],
  ])
  expect(imported).toEqual(pngs)
  expect(importStream).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ purpose: 'derived', mimeHint: 'image/png' }))
  expect(create.mock.calls.map(([request]) => request.draft.media)).toEqual([
    [], ...frames.map(mediaObjectId => [{ mediaObjectId, kind: 'image', role: 'first_frame' }]),
  ])
  expect(ctx.flows.status(run.id).status).toBe('succeeded')
  expect(ctx.flows.effectiveOutput(canvasId, id('C'))).toEqual([third])
})

it('continues a selected video in a batch and follows the first latest video after clearing selection', async () => {
  const { ctx, canvasId, id, task, settle, derive, importStream } = await shots()
  const nodeId = id('A')
  ctx.flows.run(canvasId, { nodeId }, origin)
  const taskId = task('A').id
  const videos = [newMediaObjectId(), newMediaObjectId()]
  settle(taskId, 'succeeded', videos.map((mediaId, ordinal) => ({ ordinal, mediaId, role: 'output', slot: 'main' })))
  const image = newMediaObjectId()
  derive.mockResolvedValue({ bytes: Buffer.from('png') })
  importStream.mockResolvedValue({ id: image })
  ctx.flows.selectOutput(canvasId, nodeId, { taskId, index: 1 }, origin)
  const run = ctx.flows.run(canvasId, { nodeId: id('B') }, origin)
  await vi.waitFor(() => {
    expect(ctx.flows.status(run.id).nodes[0]?.genTaskId).toBeDefined()
  })
  ctx.flows.selectOutput(canvasId, nodeId, null, origin)
  await expect(flows.resolveNodeMediaInputs(ctx, ctx.canvas.read(canvasId), id('B'))).resolves.toEqual([
    { kind: 'image', role: 'first_frame', mediaObjectId: image },
  ])
  expect(derive.mock.calls.map(([video]) => video)).toEqual([videos[1], videos[0]])
})

it('rejects missing outputs and unsupported or over-limit first frames before derivation or submission', async () => {
  const { ctx, canvasId, id, capabilities, derive, submitted, succeed } = await shots()
  const run = () => ctx.flows.run(canvasId, { nodeId: id('B') }, origin)
  expect(run).toThrow(expect.objectContaining({ code: 'HUA_FLOW_NO_OUTPUT' }))
  ctx.flows.run(canvasId, { nodeId: id('A') }, origin)
  succeed('A')
  capabilities.supportsFirstFrame = false
  expect(run).toThrow(expect.objectContaining({ code: 'HUA_FLOW_INPUT_UNSUPPORTED' }))
  capabilities.supportsFirstFrame = true
  capabilities.maxInputImages = 0
  expect(run).toThrow(expect.objectContaining({ code: 'HUA_FLOW_INPUT_LIMIT' }))
  expect(derive).not.toHaveBeenCalled()
  expect(submitted()).toEqual(['A'])
})

it.each(['derive', 'import'] as const)('fails a continuation on %s error and skips its descendants', async stage => {
  const { ctx, runGroup, derive, importStream, submitted, succeed, events } = await shots()
  const error = new Error('private media path')
  if (stage === 'derive') derive.mockRejectedValue(error)
  else {
    derive.mockResolvedValue({ bytes: Buffer.from('png') })
    importStream.mockRejectedValue(error)
  }
  const run = runGroup()
  const plannedInput = { model, params: { prompt: 'B' }, media: [{ kind: 'image', role: 'first_frame' }] }
  expect(ctx.flows.status(run.id).nodes[1]).toMatchObject({ status: 'queued', plannedInput })
  succeed('A')
  await vi.waitFor(() => {
    expect(ctx.flows.status(run.id)).toMatchObject({
      status: 'failed', nodes: [
        { status: 'succeeded' },
        { status: 'failed', errorCode: 'HUA_FLOW_TAIL_FRAME_FAILED', plannedInput },
        { status: 'skipped', errorCode: 'HUA_FLOW_UPSTREAM_FAILED' },
      ],
    })
  })
  expect(submitted()).toEqual(['A'])
  expect(JSON.stringify(events)).not.toContain(error.message)
})

it('stops a downstream shot still deriving its input when its completed root is cancelled', async () => {
  const { ctx, canvasId, id, derive, importStream, submitted, succeed } = await shots()
  const tail = Promise.withResolvers<{ bytes: Buffer }>()
  derive.mockReturnValue(tail.promise)
  const first = ctx.flows.run(canvasId, { nodeId: id('A') }, origin)
  succeed('A')
  const next = ctx.flows.run(canvasId, { nodeId: id('B') }, origin)
  ctx.on('hua/canvas/run-cancel-requested', (view, related) => {
    if (view.id === first.id) related.add(next.id)
  })
  await ctx.flows.cancel(first.id)
  expect(derive.mock.calls[0]?.[2]?.aborted).toBe(true)
  tail.resolve({ bytes: Buffer.from('late') })
  await tail.promise
  expect(ctx.flows.status(next.id).status).toBe('cancelled')
  expect(importStream).not.toHaveBeenCalled()
  expect(submitted()).toEqual(['A'])
})

it('keeps the resolved tail frame when task creation fails after extraction', async () => {
  const { ctx, runGroup, derive, importStream, create, succeed } = await shots()
  const frame = newMediaObjectId()
  derive.mockResolvedValue({ bytes: Buffer.from('png') })
  importStream.mockResolvedValue({ id: frame })
  const run = runGroup()
  create.mockImplementationOnce(() => { throw new Error('task creation failed') })
  succeed('A')
  await vi.waitFor(() => {
    expect(ctx.flows.status(run.id).nodes[1]).toMatchObject({
      status: 'failed', errorCode: 'HUA_FLOW_TASK_FAILED',
      plannedInput: { params: { prompt: 'B' }, media: [{ role: 'first_frame', mediaObjectId: frame }] },
    })
  })
})

it('cancels a pending tail frame and ignores a late result before task creation', async () => {
  const { ctx, runGroup, derive, importStream, submitted, succeed, cancel } = await shots()
  const tail = Promise.withResolvers<{ bytes: Buffer }>()
  derive.mockReturnValue(tail.promise)
  const run = runGroup()
  succeed('A')
  expect(derive).toHaveBeenCalledOnce()
  await ctx.flows.cancel(run.id)
  expect(derive.mock.calls[0]?.[2]?.aborted).toBe(true)
  tail.resolve({ bytes: Buffer.from('late') })
  await tail.promise
  expect(ctx.flows.status(run.id).status).toBe('cancelled')
  expect(cancel).not.toHaveBeenCalled()
  expect(importStream).not.toHaveBeenCalled()
  expect(submitted()).toEqual(['A'])
})

function connectUpload({ ctx, canvasId, id, nodeType }: Awaited<ReturnType<typeof setupGroup>>) {
  const upload = newNodeId()
  const media = { mediaObjectId: newMediaObjectId(), kind: 'image' as const, mimeType: 'image/png' }
  ctx.canvasYjs.transact(canvasId, origin, [{
    kind: 'write_node', node: {
      id: upload, createdBy: 'person', frame: { position: { x: 0, y: 0 } },
      data: { nodeType: 'local_upload', title: 'A', media },
    },
  }])
  ctx.canvas.apply(canvasId, [{ op: 'connect', edge: {
    kind: 'media', source: upload, target: id('B'), targetSlot: nodeType === 'video_generation' ? 'firstFrame' : 'inputImages',
  } }], origin)
  return {
    replace: () => ctx.canvas.apply(canvasId, [{
      op: 'update_node', nodeId: upload, patch: { nodeType: 'local_upload', media: { ...media, mediaObjectId: newMediaObjectId() } },
    }], origin),
    restore: () => ctx.canvas.apply(canvasId, [{
      op: 'update_node', nodeId: upload, patch: { nodeType: 'local_upload', selectedUpload: 0 },
    }], origin),
  }
}

it('reports a changed upload through an unchanged continuation and clears both shots without running', async () => {
  const fixture = await setupGroup(['B', 'C'], [['B', 'C']], 2, 'video')
  const { runGroup, succeed, task, derive, importStream, events, submitted } = fixture
  const upload = connectUpload(fixture)
  derive.mockResolvedValue({ bytes: Buffer.from('tail') })
  importStream.mockResolvedValue({ id: newMediaObjectId() })
  runGroup()
  succeed('B')
  await vi.waitFor(() => { expect(task('C')).toBeDefined() })
  succeed('C')
  events.length = 0
  upload.replace()
  await vi.waitFor(() => { expect(events[0]?.nodes.map(node => node.staleReason)).toEqual(['upload', 'upload']) })
  upload.restore()
  await vi.waitFor(() => { expect(events[1]?.nodes.map(node => node.stale)).toEqual([false, false]) })
  expect(submitted()).toEqual(['B', 'C'])
  expect(derive).toHaveBeenCalledTimes(1)
})

it('updates the reason while a mixed input stays stale and clears it after both selections are restored', async () => {
  const fixture = await setupGroup(['G', 'B'], [['G', 'B']])
  const { ctx, canvasId, id, runGroup, task, settle, succeed, events, submitted } = fixture
  const upload = connectUpload(fixture)
  runGroup()
  const taskId = task('G').id
  settle(taskId, 'succeeded', [newMediaObjectId(), newMediaObjectId()].map((mediaId, ordinal) => ({
    ordinal, mediaId, role: 'output', slot: 'main',
  })))
  succeed('B')
  events.length = 0
  ctx.flows.selectOutput(canvasId, id('G'), { taskId, index: 1 }, origin)
  expect(events[0]?.nodes[1]).toMatchObject({ stale: true, staleReason: 'upstream' })
  upload.replace()
  await vi.waitFor(() => { expect(events[1]?.nodes[1]?.staleReason).toBe('upload') })
  upload.restore()
  await vi.waitFor(() => { expect(events[2]?.nodes[1]?.staleReason).toBe('upstream') })
  ctx.flows.selectOutput(canvasId, id('G'), null, origin)
  expect(events[3]?.nodes[1]?.stale).toBe(false)
  expect(events[3]?.nodes[1]?.staleReason).toBeUndefined()
  expect(submitted()).toEqual(['G', 'B'])
})

it('propagates media changes once per run, clears on reselection and retains the baseline on failed retry', async () => {
  const { ctx, canvasId, id, task, settle, succeed, runGroup, events } =
    await setupGroup(['A', 'B', 'C', 'D'], [['A', 'B'], ['B', 'C']])
  const run = runGroup()
  const initial = { taskId: task('A').id, index: 0 }
  for (const label of ['A', 'B', 'C', 'D']) succeed(label)
  const stale = (label: string) => ctx.flows.nodeState(canvasId, id(label))?.stale
  const rerun = (label: string) => ctx.flows.run(canvasId, { nodeId: id(label) }, origin)
  const select = (selected: typeof initial | null) => { ctx.flows.selectOutput(canvasId, id('A'), selected, origin) }
  select(initial)
  const next = rerun('A')
  events.length = 0
  succeed('A')
  expect(events.map(event => event.id)).toEqual([next.id])
  expect(stale('B')).toBe(false)

  events.length = 0
  select(null)
  expect(events.map(event => event.id)).toEqual([run.id])
  expect(events[0]?.nodes.filter(node => node.stale).map(node => node.nodeId)).toEqual([id('B'), id('C')])
  expect(['A', 'B', 'C', 'D'].map(stale)).toEqual([false, true, true, false])
  select(initial)
  expect(events).toHaveLength(2)
  expect(events[1]?.nodes.every(node => node.stale === false)).toBe(true)
  select(initial)
  expect(events).toHaveLength(2)

  select(null)
  rerun('B')
  expect(stale('B')).toBe(true)
  settle(task('B').id, 'failed')
  expect(stale('B')).toBe(true)
  rerun('B')
  succeed('B')
  expect(stale('B')).toBe(false)
  expect(stale('C')).toBe(true)
  rerun('C')
  succeed('C')
  expect(stale('C')).toBe(false)
  rerun('B')
  succeed('B')
  expect(stale('C')).toBe(true)
})

it('restores successful inputs after reload and observes direct canvas edits without duplicate flow events', async () => {
  const { ctx, canvasId, id, task, succeed, plugin, runGroup, events } = await setupGroup(['A', 'B'], [['A', 'B']])
  const run = runGroup()
  const selectedOutput = { taskId: task('A').id, index: 0 }
  succeed('A')
  succeed('B')
  ctx.flows.run(canvasId, { nodeId: id('A') }, origin)
  succeed('A')
  expect(ctx.flows.nodeState(canvasId, id('B'))?.stale).toBe(true)
  await plugin.dispose()
  await ctx.plugin(flows)
  expect(ctx.flows.status(run.id).nodes[1]?.stale).toBe(true)
  events.length = 0
  ctx.canvas.apply(canvasId, [{
    op: 'update_node', nodeId: id('A'), patch: { nodeType: 'image_generation', selectedOutput },
  }], origin)
  await vi.waitFor(() => { expect(events).toHaveLength(1) })
  expect(events[0]).toMatchObject({ id: run.id, nodes: [{ stale: false }, { stale: false }] })
})

it('tracks direct output changes after reload from a subscription without a prior query', async () => {
  const { ctx, canvasId, id, task, settle, succeed, plugin, events } = await setupGroup(['A', 'B'], [['A', 'B']])
  ctx.flows.run(canvasId, { nodeId: id('A') }, origin)
  const upstreamTask = task('A')
  const outputs = [newMediaObjectId(), newMediaObjectId()]
  settle(upstreamTask.id, 'succeeded', outputs.map((mediaId, ordinal) => ({
    role: 'output', ordinal, slot: 'main', mediaId,
  })))
  ctx.flows.selectOutput(canvasId, id('A'), { taskId: upstreamTask.id, index: 0 }, origin)
  const run = ctx.flows.run(canvasId, { nodeId: id('B') }, origin)
  succeed('B')

  await plugin.dispose()
  await ctx.plugin(flows)
  events.length = 0
  const observe = vi.spyOn(ctx.flows, 'observe')
  const remote = new flows.FlowsRemoteController(ctx)
  const abort = new AbortController()
  const stream = remote.follow({ canvasId }, abort.signal)[Symbol.asyncIterator]()
  expect(observe).toHaveBeenCalledWith(canvasId)
  const first = stream.next()
  const select = (index: number) => ctx.canvas.apply(canvasId, [{
    op: 'update_node', nodeId: id('A'), patch: { nodeType: 'image_generation', selectedOutput: { taskId: upstreamTask.id, index } },
  }], origin)

  select(1)
  await vi.waitFor(() => { expect(events).toHaveLength(1) })
  const stale = await first
  expect(stale).toMatchObject({ done: false, value: { id: run.id, nodes: [{ nodeId: id('B'), stale: true }] } })
  const freshPromise = stream.next()
  select(0)
  await vi.waitFor(() => { expect(events).toHaveLength(2) })
  const fresh = await freshPromise
  expect(fresh).toMatchObject({ done: false, value: { id: run.id, nodes: [{ nodeId: id('B'), stale: false }] } })
  expect(events.filter(event => event.id === run.id)).toHaveLength(2)
  abort.abort()
  await stream.next()
})

it('compares continuation videos captured before derivation and reports the person’s second-shot choice to facts', async () => {
  const { ctx, canvasId, id, task, settle, succeed, runGroup, derive, importStream, events } = await shots()
  derive.mockResolvedValue({ bytes: Buffer.from('tail') })
  importStream.mockResolvedValue({ id: newMediaObjectId() })
  const run = runGroup()
  succeed('A')
  await vi.waitFor(() => { expect(task('B')).toBeDefined() })
  const taskId = task('B').id
  const videos = [newMediaObjectId(), newMediaObjectId()]
  settle(taskId, 'succeeded', videos.map((mediaId, ordinal) => ({ ordinal, mediaId, role: 'output', slot: 'main' })))
  const select = (index: number) => { ctx.flows.selectOutput(canvasId, id('B'), { taskId, index }, origin) }
  const sessionId = ctx.canvas.bindSession(canvasId, SessionId('second-shot'))
  ctx.provide('agents', { get: () => undefined })
  const facts = new HuaFactsService(ctx, factsConfig({}))
  const before = ctx.canvas.read(canvasId).seq
  select(1)
  await vi.waitFor(() => { expect(task('C')).toBeDefined() })
  succeed('C')
  expect(ctx.flows.status(run.id).nodes[2]).toMatchObject({ status: 'succeeded', stale: true, staleReason: 'continuation' })
  expect((await facts.changes(sessionId, before)).changes).toEqual([{
    seq: before + 1, nodeId: id('B'), origin, kind: 'output_selected', field: 'mediaView',
    summary: `Task ${taskId}, output 2`,
  }])
  events.length = 0
  select(0)
  select(1)
  expect(events.map(event => event.nodes[2]?.stale)).toEqual([false, true])
  expect(ctx.flows.nodeState(canvasId, id('B'))?.stale).toBe(false)
})

it('publishes downstream changes when recovery settles an upstream retry before the first query', async () => {
  const { ctx, canvasId, id, succeed, plugin, runGroup, events } = await setupGroup(['A', 'B'], [['A', 'B']])
  const group = runGroup()
  succeed('A')
  succeed('B')
  const retry = ctx.flows.run(canvasId, { nodeId: id('A') }, origin)
  await plugin.dispose()
  events.length = 0
  succeed('A')
  await ctx.plugin(flows)
  expect(events.map(event => event.id)).toEqual([retry.id, group.id])
  expect(events[1]?.nodes[1]).toMatchObject({ nodeId: id('B'), stale: true })
})

it.each(['unchanged', 'params', 'prompt', 'model', 'dependency', 'reload'] as const)(
  'binds queued direct BYOK inputs while allowing the planned upstream output (%s)', async change => {
    const { ctx, canvasId, groupId, id, nodeType, create, plugin, succeed, submitted } = await setupGroup(['A', 'B'], [['A', 'B']])
    const spec = ctx.generation.spec.bind(ctx.generation)
    ctx.set('generation', { spec, validate: (draft: unknown) => draft } as never)
    const estimate = { direct: true, currency: 'UNPRICED', amount: 0, metrics: {} } as const
    const agent = { author: 'agent', sessionId: 'session', callId: 'call' } as const
    const run = ctx.flows.run(canvasId, { groupId }, agent, { estimates: new Map([[id('A'), estimate], [id('B'), estimate]]) })
    expect(submitted()).toEqual(['A'])
    if (change === 'reload') await plugin.dispose()
    if (change === 'dependency') {
      ctx.canvas.apply(canvasId, [{ op: 'disconnect', edgeId: ctx.canvas.read(canvasId).edges[0]!.id }], origin)
    } else if (change !== 'unchanged') {
      ctx.canvas.apply(canvasId, [{ op: 'update_node', nodeId: id('B'), patch: {
        nodeType,
        ...(change === 'params' && { params: { size: 'small' } }),
        ...(change === 'model' && { model: ModelKeySchema.parse('other') }),
        ...((change === 'prompt' || change === 'reload') && { prompt: 'edited' }),
      } }], origin)
    }
    const mediaObjectId = succeed('A')
    if (change === 'reload') await ctx.plugin(flows)
    if (change === 'unchanged') {
      expect(submitted()).toEqual(['A', 'B'])
      expect(create.mock.calls[1]?.[0].draft.media).toMatchObject([{ mediaObjectId }])
    } else {
      expect(submitted()).toEqual(['A'])
      expect(ctx.flows.status(run.id).nodes.find(member => member.nodeId === id('B')))
        .toMatchObject({ status: 'failed', errorCode: 'HUA_FLOW_INPUT_CHANGED' })
    }
  },
)

async function setupCloudGroup(members: readonly string[], edges: readonly (readonly [string, string])[], concurrency = 2) {
  const fixture = await setupGroup(members, edges, concurrency)
  const { ctx, canvasId, groupId, id, nodeType } = fixture
  ctx.canvas.apply(canvasId, members.map(label => ({
    op: 'update_node' as const, nodeId: id(label), patch: { nodeType, params: { size: 'large' } },
  })), origin)
  const terms = { accountId: 'account-1', environment: 'https://api.example.test', priceVersion: '3' }
  const specFor = (params?: Readonly<Record<string, unknown>>): PriceSpec | undefined =>
    typeof params?.size === 'string' ? { size: params.size } : undefined
  const price = (expiresAt: number, amount = 25, spec: PriceSpec | undefined = { size: 'large' }): CostEstimate => ({
    currency: 'HUA_CREDIT', amount, metrics: {}, ...(spec && { spec }), cloud: { ...terms, expiresAt },
  })
  const quote = vi.fn<typeof ctx.generation.quote>(async task => price(Date.now() + 60_000, 25, specFor(task.params)))
  const spec = ctx.generation.spec.bind(ctx.generation)
  ctx.set('generation', { spec, validate: (draft: unknown) => draft, quote } as never)
  vi.spyOn(ctx.connections, 'resolveSource').mockReturnValue('cloud')
  const agent = { author: 'agent', sessionId: 'session', callId: 'call' } as const
  const run = (expiresAt = Date.now() + 60_000) => {
    const snapshot = ctx.canvas.read(canvasId)
    return ctx.flows.run(canvasId, { groupId }, agent, {
      estimates: new Map(members.map(label => {
        const nodeId = id(label)
        const data = snapshot.nodes.find(node => node.id === nodeId)?.data
        return [nodeId, price(expiresAt, 25, data && 'mediaView' in data ? specFor(data.params) : undefined)]
      })),
    })
  }
  return { ...fixture, terms, price, quote, run }
}

it('passes the resolved manual node quote to the cloud task', async () => {
  const { ctx, canvasId, id, create, quote } = await setupCloudGroup(['A'], [])
  ctx.flows.run(canvasId, { nodeId: id('A') }, origin)
  await vi.waitFor(() => { expect(create).toHaveBeenCalledOnce() })
  expect(quote).toHaveBeenCalledOnce()
  expect(create.mock.calls[0]?.[0]).toMatchObject({
    source: 'cloud', origin: { initiator: { author: 'person' } },
    quote: { currency: 'HUA_CREDIT', amount: 25, spec: { size: 'large' } },
  })
})

it('quotes every cloud member again while the original approval remains valid and submits it with the refreshed expiry', async () => {
  const { ctx, create, quote, run, succeed, submitted } = await setupCloudGroup(['A', 'B'], [['A', 'B']])
  let now = 1_700_000_000_000
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  onTestFinished(() => { clock.mockRestore() })
  const { id } = run(now + 60_000)
  expect(create).not.toHaveBeenCalled()
  await vi.waitFor(() => { expect(submitted()).toEqual(['A']) })
  expect(quote).toHaveBeenCalledOnce()
  now += 30_000
  succeed('A')
  await vi.waitFor(() => { expect(submitted()).toEqual(['A', 'B']) })
  expect(quote).toHaveBeenCalledTimes(2)
  for (const [request] of create.mock.calls) {
    expect(request).toMatchObject({
      source: 'cloud',
      draft: { model, params: { size: 'large' } },
      quote: { amount: 25, spec: { size: 'large' }, cloud: { priceVersion: '3' } },
    })
  }
  expect(create.mock.calls[1]?.[0].quote?.cloud?.expiresAt).toBe(now + 60_000)
  succeed('B')
  expect(ctx.flows.status(id).status).toBe('succeeded')
})

it.each(['specification', 'prompt', 'model', 'input', 'returned spec'] as const)(
  'stops a waiting cloud member when its %s changes while upstream runs',
  async change => {
    const { ctx, canvasId, id: nodeId, nodeType, create, price, quote, run, succeed, submitted } =
      await setupCloudGroup(['A', 'B'], [['A', 'B']])
    const { id } = run()
    await vi.waitFor(() => { expect(submitted()).toEqual(['A']) })
    if (change === 'specification') {
      ctx.canvas.apply(canvasId, [{
        op: 'update_node', nodeId: nodeId('B'), patch: { nodeType, params: { size: 'small' } },
      }], origin)
    } else if (change === 'prompt') {
      ctx.canvas.apply(canvasId, [{
        op: 'update_node', nodeId: nodeId('B'), patch: { nodeType, prompt: 'edited' },
      }], origin)
    } else if (change === 'input') {
      const edge = ctx.canvas.read(canvasId).edges.find(item => item.target === nodeId('B'))!
      ctx.canvas.apply(canvasId, [{ op: 'disconnect', edgeId: edge.id }], origin)
    } else if (change === 'model') {
      ctx.canvas.apply(canvasId, [{
        op: 'update_node', nodeId: nodeId('B'), patch: { nodeType, model: ModelKeySchema.parse('other') },
      }], origin)
    } else {
      quote.mockResolvedValue(price(Date.now() + 60_000, 25, { size: 'small' }))
    }
    succeed('A')
    await vi.waitFor(() => { expect(ctx.flows.status(id).status).toBe('failed') })
    expect(quote).toHaveBeenCalledTimes(2)
    expect(create).toHaveBeenCalledOnce()
    expect(submitted()).toEqual(['A'])
    expect(ctx.flows.nodeState(canvasId, nodeId('B'))).toMatchObject({
      status: 'failed',
      errorCode: 'HUA_FLOW_INPUT_CHANGED',
      errorDetail: '节点输入、账号或计价条件已变化，或费用上涨，请重新估价并确认。',
    })
  },
)

it.each([25, 24])('submits the downstream member once after ten minutes at %i credits', async amount => {
  const { ctx, create, price, quote, run, succeed, submitted } = await setupCloudGroup(['A', 'B'], [['A', 'B']])
  let now = 1_700_000_000_000
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  onTestFinished(() => { clock.mockRestore() })
  const { id } = run(now + 60_000)
  await vi.waitFor(() => { expect(submitted()).toEqual(['A']) })
  now += 600_000
  quote.mockResolvedValue(price(now + 60_000, amount))
  succeed('A')
  await vi.waitFor(() => { expect(submitted()).toEqual(['A', 'B']) })
  expect(quote).toHaveBeenCalledTimes(2)
  expect(create.mock.calls[1]?.[0].quote?.amount).toBe(25)
  succeed('B')
  expect(ctx.flows.status(id).status).toBe('succeeded')
})

it('submits a concurrency-queued sibling member once after waiting more than 60 seconds', async () => {
  const { ctx, create, price, quote, run, succeed, submitted } = await setupCloudGroup(['A', 'B'], [], 1)
  let now = 1_700_000_000_000
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  onTestFinished(() => { clock.mockRestore() })
  const { id } = run(now + 60_000)
  await vi.waitFor(() => { expect(submitted()).toEqual(['A']) })
  expect(quote).toHaveBeenCalledOnce()
  now += 90_000
  quote.mockResolvedValue(price(now + 60_000, 25))
  succeed('A')
  await vi.waitFor(() => { expect(submitted()).toEqual(['A', 'B']) })
  expect(quote).toHaveBeenCalledTimes(2)
  expect(create).toHaveBeenCalledTimes(2)
  expect(create.mock.calls[1]?.[0].quote?.cloud?.expiresAt).toBe(now + 60_000)
  succeed('B')
  expect(ctx.flows.status(id).status).toBe('succeeded')
})

it.each(['account', 'environment', 'price version', 'amount'])(
  'stops a waiting member when its cloud %s differs from the approval',
  async change => {
    const { ctx, terms, price, quote, run, succeed, submitted } = await setupCloudGroup(['A', 'B'], [['A', 'B']])
    const { id } = run()
    await vi.waitFor(() => { expect(submitted()).toEqual(['A']) })
    if (change === 'account') terms.accountId = 'account-2'
    if (change === 'environment') terms.environment = 'https://other.example.test'
    if (change === 'price version') terms.priceVersion = '4'
    const amount = change === 'amount' ? 26 : 25
    quote.mockResolvedValue(price(Date.now() + 60_000, amount))
    succeed('A')
    await vi.waitFor(() => { expect(ctx.flows.status(id).status).toBe('failed') })
    expect(ctx.flows.status(id).nodes).toContainEqual(expect.objectContaining({ status: 'failed', errorCode: 'HUA_FLOW_INPUT_CHANGED' }))
    expect(submitted()).toEqual(['A'])
  },
)

it('reports a failed cloud quote as a task failure and cancels a pending one without submitting', async () => {
  const failed = await setupCloudGroup(['A'], [])
  failed.quote.mockRejectedValue(new Error('offline'))
  const { id } = failed.run()
  await vi.waitFor(() => { expect(failed.ctx.flows.status(id).nodes).toMatchObject([{ status: 'failed', errorCode: 'HUA_FLOW_TASK_FAILED' }]) })
  const pending = await setupCloudGroup(['A'], [])
  let signal: AbortSignal | undefined
  pending.quote.mockImplementation((_task, _source, current) => {
    signal = current
    return new Promise(() => {})
  })
  const run = pending.run()
  await vi.waitFor(() => { expect(signal).toBeDefined() })
  await pending.ctx.flows.cancel(run.id)
  expect(signal?.aborted).toBe(true)
  expect(pending.ctx.flows.status(run.id).status).toBe('cancelled')
  expect(failed.create).not.toHaveBeenCalled()
  expect(pending.create).not.toHaveBeenCalled()
})
