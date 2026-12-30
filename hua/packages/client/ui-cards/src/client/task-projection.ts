import type { GenTaskStatus } from '@hua/contracts'
import type { CanvasId, GenTaskId, MediaObjectId, NodeId } from '@hua/ids'
import type { CardTaskMedia, CardTaskSnapshot, CardTaskSource } from '../types.ts'
import type { GenerateImageEstimate, GenerateImagePresentation, GenerateVideoPresentation } from './router.ts'

/** Supported generation task presentation payloads backed by TaskProjectionStore. */
export type GenerationTaskPresentation = GenerateImagePresentation | GenerateVideoPresentation

/** Projected state rendered by a generate_image task card. */
export interface ProjectedTask {
  readonly taskId: GenTaskId
  readonly canvasId: CanvasId
  readonly nodeId: NodeId
  readonly jobId: string
  readonly modelName: string
  readonly actualAmount?: number
  readonly estimate: GenerateImageEstimate
  readonly status: GenTaskStatus
  readonly statusVersion: number
  readonly fromHost: boolean
  readonly submission?: NonNullable<CardTaskSnapshot['submission']>
  readonly ownerSessionId?: CardTaskSnapshot['ownerSessionId']
  readonly cloudDisplay?: CardTaskSnapshot['cloudDisplay']
  readonly modelDisplay?: NonNullable<CardTaskSnapshot['modelDisplay']>
  readonly localCancellation?: true
  readonly errorCode?: string
  readonly source?: CardTaskSource
  readonly mediaIds: readonly MediaObjectId[]
  readonly media: readonly CardTaskMedia[]
}

/**
 * @param status - Current generation task status.
 * @returns Whether generation is still in progress.
 */
export function isInProgressStatus(status: GenTaskStatus): boolean {
  return status === 'queued'
    || status === 'submitting'
    || status === 'running'
    || status === 'downloading'
}

/**
 * @param task - Latest task state after reconciliation.
 * @returns Whether progress or account changes can still update the card.
 */
export function needsTaskWatch(task: Pick<ProjectedTask, 'status' | 'cloudDisplay'>): boolean {
  const phase = task.cloudDisplay?.phase
  return isInProgressStatus(task.status) || phase === 'download_failed' || phase === 'failed' || phase === 'unknown'
}

/**
 * Construct initial task card state purely from persisted Session metadata.
 * @param meta - validated hua.generate-image.v1 or hua.generate-video.v1 presentation payload.
 * @returns Initial projected task state prior to Host reconciliation.
 */
export function initialTaskProjection(meta: GenerationTaskPresentation): ProjectedTask {
  return {
    taskId: meta.taskId,
    canvasId: meta.canvasId,
    nodeId: meta.nodeId,
    jobId: meta.jobId,
    modelName: meta.modelName,
    estimate: meta.estimate,
    status: meta.status,
    statusVersion: meta.statusVersion ?? 0,
    fromHost: false,
    ...(meta.errorCode === undefined ? {} : { errorCode: meta.errorCode }),
    ...(meta.source === undefined ? {} : { source: meta.source }),
    mediaIds: meta.mediaIds,
    media: [],
  }
}

function displayRevision({ cloudDisplay, modelDisplay }: Pick<ProjectedTask, 'cloudDisplay' | 'modelDisplay'>): number {
  return cloudDisplay?.revision ?? modelDisplay?.revision ?? 0
}

/**
 * Merge a Host task snapshot using monotonic statusVersion ordering.
 * Out-of-order (lower version) and duplicate (same version after Host hydration) snapshots are ignored.
 * @param current - current projected task state.
 * @param incoming - incoming Host snapshot from remote.get, remote.retry, or remote.watch.
 * @returns Next projected task state (same reference when ignored).
 */
export function mergeTaskSnapshot(current: ProjectedTask, incoming: CardTaskSnapshot): ProjectedTask {
  if (incoming.taskId !== current.taskId) return current
  if (incoming.statusVersion < current.statusVersion) return current
  if (incoming.statusVersion === current.statusVersion && current.fromHost
    && displayRevision(incoming) <= displayRevision(current)) return current
  const mediaIds = incoming.media.length > 0
    ? incoming.media.map(item => item.id)
    : incoming.status === 'succeeded'
      ? current.mediaIds
      : []
  const source = incoming.source ?? current.source
  return {
    taskId: current.taskId,
    canvasId: current.canvasId,
    nodeId: current.nodeId,
    jobId: current.jobId,
    modelName: current.modelName,
    estimate: current.estimate,
    ...(incoming.actualAmount !== undefined && { actualAmount: incoming.actualAmount }),
    status: incoming.status,
    statusVersion: incoming.statusVersion,
    fromHost: true,
    ...(incoming.submission && { submission: incoming.submission }),
    ownerSessionId: incoming.ownerSessionId,
    ...(incoming.cloudDisplay && { cloudDisplay: incoming.cloudDisplay }),
    ...(incoming.modelDisplay && { modelDisplay: incoming.modelDisplay }),
    ...(incoming.localCancellation && { localCancellation: true as const }),
    ...(incoming.errorCode === undefined ? {} : { errorCode: incoming.errorCode }),
    ...(source === undefined ? {} : { source }),
    mediaIds,
    media: incoming.media,
  }
}

