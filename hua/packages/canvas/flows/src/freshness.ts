/** Live output freshness shared by Host queries and canvas run subscriptions. */
import type { Context } from '@deepseek-ai/cordis'
import type { CanvasSnapshot } from '@hua/canvas'
import type { CanvasId, NodeId } from '@hua/ids'
import type { FlowRunId, FlowRunView, NodeRunState } from './contract.ts'
import { dependencyLookup, type Dependencies } from './dependencies.ts'
import type { FlowStore } from './store.ts'

interface Tracking {
  seq: number
  baselines: Map<NodeId, Dependencies>
  stale: Set<NodeId>
}

function compare(snapshot: CanvasSnapshot, baselines: Tracking['baselines']): Set<NodeId> {
  const current = dependencyLookup(snapshot)
  const stale = new Set<NodeId>()
  for (const { id } of snapshot.nodes) {
    const saved = baselines.get(id)
    if (saved && JSON.stringify(saved) !== JSON.stringify(current(id))) stale.add(id)
  }
  return stale
}

/**
 * @param ctx - Host canvas and committed event channel.
 * @param store - Durable successful input snapshots and run membership.
 * @returns State readers and commit notifications sharing one observer per accessed canvas.
 */
export function trackFreshness(ctx: Context, store: FlowStore) {
  const tracked = new Map<CanvasId, Tracking>()
  const lifetime = new AbortController()
  ctx.effect(() => () => {
    lifetime.abort()
    tracked.clear()
  }, 'flow input observers')

  function track(snapshot: CanvasSnapshot): Tracking {
    const baselines = store.baselines(snapshot.id)
    const state = { seq: snapshot.seq, baselines, stale: compare(snapshot, baselines) }
    tracked.set(snapshot.id, state)
    void follow(snapshot.id, state).catch((error: unknown) => {
      if (lifetime.signal.aborted) return
      tracked.delete(snapshot.id)
      ctx.logger.error('无法跟踪画布输入变化，请重新读取流程状态', snapshot.id, error)
    })
    return state
  }

  // Canvas operations and undo can also change selections outside flows.selectOutput.
  async function follow(canvasId: CanvasId, state: Tracking): Promise<void> {
    while (!lifetime.signal.aborted) {
      const delta = await ctx.canvasYjs.nextDelta(canvasId, state.seq, lifetime.signal)
      lifetime.signal.throwIfAborted()
      if (delta && delta.seq <= state.seq) continue
      refresh(ctx.canvas.read(canvasId))
    }
  }

  function project(node: NodeRunState, state: Tracking): NodeRunState {
    return { ...node, stale: state.stale.has(node.nodeId) }
  }

  function status(id: FlowRunId): FlowRunView {
    const run = store.status(id)
    const state = tracked.get(run.canvasId) ?? track(ctx.canvas.read(run.canvasId))
    return { ...run, nodes: run.nodes.map(node => project(node, state)) }
  }

  function nodeState(canvasId: CanvasId, nodeId: NodeId): NodeRunState | undefined {
    const node = store.latest(canvasId, nodeId)
    if (!node) return undefined
    return project(node, tracked.get(canvasId) ?? track(ctx.canvas.read(canvasId)))
  }

  function publish(id: FlowRunId): void {
    ctx.emit('hua/canvas/run-state', status(id))
  }

  function refresh(snapshot: CanvasSnapshot, succeeded?: FlowRunId): void {
    const state = tracked.get(snapshot.id) ?? track(snapshot)
    if (succeeded) state.baselines = store.baselines(snapshot.id)
    const previous = state.stale
    state.seq = snapshot.seq
    state.stale = compare(snapshot, state.baselines)
    const changed = new Set<FlowRunId>()
    if (succeeded) changed.add(succeeded)
    for (const nodeId of new Set([...previous, ...state.stale])) {
      if (previous.has(nodeId) === state.stale.has(nodeId)) continue
      const member = store.latest(snapshot.id, nodeId)
      if (member) changed.add(member.runId)
    }
    for (const id of changed) publish(id)
  }

  function observe(snapshot: CanvasSnapshot): void {
    if (!tracked.has(snapshot.id)) track(snapshot)
  }

  return { status, nodeState, publish, refresh, observe }
}
