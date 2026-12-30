import type { FlowRunId, FlowRunStatus, NodeRunStatus } from '@hua/flows'
import type { CanvasId, NodeId } from '@hua/ids'
import type { CardFlowNodeSnapshot, CardFlowRunSnapshot } from '../types.ts'
import type { FlowRunPresentation, GenerateImageEstimate } from './router.ts'

/** Projected state rendered by a flow_run progress card. */
export interface ProjectedFlowRun {
  readonly runId: FlowRunId
  readonly canvasId: CanvasId
  readonly jobId: string
  readonly nodeId?: NodeId
  readonly groupId?: NodeId
  readonly nodeCount: number
  readonly actualAmount?: number
  readonly estimate: GenerateImageEstimate
  readonly status: FlowRunStatus
  readonly updatedAt: number
  readonly settledAt?: number
  readonly fromHost: boolean
  readonly nodes: readonly CardFlowNodeSnapshot[]
}

/** Per-status node counts shown on a flow run card. */
export interface FlowRunCounts {
  readonly total: number
  readonly succeeded: number
  readonly failed: number
  readonly skipped: number
  readonly running: number
  readonly queued: number
  readonly cancelled: number
  readonly unknown: number
}

const RUN_STATUS_RANK: Readonly<Record<FlowRunStatus, number>> = {
  running: 0,
  succeeded: 1,
  failed: 1,
  cancelled: 1,
  unknown: 1,
}

const NODE_STATUS_RANK: Readonly<Record<NodeRunStatus, number>> = {
  queued: 0,
  running: 1,
  succeeded: 2,
  failed: 2,
  cancelled: 2,
  skipped: 2,
  unknown: 2,
}

function maxTimestamp(updatedAt: number, settledAt: number | undefined, nodes: readonly CardFlowNodeSnapshot[]): number {
  let max = Math.max(updatedAt, settledAt ?? 0)
  for (const node of nodes) {
    if (node.updatedAt > max) max = node.updatedAt
  }
  return max
}

function sameNodeSnapshot(left: CardFlowNodeSnapshot, right: CardFlowNodeSnapshot): boolean {
  return left.nodeId === right.nodeId
    && left.title === right.title
    && left.submission?.planned === right.submission?.planned
    && !!left.submission === !!right.submission
    && left.status === right.status
    && left.stale === right.stale
    && left.errorCode === right.errorCode
    && left.updatedAt === right.updatedAt
}

function hasNodeChanges(current: readonly CardFlowNodeSnapshot[], incoming: readonly CardFlowNodeSnapshot[]): {
  regressed: boolean
  advanced: boolean
  changed: boolean
} {
  const currentById = new Map<NodeId, CardFlowNodeSnapshot>()
  for (const node of current) currentById.set(node.nodeId, node)
  let regressed = false
  let advanced = false
  let changed = current.length !== incoming.length
  for (let index = 0; index < incoming.length; index++) {
    const next = incoming[index]
    if (!next) continue
    const prev = currentById.get(next.nodeId)
    if (!prev) {
      changed = true
      advanced = true
      continue
    }
    const prevRank = NODE_STATUS_RANK[prev.status]
    const nextRank = NODE_STATUS_RANK[next.status]
    if (prev.submission && !prev.submission.planned && next.submission?.planned) regressed = true
    if (nextRank < prevRank) regressed = true
    else if (nextRank > prevRank) advanced = true
    const aligned = current[index]
    if (!changed && (!aligned || !sameNodeSnapshot(aligned, next))) {
      changed = true
    }
  }
  return { regressed, advanced, changed }
}

/**
 * Count completed, failed, skipped and active members of a projected flow run.
 * @param run - projected flow run state.
 * @returns Node counts across all member states.
 */
export function countFlowRunNodes(run: ProjectedFlowRun): FlowRunCounts {
  let succeeded = 0
  let failed = 0
  let skipped = 0
  let running = 0
  let queued = 0
  let cancelled = 0
  let unknown = 0
  for (const node of run.nodes) {
    switch (node.status) {
      case 'succeeded': succeeded += 1; break
      case 'failed': failed += 1; break
      case 'skipped': skipped += 1; break
      case 'running': running += 1; break
      case 'queued': queued += 1; break
      case 'cancelled': cancelled += 1; break
      case 'unknown': unknown += 1; break
    }
  }
  return {
    total: Math.max(run.nodeCount, run.nodes.length),
    succeeded,
    failed,
    skipped,
    running,
    queued,
    cancelled,
    unknown,
  }
}