/**
 * Shared projection store ensuring one rendered card per taskId and deduplicated versioned updates.
 */
export class TaskProjectionStore {
  readonly #tasks = new Map<GenTaskId, ProjectedTask>()
  readonly #owners = new Map<GenTaskId, Set<string>>()
  readonly #ownerListeners = new Map<GenTaskId, Set<() => void>>()
  readonly #listeners = new Map<GenTaskId, Set<(state: ProjectedTask) => void>>()

  #currentOwner(taskId: GenTaskId): string | undefined {
    return this.#owners.get(taskId)?.values().next().value
  }

  #notifyOwner(taskId: GenTaskId): void {
    const set = this.#ownerListeners.get(taskId)
    if (!set) return
    for (const listener of [...set]) listener()
  }

  /**
   * Register a mounted card instance for a taskId. Only the first active instance renders the card.
   * @param taskId - persistent generation task identifier.
   * @param ownerId - unique mounted card instance identifier.
   * @returns True if this instance is the active owner, false if another mounted card owns it.
   */
  claim(taskId: GenTaskId, ownerId: string): boolean {
    const before = this.#currentOwner(taskId)
    let set = this.#owners.get(taskId)
    if (!set) {
      set = new Set()
      this.#owners.set(taskId, set)
    }
    set.add(ownerId)
    const after = this.#currentOwner(taskId)
    if (before !== after) this.#notifyOwner(taskId)
    return after === ownerId
  }

  /**
   * Release a mounted card instance on unmount and promote the next waiting instance if any.
   * @param taskId - persistent generation task identifier.
   * @param ownerId - mounted card instance identifier releasing ownership.
   */
  release(taskId: GenTaskId, ownerId: string): void {
    const set = this.#owners.get(taskId)
    if (!set || !set.has(ownerId)) return
    const before = this.#currentOwner(taskId)
    set.delete(ownerId)
    if (set.size === 0) this.#owners.delete(taskId)
    const after = this.#currentOwner(taskId)
    if (before !== after) this.#notifyOwner(taskId)
  }

  /**
   * Check whether a mounted card instance is the current rendering owner for a taskId.
   * @param taskId - persistent generation task identifier.
   * @param ownerId - mounted card instance identifier to check.
   * @returns True when ownerId is the active owner for taskId.
   */
  isOwner(taskId: GenTaskId, ownerId: string): boolean {
    return this.#currentOwner(taskId) === ownerId
  }

  /**
   * Subscribe to rendering ownership changes for one taskId.
   * @param taskId - persistent generation task identifier.
   * @param listener - callback invoked when the active owner changes.
   * @returns Unsubscribe disposer.
   */
  subscribeOwner(taskId: GenTaskId, listener: () => void): () => void {
    let set = this.#ownerListeners.get(taskId)
    if (!set) {
      set = new Set()
      this.#ownerListeners.set(taskId, set)
    }
    set.add(listener)
    return () => {
      set.delete(listener)
      if (set.size === 0) this.#ownerListeners.delete(taskId)
    }
  }

  /**
   * Seed state from Session metadata without downgrading an already-newer Host projection.
   * @param meta - validated hua.generate-image.v1 or hua.generate-video.v1 presentation payload.
   * @returns Current projected state for the task.
   */
  seed(meta: GenerationTaskPresentation): ProjectedTask {
    const existing = this.#tasks.get(meta.taskId)
    const seeded = initialTaskProjection(meta)
    if (!existing) {
      this.#tasks.set(meta.taskId, seeded)
      return seeded
    }
    if (!existing.fromHost && seeded.statusVersion > existing.statusVersion) {
      this.#tasks.set(meta.taskId, seeded)
      return seeded
    }
    return existing
  }

  /**
   * Merge a Host snapshot into the store and notify subscribers when state advances.
   * @param snapshot - incoming Host task snapshot.
   * @returns Updated projected state, or undefined if the task is not tracked.
   */
  apply(snapshot: CardTaskSnapshot): ProjectedTask | undefined {
    const current = this.#tasks.get(snapshot.taskId)
    if (!current) return undefined
    const next = mergeTaskSnapshot(current, snapshot)
    if (next === current) return current
    this.#tasks.set(snapshot.taskId, next)
    const set = this.#listeners.get(snapshot.taskId)
    if (set) {
      for (const listener of set) listener(next)
    }
    return next
  }

  /**
   * Read the current projected state for a task.
   * @param taskId - persistent generation task identifier.
   * @returns Current projected state, or undefined if absent.
   */
  get(taskId: GenTaskId): ProjectedTask | undefined {
    return this.#tasks.get(taskId)
  }

  /**
   * Subscribe to state advances for one taskId.
   * @param taskId - persistent generation task identifier.
   * @param listener - callback invoked when statusVersion advances.
   * @returns Unsubscribe disposer.
   */
  subscribe(taskId: GenTaskId, listener: (state: ProjectedTask) => void): () => void {
    let set = this.#listeners.get(taskId)
    if (!set) {
      set = new Set()
      this.#listeners.set(taskId, set)
    }
    set.add(listener)
    return () => {
      set.delete(listener)
      if (set.size === 0) this.#listeners.delete(taskId)
    }
  }
}
