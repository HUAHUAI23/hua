import { describe, expect, it, vi } from 'vitest'
import { newFlowRunId } from '@hua/flows'
import { newCanvasId, newNodeId } from '@hua/ids'
import type { CardFlowRunSnapshot } from '../src/types.ts'
import {
  countFlowRunNodes,
  FlowRunProjectionStore,
  initialFlowRunProjection,
  mergeFlowRunSnapshot,
} from '../src/client/flow-projection.ts'
import type { FlowRunPresentation } from '../src/client/router.ts'

describe('FlowRunProjectionStore', () => {
  it('merges monotonic snapshots, ignores out-of-order and duplicate events, and counts nodes', () => {
    const canvasId = newCanvasId()
    const groupId = newNodeId()
    const nodeA = newNodeId()
    const nodeB = newNodeId()
    const nodeC = newNodeId()
    const runId = newFlowRunId()
    const meta: FlowRunPresentation = {
      schema: 'hua.flow.run.v1',
      version: 1,
      runId,
      jobId: 'job-1',
      canvasId,
      groupId,
      status: 'running',
      nodeCount: 3,
      estimate: { amount: 1.5, currency: 'CNY' },
      updatedAt: 100,
    }

    const seeded = initialFlowRunProjection(meta)
    expect(seeded.fromHost).toBe(false)
    expect(countFlowRunNodes(seeded)).toEqual({
      total: 3, succeeded: 0, failed: 0, skipped: 0, running: 0, queued: 0, cancelled: 0, unknown: 0,
    })

    const snap1: CardFlowRunSnapshot = {
      runId,
      canvasId,
      status: 'running',
      updatedAt: 200,
      nodes: [
        { nodeId: nodeA, title: 'Shot 1', status: 'succeeded', updatedAt: 150 },
        { nodeId: nodeB, title: 'Shot 2', status: 'running', updatedAt: 200 },
        { nodeId: nodeC, title: 'Shot 3', status: 'queued', updatedAt: 100 },
      ],
    }
    const hydrated = mergeFlowRunSnapshot(seeded, snap1)
    expect(hydrated.fromHost).toBe(true)
    expect(countFlowRunNodes(hydrated)).toEqual({
      total: 3, succeeded: 1, failed: 0, skipped: 0, running: 1, queued: 1, cancelled: 0, unknown: 0,
    })

    // Exact duplicate returns same reference
    expect(mergeFlowRunSnapshot(hydrated, snap1)).toBe(hydrated)

    // Older timestamp is ignored
    const older: CardFlowRunSnapshot = {
      ...snap1,
      updatedAt: 150,
      nodes: [
        { nodeId: nodeA, title: 'Shot 1', status: 'running', updatedAt: 120 },
        { nodeId: nodeB, title: 'Shot 2', status: 'queued', updatedAt: 100 },
        { nodeId: nodeC, title: 'Shot 3', status: 'queued', updatedAt: 100 },
      ],
    }
    expect(mergeFlowRunSnapshot(hydrated, older)).toBe(hydrated)

    // Same-millisecond forward transition (nodeB fails, nodeC skipped, run fails) is accepted
    const failedSameMs: CardFlowRunSnapshot = {
      runId,
      canvasId,
      status: 'failed',
      updatedAt: 200,
      settledAt: 200,
      nodes: [
        { nodeId: nodeA, title: 'Shot 1', status: 'succeeded', updatedAt: 150 },
        { nodeId: nodeB, title: 'Shot 2', status: 'failed', errorCode: 'HUA_FLOW_TASK_FAILED', updatedAt: 200 },
        { nodeId: nodeC, title: 'Shot 3', status: 'skipped', errorCode: 'HUA_FLOW_UPSTREAM_FAILED', updatedAt: 200 },
      ],
    }
    const settled = mergeFlowRunSnapshot(hydrated, failedSameMs)
    expect(settled).not.toBe(hydrated)
    expect(settled.status).toBe('failed')
    expect(countFlowRunNodes(settled)).toEqual({
      total: 3, succeeded: 1, failed: 1, skipped: 1, running: 0, queued: 0, cancelled: 0, unknown: 0,
    })

    // Same-millisecond regression back to running is ignored
    expect(mergeFlowRunSnapshot(settled, snap1)).toBe(settled)

    // Wrong runId or canvasId is ignored
    expect(mergeFlowRunSnapshot(settled, { ...failedSameMs, runId: newFlowRunId() })).toBe(settled)
    expect(mergeFlowRunSnapshot(settled, { ...failedSameMs, canvasId: newCanvasId() })).toBe(settled)
  })

  it('deduplicates rendering ownership by runId and promotes waiting owner on release', () => {
    const store = new FlowRunProjectionStore()
    const runId = newFlowRunId()
    const onOwner = vi.fn()
    const unsubscribe = store.subscribeOwner(runId, onOwner)

    expect(store.claim(runId, 'card-1')).toBe(true)
    expect(store.claim(runId, 'card-2')).toBe(false)
    expect(store.isOwner(runId, 'card-1')).toBe(true)
    expect(store.isOwner(runId, 'card-2')).toBe(false)

    store.release(runId, 'card-1')
    expect(store.isOwner(runId, 'card-2')).toBe(true)
    expect(onOwner).toHaveBeenCalledTimes(2)

    store.release(runId, 'card-2')
    expect(store.isOwner(runId, 'card-2')).toBe(false)
    unsubscribe()
  })
})