/**
 * Construct initial flow run card state purely from persisted Session metadata.
 * @param meta - validated hua.flow.run.v1 presentation payload.
 * @returns Initial projected flow run state prior to Host reconciliation.
 */
export function initialFlowRunProjection(meta: FlowRunPresentation): ProjectedFlowRun {
  return {
    runId: meta.runId,
    canvasId: meta.canvasId,
    jobId: meta.jobId,
    ...(meta.nodeId === undefined ? {} : { nodeId: meta.nodeId }),
    ...(meta.groupId === undefined ? {} : { groupId: meta.groupId }),
    nodeCount: meta.nodeCount,
    estimate: meta.estimate,
    status: meta.status,
    updatedAt: meta.updatedAt ?? 0,
    fromHost: false,
    nodes: [],
  }
}

/**
 * Merge a Host flow run snapshot using monotonic timestamp and status progression ordering.
 * Out-of-order and duplicate snapshots are ignored and preserve the current object reference.
 * @param current - current projected flow run state.
 * @param incoming - incoming Host snapshot from remote.getFlowRun, cancelFlowRun, or watchFlowRun.
 * @returns Next projected flow run state (same reference when ignored).
 */
export function mergeFlowRunSnapshot(current: ProjectedFlowRun, incoming: CardFlowRunSnapshot): ProjectedFlowRun {
  if (incoming.runId !== current.runId || incoming.canvasId !== current.canvasId) return current
  if (current.fromHost) {
    const currentTs = maxTimestamp(current.updatedAt, current.settledAt, current.nodes)
    const incomingTs = maxTimestamp(incoming.updatedAt, incoming.settledAt, incoming.nodes)
    if (incomingTs < currentTs) return current
    const currentRunRank = RUN_STATUS_RANK[current.status]
    const incomingRunRank = RUN_STATUS_RANK[incoming.status]
    if (incomingTs === currentTs) {
      if (incomingRunRank < currentRunRank) return current
      const diff = hasNodeChanges(current.nodes, incoming.nodes)
      if (incomingRunRank === currentRunRank) {
        if (diff.regressed && !diff.advanced) return current
        const runChanged = incoming.status !== current.status
          || incoming.actualAmount !== current.actualAmount
          || incoming.settledAt !== current.settledAt
          || incoming.updatedAt !== current.updatedAt
        if (!runChanged && !diff.changed) return current
      }
    }
  }
  return {
    runId: current.runId,
    canvasId: current.canvasId,
    jobId: current.jobId,
    ...(current.nodeId === undefined ? {} : { nodeId: current.nodeId }),
    ...(current.groupId === undefined ? {} : { groupId: current.groupId }),
    nodeCount: Math.max(current.nodeCount, incoming.nodes.length),
    estimate: current.estimate,
    ...(incoming.actualAmount !== undefined && { actualAmount: incoming.actualAmount }),
    status: incoming.status,
    updatedAt: incoming.updatedAt,
    ...(incoming.settledAt === undefined ? {} : { settledAt: incoming.settledAt }),
    fromHost: true,
    nodes: incoming.nodes,
  }
}

/**
 * Shared projection store ensuring one rendered card per runId and deduplicated monotonic updates.
 */
export class FlowRunProjectionStore {
  readonly #runs = new Map<FlowRunId, ProjectedFlowRun>()
  readonly #owners = new Map<FlowRunId, Set<string>>()
  readonly #ownerListeners = new Map<FlowRunId, Set<() => void>>()
  readonly #listeners = new Map<FlowRunId, Set<(state: ProjectedFlowRun) => void>>()

