/** In-memory flow fixtures for Host consumers without a generation provider. */
import { selectGroupMembers } from './graph.ts'
import { checkSelection, effectiveOutput } from './media.ts'
import type { NodeMediaView } from '@hua/contracts'
import type { CanvasId, GenTaskId, NodeId } from '@hua/ids'
import {
  FlowError, newFlowRunId, type FlowErrorCode, type FlowRun, type FlowRunId,
  type FlowRunStatus, type FlowRunView, type Flows, type NodeRunState,
} from './contract.ts'

/** Host data and event hooks for an isolated fake. */
export interface FakeFlowsOptions {
  /** Resolve group membership at the start of each invocation. */
  readonly groupNodes?: (canvasId: CanvasId, groupId: NodeId) => readonly NodeId[] | undefined
  /** Live fixture for one node. Selection edits update its selected item in place. */
  readonly mediaView?: (canvasId: CanvasId, nodeId: NodeId) => NodeMediaView | undefined
  /** Receive a snapshot after each state change. */
  readonly emit?: (view: FlowRunView) => void
}

/** A test-controlled result for one member, independent of the canvas media fixture. */
export type FakeNodeOutcome =
  | { readonly status: 'succeeded' | 'unknown'; readonly genTaskId: GenTaskId }
  | { readonly status: 'failed' | 'skipped'; readonly errorCode: FlowErrorCode; readonly errorDetail?: string; readonly genTaskId?: GenTaskId }

/** Test controls are deliberately separate from the Host service methods. */
export interface FakeFlows extends Flows {
  /**
   * Settles an active member. Late results cannot overwrite terminal states.
   * @param runId - invocation containing the member.
   * @param nodeId - member to settle.
   * @param outcome - simulated task result or dependency failure.
   */
  settleNode(runId: FlowRunId, nodeId: NodeId, outcome: FakeNodeOutcome): void
}

function aggregate(nodes: readonly NodeRunState[]): FlowRunStatus {
  if (nodes.some(node => node.settledAt === undefined)) return 'running'
  if (nodes.some(node => node.status === 'unknown')) return 'unknown'
  if (nodes.some(node => node.status === 'cancelled')) return 'cancelled'
  return nodes.every(node => node.status === 'succeeded') ? 'succeeded' : 'failed'
}

/**
 * Creates isolated runs with manually controlled outcomes and no billable calls.
 * @param options - group and media fixtures plus an optional run-state event sink.
 * @returns A service suitable for `ctx.provide('flows', ...)` and a test control.
 */
export function createFakeFlows(options: FakeFlowsOptions = {}): FakeFlows {
  const runs = new Map<FlowRunId, FlowRunView>()
  const latest = new Map<string, FlowRunId>()

  function lookup(id: FlowRunId): FlowRunView {
    const view = runs.get(id)
    if (!view) throw new FlowError('HUA_FLOW_RUN_NOT_FOUND')
    return view
  }

  function publish(view: FlowRunView): void {
    runs.set(view.id, view)
    options.emit?.(structuredClone(view))
  }

  function settle(view: FlowRunView, result: FakeNodeOutcome | { status: 'cancelled' }, member?: NodeId): void {
    const now = Date.now()
    const nodes = view.nodes.map(node => {
      if (node.settledAt !== undefined || (member !== undefined && node.nodeId !== member)) return node
      return { ...node, ...result, updatedAt: now, settledAt: now }
    })
    const status = aggregate(nodes)
    publish({ ...view, nodes, status, updatedAt: now, ...(status === 'running' ? {} : { settledAt: now }) })
  }

  return {
    observe() {},
    run(canvasId, target, origin, confirm) {
      // The fake has no draft or billing source to confirm.
      if (confirm) throw new FlowError('HUA_FLOW_TARGET_INVALID')
      const members = 'nodeId' in target
        ? [target.nodeId]
        : selectGroupMembers(options.groupNodes?.(canvasId, target.groupId) ?? [], target.memberIds)
      const id = newFlowRunId()
      const now = Date.now()
      const run: FlowRun = {
        id, canvasId, target: 'nodeId' in target ? { nodeId: target.nodeId } : { groupId: target.groupId }, origin: { ...origin },
        status: 'running', createdAt: now, updatedAt: now,
      }
      const nodes = members.map((nodeId): NodeRunState => ({
        runId: id, nodeId, status: 'running', stale: false, createdAt: now, updatedAt: now, startedAt: now,
      }))
      for (const nodeId of members) latest.set(`${canvasId}:${nodeId}`, id)
      publish({ ...run, nodes })
      return structuredClone(run)
    },

    cancel(runId) {
      return Promise.resolve().then(() => {
        const view = lookup(runId)
        if (view.status === 'running') settle(view, { status: 'cancelled' })
      })
    },

    status(runId) {
      return structuredClone(lookup(runId))
    },

    activeRuns(canvasId) {
      return structuredClone([...runs.values()].filter(run => run.canvasId === canvasId && run.status === 'running'))
    },

    nodeState(canvasId, nodeId) {
      const id = latest.get(`${canvasId}:${nodeId}`)
      return id === undefined ? undefined : structuredClone(lookup(id).nodes.find(node => node.nodeId === nodeId))
    },

    effectiveOutput(canvasId, nodeId) {
      return effectiveOutput(options.mediaView?.(canvasId, nodeId))
    },

    selectOutput(canvasId, nodeId, selected) {
      const view = options.mediaView?.(canvasId, nodeId)
      if (!view) throw new FlowError('HUA_FLOW_TARGET_INVALID')
      checkSelection(view, selected)
      if (selected === null) delete view.selected
      else view.selected = { ...selected }
    },

    settleNode(runId, nodeId, outcome) {
      const view = lookup(runId)
      const member = view.nodes.find(node => node.nodeId === nodeId)
      if (!member) throw new FlowError('HUA_FLOW_TARGET_INVALID')
      if (member.settledAt === undefined) settle(view, outcome, nodeId)
    },
  }
}
