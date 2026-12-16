import { Context } from '@deepseek-ai/cordis'
import { createFakeFlows, type FlowRunView } from '@hua/flows'
import { newCanvasId, newGenTaskId, newNodeId } from '@hua/ids'
import { describe, expect, it, onTestFinished } from 'vitest'
import { flowsContract } from './contract.ts'

const origin = { author: 'person', clientId: 'test' } as const

describe('ctx.flows with the in-memory provider', () => {
  flowsContract(view => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const events: FlowRunView[] = []
    const canvasId = newCanvasId()
    const [nodeId, siblingId, groupId] = [newNodeId(), newNodeId(), newNodeId()] as const
    ctx.on('hua/canvas/run-state', snapshot => { events.push(snapshot) })
    ctx.provide('flows', createFakeFlows({
      groupNodes: (canvas, group) => canvas === canvasId && group === groupId ? [nodeId, siblingId] : undefined,
      mediaView: (canvas, node) => canvas === canvasId && node === nodeId ? view : undefined,
      emit: snapshot => { ctx.emit('hua/canvas/run-state', snapshot) },
    }))
    return { flows: ctx.flows, canvasId, nodeId, siblingId, groupId, events }
  })
})

it('isolates identical node IDs across canvases and independent fakes', () => {
  const flows = createFakeFlows()
  const first = newCanvasId()
  const second = newCanvasId()
  const nodeId = newNodeId()
  const a = flows.run(first, { nodeId }, origin)
  const b = flows.run(second, { nodeId }, origin)
  const genTaskId = newGenTaskId()
  flows.settleNode(a.id, nodeId, { status: 'succeeded', genTaskId })
  expect(flows.status(a.id).status).toBe('succeeded')
  expect(flows.nodeState(first, nodeId)).toMatchObject({ runId: a.id, status: 'succeeded', genTaskId })
  expect(flows.nodeState(second, nodeId)).toMatchObject({ runId: b.id, status: 'running' })
  expect(flows.effectiveOutput(first, nodeId)).toBeUndefined()
  expect(createFakeFlows().nodeState(first, nodeId)).toBeUndefined()
})

it('keeps independent branches running after a failure and records the downstream skip', () => {
  const [source, downstream, independent] = [newNodeId(), newNodeId(), newNodeId()] as const
  const canvasId = newCanvasId()
  const events: FlowRunView[] = []
  const flows = createFakeFlows({
    groupNodes: () => [source, downstream, independent],
    emit: view => { events.push(view) },
  })
  const { id } = flows.run(canvasId, { groupId: newNodeId() }, origin)
  flows.settleNode(id, source, { status: 'failed', errorCode: 'HUA_FLOW_TASK_FAILED', errorDetail: 'timeout' })
  flows.settleNode(id, downstream, { status: 'skipped', errorCode: 'HUA_FLOW_UPSTREAM_FAILED' })
  expect(flows.status(id).status).toBe('running')
  flows.settleNode(id, independent, { status: 'succeeded', genTaskId: newGenTaskId() })
  expect(flows.status(id).status).toBe('failed')
  expect(flows.nodeState(canvasId, source)).toMatchObject({ status: 'failed', errorDetail: 'timeout' })
  expect(flows.nodeState(canvasId, downstream)).toMatchObject({ status: 'skipped', errorCode: 'HUA_FLOW_UPSTREAM_FAILED' })
  expect(events.map(view => view.status)).toEqual(['running', 'running', 'running', 'failed'])
  expect(events.at(-1)).toEqual(flows.status(id))
})

it('preserves completed and unknown results when cancelling remaining members and ignores late delivery', async () => {
  const [done, uncertain, pending] = [newNodeId(), newNodeId(), newNodeId()] as const
  const events: FlowRunView[] = []
  const flows = createFakeFlows({
    groupNodes: () => [done, uncertain, pending],
    emit: view => { events.push(view) },
  })
  const { id } = flows.run(newCanvasId(), { groupId: newNodeId() }, origin)
  flows.settleNode(id, done, { status: 'succeeded', genTaskId: newGenTaskId() })
  flows.settleNode(id, uncertain, { status: 'unknown', genTaskId: newGenTaskId() })
  await flows.cancel(id)
  flows.settleNode(id, pending, { status: 'succeeded', genTaskId: newGenTaskId() })
  expect(events).toHaveLength(4)
  expect(flows.status(id).status).toBe('unknown')
  expect(flows.status(id).nodes.map(node => node.status)).toEqual(['succeeded', 'unknown', 'cancelled'])
})

it('rejects empty groups, duplicate members and outcomes for unrelated nodes', () => {
  const nodeId = newNodeId()
  const canvasId = newCanvasId()
  const members: typeof nodeId[] = []
  const flows = createFakeFlows({ groupNodes: () => members })
  const runGroup = () => flows.run(canvasId, { groupId: newNodeId() }, origin)
  const invalidTarget = { code: 'HUA_FLOW_TARGET_INVALID' }
  expect(runGroup).toThrow(expect.objectContaining(invalidTarget))
  members.push(nodeId, nodeId)
  expect(runGroup).toThrow(expect.objectContaining(invalidTarget))
  const { id } = flows.run(canvasId, { nodeId }, origin)
  expect(() => {
    flows.settleNode(id, newNodeId(), { status: 'succeeded', genTaskId: newGenTaskId() })
  }).toThrow(expect.objectContaining(invalidTarget))
  expect(flows.status(id).status).toBe('running')
})
