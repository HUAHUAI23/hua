/** Shared behavior for the fake and Host providers with generation held in flight. */
import type { NodeMediaView } from '@hua/contracts'
import { FlowError, newFlowRunId, type Flows, type FlowRunView } from '@hua/flows'
import { isUuidV7, newGenTaskId, newMediaObjectId, newNodeId, type CanvasId, type NodeId } from '@hua/ids'
import { expect, it } from 'vitest'

interface Fixture {
  readonly flows: Flows
  readonly canvasId: CanvasId
  readonly nodeId: NodeId
  readonly siblingId: NodeId
  readonly groupId: NodeId
  readonly events: readonly FlowRunView[]
}

const origin = { author: 'agent', sessionId: 'session', callId: 'call' } as const

/**
 * Exercises only the public Host service and the run-state event.
 * @param setup - creates a two-member group with an optional media view on the first member.
 */
export function flowsContract(setup: (view?: NodeMediaView) => Fixture | Promise<Fixture>): void {
  singleNodeContract(setup)
  it('tracks the newest run per member when a previous group is cancelled', async () => {
    const { flows, canvasId, nodeId, siblingId, groupId } = await setup()
    const group = flows.run(canvasId, { groupId }, origin)
    expect(group.target).toEqual({ groupId })
    expect(flows.status(group.id).nodes.map(node => node.nodeId).sort()).toEqual([nodeId, siblingId].sort())
    const newer = flows.run(canvasId, { nodeId }, origin)
    expect(newer.id).not.toBe(group.id)
    expect(flows.activeRuns(canvasId).map(run => run.id).sort()).toEqual([group.id, newer.id].sort())
    await flows.cancel(group.id)
    expect(flows.activeRuns(canvasId).map(run => run.id)).toEqual([newer.id])
    expect(flows.nodeState(canvasId, siblingId)).toMatchObject({ runId: group.id, status: 'cancelled' })
    expect(flows.nodeState(canvasId, nodeId)?.runId).toBe(newer.id)
    expect(flows.status(newer.id).status).toBe('running')
  })
}

type NodeFixture = Omit<Fixture, 'siblingId' | 'groupId'>

/**
 * Shared cases for providers with single-node execution.
 * @param setup - Creates a runnable node with optional successful versions.
 */
export function singleNodeContract(setup: (view?: NodeMediaView) => NodeFixture | Promise<NodeFixture>): void {
  it('publishes the accepted node run and keeps its snapshot stable across cancellation', async () => {
    const { flows, canvasId, nodeId, events } = await setup()
    expect(flows.nodeState(canvasId, nodeId)).toBeUndefined()
    const run = flows.run(canvasId, { nodeId }, origin)
    expect(isUuidV7(run.id)).toBe(true)
    expect(run).toMatchObject({ canvasId, target: { nodeId }, origin, status: 'running' })
    const initial = flows.status(run.id)
    expect(initial.nodes).toHaveLength(1)
    expect(initial.nodes[0]).toMatchObject({ runId: run.id, nodeId })
    expect(flows.nodeState(canvasId, nodeId)).toEqual(initial.nodes[0])
    expect(events).toEqual([initial])
    await flows.cancel(run.id)
    const cancelled = flows.status(run.id)
    expect(cancelled.status).toBe('cancelled')
    expect(cancelled.settledAt).toBeTypeOf('number')
    expect(cancelled.nodes[0]).toMatchObject({ nodeId, status: 'cancelled' })
    expect(cancelled.nodes[0]?.settledAt).toBeTypeOf('number')
    await flows.cancel(run.id)
    expect(initial.status).toBe('running')
    expect(initial.nodes[0]?.settledAt).toBeUndefined()
    expect(events).toEqual([initial, cancelled])
  })

  it('reports absent invocations consistently for synchronous reads and asynchronous cancellation', async () => {
    const { flows, events } = await setup()
    const id = newFlowRunId()
    expect(() => flows.status(id)).toThrow(FlowError)
    expect(() => flows.status(id)).toThrow(expect.objectContaining({ code: 'HUA_FLOW_RUN_NOT_FOUND' }))
    await expect(flows.cancel(id)).rejects.toMatchObject({ code: 'HUA_FLOW_RUN_NOT_FOUND' })
    expect(events).toEqual([])
  })

  it('rejects a missing group without starting a run', async () => {
    const { flows, canvasId, events } = await setup()
    expect(() => flows.run(canvasId, { groupId: newNodeId() }, origin))
      .toThrow(expect.objectContaining({ code: 'HUA_FLOW_TARGET_INVALID' }))
    expect(events).toEqual([])
  })

  it('returns no media before the first successful output', async () => {
    const { flows, canvasId, nodeId } = await setup({ versions: [] })
    expect(flows.effectiveOutput(canvasId, nodeId)).toBeUndefined()
  })

  it('switches between a pinned item and automatic output without starting a run', async () => {
    const taskId = newGenTaskId()
    const chosen = newMediaObjectId()
    const latest = [newMediaObjectId(), newMediaObjectId()]
    const { flows, canvasId, nodeId, events } = await setup({ versions: [
      { taskId, mediaIds: [newMediaObjectId(), chosen] }, { taskId: newGenTaskId(), mediaIds: latest },
    ] })
    flows.selectOutput(canvasId, nodeId, { taskId, index: 1 }, origin)
    expect(flows.effectiveOutput(canvasId, nodeId)).toEqual([chosen])
    for (const stale of [{ taskId, index: 2 }, { taskId: newGenTaskId(), index: 0 }]) {
      expect(() => {
        flows.selectOutput(canvasId, nodeId, stale, origin)
      }).toThrow(expect.objectContaining({ code: 'HUA_FLOW_NO_OUTPUT' }))
      expect(flows.effectiveOutput(canvasId, nodeId)).toEqual([chosen])
    }
    flows.selectOutput(canvasId, nodeId, null, origin)
    expect(flows.effectiveOutput(canvasId, nodeId)).toEqual(latest)
    expect(() => {
      flows.selectOutput(canvasId, newNodeId(), null, origin)
    }).toThrow(expect.objectContaining({ code: 'HUA_FLOW_TARGET_INVALID' }))
    expect(events).toEqual([])
  })

  it('returns only the selected item even when a newer successful version exists', async () => {
    const taskId = newGenTaskId()
    const chosen = newMediaObjectId()
    const { flows, canvasId, nodeId } = await setup({
      versions: [
        { taskId, mediaIds: [newMediaObjectId(), chosen] },
        { taskId: newGenTaskId(), mediaIds: [newMediaObjectId()] },
      ],
      selected: { taskId, index: 1 },
    })
    expect(flows.effectiveOutput(canvasId, nodeId)).toEqual([chosen])
  })

  it('returns a copy of the latest success and retains it after a cancelled retry', async () => {
    const latest = [newMediaObjectId(), newMediaObjectId()]
    const { flows, canvasId, nodeId } = await setup({
      versions: [
        { taskId: newGenTaskId(), mediaIds: [newMediaObjectId()] },
        { taskId: newGenTaskId(), mediaIds: [...latest] },
      ],
    })
    const result = flows.effectiveOutput(canvasId, nodeId)
    expect(result).toEqual(latest)
    result?.pop()
    await flows.cancel(flows.run(canvasId, { nodeId }, origin).id)
    expect(flows.effectiveOutput(canvasId, nodeId)).toEqual(latest)
  })
}
