/** Live output freshness shared by Host queries and canvas run subscriptions. */
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type { CanvasSnapshot } from '@hua/canvas'
import type { CanvasId, NodeId } from '@hua/ids'
import type { FlowRunId, FlowRunView, NodeRunState, NodeStaleReason } from './contract.ts'
import { dependencyLookup, type Dependencies } from './dependencies.ts'
import type { FlowStore } from './store.ts'

interface Tracking {
  seq: number
  baselines: Map<NodeId, Dependencies>
  stale: Map<NodeId, NodeStaleReason>
}

function compare(snapshot: CanvasSnapshot, baselines: Tracking['baselines']): Tracking['stale'] {
  const current = dependencyLookup(snapshot)
  const uploads = new Set(snapshot.nodes.filter(node => node.data.nodeType === 'local_upload').map(node => node.id))
  const continuations = new Map(snapshot.edges.filter(edge => edge.kind === 'continuation').map(edge => [edge.target, edge.source]))
  const stale: Tracking['stale'] = new Map()
  for (const { id } of snapshot.nodes) {
    const saved = baselines.get(id)
    if (!saved) continue
    const inputs = current(id)
    if (isDeepStrictEqual(saved, inputs)) continue
    const previous = new Map(saved.map(input => [`${input.source}:${input.kind}`, input.mediaIds]))
    stale.set(id, 'upstream')
    for (const { source, kind, mediaIds } of inputs) {
      const before = previous.get(`${source}:${kind}`)
      if (!before || isDeepStrictEqual(before, mediaIds)) continue
      if (uploads.has(source)) {
        stale.set(id, 'upload')
        break
      }
      if (kind === 'continuation' && continuations.get(id) === source && before.length && mediaIds.length) {
        stale.set(id, 'continuation')
      }
    }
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
    const staleReason = state.stale.get(node.nodeId)
    return staleReason ? { ...node, stale: true, staleReason } : { ...node, stale: false }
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
    for (const nodeId of new Set([...previous.keys(), ...state.stale.keys()])) {
      if (previous.get(nodeId) === state.stale.get(nodeId)) continue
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