  #currentOwner(runId: FlowRunId): string | undefined {
    return this.#owners.get(runId)?.values().next().value
  }

  #notifyOwner(runId: FlowRunId): void {
    const set = this.#ownerListeners.get(runId)
    if (!set) return
    for (const listener of [...set]) listener()
  }

  /**
   * Register a mounted card instance for a runId. Only the first active instance renders the card.
   * @param runId - persistent flow run identifier.
   * @param ownerId - unique mounted card instance identifier.
   * @returns True if this instance is the active owner, false if another mounted card owns it.
   */
  claim(runId: FlowRunId, ownerId: string): boolean {
    const before = this.#currentOwner(runId)
    let set = this.#owners.get(runId)
    if (!set) {
      set = new Set()
      this.#owners.set(runId, set)
    }
    set.add(ownerId)
    const after = this.#currentOwner(runId)
    if (before !== after) this.#notifyOwner(runId)
    return after === ownerId
  }

  /**
   * Release a mounted card instance on unmount and promote the next waiting instance if any.
   * @param runId - persistent flow run identifier.
   * @param ownerId - mounted card instance identifier releasing ownership.
   */
  release(runId: FlowRunId, ownerId: string): void {
    const set = this.#owners.get(runId)
    if (!set || !set.has(ownerId)) return
    const before = this.#currentOwner(runId)
    set.delete(ownerId)
    if (set.size === 0) this.#owners.delete(runId)
    const after = this.#currentOwner(runId)
    if (before !== after) this.#notifyOwner(runId)
  }

  /**
   * Check whether a mounted card instance is the current rendering owner for a runId.
   * @param runId - persistent flow run identifier.
   * @param ownerId - mounted card instance identifier to check.
   * @returns True when ownerId is the active owner for runId.
   */
  isOwner(runId: FlowRunId, ownerId: string): boolean {
    return this.#currentOwner(runId) === ownerId
  }

  /**
   * Subscribe to rendering ownership changes for one runId.
   * @param runId - persistent flow run identifier.
   * @param listener - callback invoked when the active owner changes.
   * @returns Unsubscribe disposer.
   */
  subscribeOwner(runId: FlowRunId, listener: () => void): () => void {
    let set = this.#ownerListeners.get(runId)
    if (!set) {
      set = new Set()
      this.#ownerListeners.set(runId, set)
    }
    set.add(listener)
    return () => {
      set.delete(listener)
      if (set.size === 0) this.#ownerListeners.delete(runId)
    }
  }

  /**
   * Seed state from Session metadata without downgrading an already-newer Host projection.
   * @param meta - validated hua.flow.run.v1 presentation payload.
   * @returns Current projected state for the flow run.
   */
  seed(meta: FlowRunPresentation): ProjectedFlowRun {
    const existing = this.#runs.get(meta.runId)
    const seeded = initialFlowRunProjection(meta)
    if (!existing) {
      this.#runs.set(meta.runId, seeded)
      return seeded
    }
    if (!existing.fromHost && seeded.updatedAt > existing.updatedAt) {
      this.#runs.set(meta.runId, seeded)
      return seeded
    }
    return existing
  }

  /**
   * Merge a Host snapshot into the store and notify subscribers when state advances.
   * @param snapshot - incoming Host flow run snapshot.
   * @returns Updated projected state, or undefined if the run is not tracked.
   */
  apply(snapshot: CardFlowRunSnapshot): ProjectedFlowRun | undefined {
    const current = this.#runs.get(snapshot.runId)
    if (!current) return undefined
    const next = mergeFlowRunSnapshot(current, snapshot)
    if (next === current) return current
    this.#runs.set(snapshot.runId, next)
    const set = this.#listeners.get(snapshot.runId)
    if (set) {
      for (const listener of set) listener(next)
    }
    return next
  }

  /**
   * Read the current projected state for a flow run.
   * @param runId - persistent flow run identifier.
   * @returns Current projected state, or undefined if absent.
   */
  get(runId: FlowRunId): ProjectedFlowRun | undefined {
    return this.#runs.get(runId)
  }

  /**
   * Subscribe to state advances for one runId.
   * @param runId - persistent flow run identifier.
   * @param listener - callback invoked when state advances.
   * @returns Unsubscribe disposer.
   */
  subscribe(runId: FlowRunId, listener: (state: ProjectedFlowRun) => void): () => void {
    let set = this.#listeners.get(runId)
    if (!set) {
      set = new Set()
      this.#listeners.set(runId, set)
    }
    set.add(listener)
    return () => {
      set.delete(listener)
      if (set.size === 0) this.#listeners.delete(runId)
    }
  }
}
