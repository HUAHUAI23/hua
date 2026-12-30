/** Shared per-node runtime store bridging optimistic run acceptance and Host status updates. */

import { isSettledGenTaskStatus } from '@hua/contracts'
import type { NodeId } from '@hua/ids'
import type { CanvasFlowActions, CanvasFlowRunHandle, CanvasNodeRunStateUpdate, CanvasNodeRunStatus } from '../types.ts'
import type { CanvasNodeRuntimeState } from './node-registry.ts'

/** Whether only local tracking stopped and remote charges are still possible.
 * @param runtime - Latest task state from the Host.
 * @returns True for a BYOK cancellation with a provider warning.
 */
export function stoppedLocally(runtime?: CanvasNodeRuntimeState): boolean {
  return runtime?.status === 'cancelled' && runtime.byok === true && runtime.errorCode === 'HUA_TASK_CANCELLED' && Boolean(runtime.error)
}

/** Delivery metadata used to merge parallel snapshots and live run-state events without regressing. */
export interface SetRemoteRuntimeOptions {
  readonly source?: 'snapshot' | 'live'
  readonly syncEpoch?: number
}

/** Optional group-membership and external-runtime hooks for wrapFlows submission guards. */
export interface WrapFlowsOptions {
  readonly getGroupRunnableMemberIds?: (groupId: NodeId) => readonly NodeId[]
  /** True for a visual group, whose unknown results are confirmed on its members rather than on the container. */
  readonly confirmsThroughMembers?: (groupId: NodeId) => boolean
  readonly getExternalRuntime?: (nodeId: NodeId) => CanvasNodeRuntimeState | undefined
}

/** Per-node runtime store shared by canvas cards and the selected node inspector. */
export interface NodeRuntimeStore {
  setMediaUploading(nodeId: NodeId, uploading: boolean): void
  get(nodeId: NodeId): CanvasNodeRuntimeState | undefined
  getRemote(nodeId: NodeId): CanvasNodeRuntimeState | undefined
  subscribe(nodeId: NodeId, listener: () => void): () => void
  setRemote(
    nodeId: NodeId,
    state: CanvasNodeRuntimeState | undefined,
    options?: SetRemoteRuntimeOptions,
  ): void
  getMerged(
    nodeId: NodeId,
    external: CanvasNodeRuntimeState | undefined,
  ): CanvasNodeRuntimeState | undefined
  wrapFlows(flows: CanvasFlowActions, options?: WrapFlowsOptions): CanvasFlowActions
}

/**
 * Check whether a canvas node run status is terminal or settled (not actively executing).
 * @param status - Canvas node run status to inspect.
 * @returns True for succeeded, failed, cancelled, unknown, or skipped.
 */
export function isSettledNodeRunStatus(status: CanvasNodeRunStatus): boolean {
  return status === 'skipped' || isSettledGenTaskStatus(status)
}

function isSettledState(state: CanvasNodeRuntimeState | undefined): boolean {
  return state?.status !== undefined && isSettledNodeRunStatus(state.status)
}

/**
 * Check whether a node runtime state represents an active or in-flight execution.
 * @param state - Node runtime state to inspect.
 * @returns True when submitting, cancelling an unsettled run, or running/queued/downloading.
 */
export function isBusyRuntimeState(state: CanvasNodeRuntimeState | undefined): boolean {
  if (!state) return false
  if (state.submitting) return true
  if (state.cancelling && !isSettledState(state)) return true
  return state.status !== undefined && !isSettledNodeRunStatus(state.status)
}

function unknownConfirmationKey(nodeId: NodeId, runId: string | undefined): string {
  return `${nodeId}:${runId ?? 'unknown'}`
}

function stripCancelling(state: CanvasNodeRuntimeState): CanvasNodeRuntimeState {
  if (!state.cancelling) return state
  const { cancelling: _ignored, ...rest } = state
  return rest
}

/**
 * Create a reactive per-node runtime store that keeps a node busy from run submission
 * through acceptance and cancellation requests until an authoritative settled status arrives.
 * @returns Shared NodeRuntimeStore instance.
 */
export function createNodeRuntimeStore(): NodeRuntimeStore {
  const uploads = new Set<NodeId>()
  const optimistic = new Map<NodeId, CanvasNodeRuntimeState>()
  const remote = new Map<NodeId, CanvasNodeRuntimeState>()
  const liveEpochByNode = new Map<NodeId, number>()
  const runToNode = new Map<string, NodeId>()
  const supersededRuns = new Map<NodeId, Set<string>>()
  const cancellingRuns = new Set<string>()
  const confirmedUnknownRuns = new Set<string>()
  const inFlightRuns = new Map<NodeId, Promise<CanvasFlowRunHandle>>()
  const inFlightSaveRetries = new Map<NodeId, Promise<CanvasNodeRunStateUpdate>>()
  const listeners = new Map<NodeId, Set<() => void>>()
  const mergedCache = new Map<NodeId, {
    opt: CanvasNodeRuntimeState | undefined
    ext: CanvasNodeRuntimeState | undefined
    cancelling: boolean
    unknownConfirmed: boolean
    value: CanvasNodeRuntimeState | undefined
  }>()

  const markSuperseded = (nodeId: NodeId, runId: string | undefined): void => {
    if (!runId) return
    let set = supersededRuns.get(nodeId)
    if (!set) {
      set = new Set()
      supersededRuns.set(nodeId, set)
    }
    set.add(runId)
  }

  const isSuperseded = (nodeId: NodeId, runId: string | undefined): boolean => (
    Boolean(runId && supersededRuns.get(nodeId)?.has(runId))
  )

  const notify = (nodeId: NodeId): void => {
    mergedCache.delete(nodeId)
    const set = listeners.get(nodeId)
    if (!set) return
    for (const listener of set) listener()
  }

  const merge = (
    nodeId: NodeId,
    opt: CanvasNodeRuntimeState | undefined,
    ext: CanvasNodeRuntimeState | undefined,
  ): CanvasNodeRuntimeState | undefined => {
    let base: CanvasNodeRuntimeState | undefined
    if (!opt) {
      base = ext
    } else if (opt.submitting) {
      base = opt
    } else if (opt.runId) {
      base = ext?.runId === opt.runId && !(opt.status === 'downloading' && ext.status === 'failed') ? ext : opt
    } else {
      base = ext ?? opt
    }
    const needsCancelling = Boolean(base?.runId && cancellingRuns.has(base.runId) && !isSettledState(base))
    const unknownConfirmed = base?.status === 'unknown'
      && (base.unknownConfirmed === true || confirmedUnknownRuns.has(unknownConfirmationKey(nodeId, base.runId)))
    const cached = mergedCache.get(nodeId)
    if (
      cached
      && cached.opt === opt
      && cached.ext === ext
      && cached.cancelling === needsCancelling
      && cached.unknownConfirmed === unknownConfirmed
    ) {
      return cached.value
    }
    const uploadingMedia = uploads.has(nodeId)
    const value = uploadingMedia || (base && ((needsCancelling && !base.cancelling) || (unknownConfirmed && !base.unknownConfirmed)))
      ? {
        ...base,
        ...(uploadingMedia ? { uploadingMedia } : {}),
        ...(needsCancelling ? { cancelling: true } : {}),
        ...(unknownConfirmed ? { unknownConfirmed: true } : {}),
      }
      : base
    mergedCache.set(nodeId, { opt, ext, cancelling: needsCancelling, unknownConfirmed, value })
    return value
  }

  const decorateState = (
    nodeId: NodeId,
    base: CanvasNodeRuntimeState | undefined,
  ): CanvasNodeRuntimeState | undefined => {
    if (!base) return undefined
    const needsCancelling = Boolean(base.runId && cancellingRuns.has(base.runId) && !isSettledState(base))
    const unknownConfirmed = base.status === 'unknown'
      && (base.unknownConfirmed === true || confirmedUnknownRuns.has(unknownConfirmationKey(nodeId, base.runId)))
    if ((needsCancelling && !base.cancelling) || (unknownConfirmed && !base.unknownConfirmed)) {
      return {
        ...base,
        ...(needsCancelling ? { cancelling: true } : {}),
        ...(unknownConfirmed ? { unknownConfirmed: true } : {}),
      }
    }
    return base
  }

  const isStaleRemoteUpdate = (
    nodeId: NodeId,
    prev: CanvasNodeRuntimeState,
    incoming: CanvasNodeRuntimeState,
    options: SetRemoteRuntimeOptions | undefined,
  ): boolean => {
    const sameEpochLiveSeen = options?.source === 'snapshot'
      && options.syncEpoch !== undefined
      && liveEpochByNode.get(nodeId) === options.syncEpoch

    if (prev.runId && incoming.runId && prev.runId === incoming.runId) {
      if (prev.submission && !prev.submission.planned && incoming.submission?.planned) return true
      if (prev.status === 'succeeded' && incoming.status !== 'succeeded') {
        return true
      }
      if (incoming.status === 'succeeded' && prev.status !== 'succeeded') {
        return false
      }
      if (prev.updatedAt !== undefined && incoming.updatedAt !== undefined) {
        if (incoming.updatedAt < prev.updatedAt) return true
        if (sameEpochLiveSeen && incoming.updatedAt <= prev.updatedAt) return true
        if (incoming.updatedAt > prev.updatedAt) return false
      } else if (sameEpochLiveSeen && (!isSettledState(incoming) || isSettledState(prev))) {
        return true
      }
      if (isSettledState(prev) && !isSettledState(incoming)) return true
      return false
    }

    if (prev.runId && incoming.runId && prev.runId !== incoming.runId) {
      if (prev.createdAt !== undefined && incoming.createdAt !== undefined) {
        if (incoming.createdAt < prev.createdAt) return true
        if (incoming.createdAt > prev.createdAt) return false
        if (prev.updatedAt !== undefined && incoming.updatedAt !== undefined) {
          if (incoming.updatedAt < prev.updatedAt) return true
          if (incoming.updatedAt > prev.updatedAt) return false
        }
        return sameEpochLiveSeen
      }
      if (sameEpochLiveSeen) return true
    }

    return false
  }

  const isReceiptSuperseded = (
    nodeId: NodeId,
    handle: CanvasFlowRunHandle,
    prevRemote: CanvasNodeRuntimeState | undefined,
    remoteBeforeSubmit: CanvasNodeRuntimeState | undefined,
  ): boolean => {
    if (isSuperseded(nodeId, handle.id)) return true
    if (!prevRemote?.runId || prevRemote.runId === handle.id) return false
    const arrivedDuringSubmit = prevRemote.runId !== remoteBeforeSubmit?.runId
    if (handle.createdAt !== undefined && prevRemote.createdAt !== undefined) {
      if (handle.createdAt < prevRemote.createdAt) return true
      if (handle.createdAt > prevRemote.createdAt) return false
      if (arrivedDuringSubmit && (!isSettledState(prevRemote) || handle.id < prevRemote.runId)) {
        return true
      }
      return false
    }
    return arrivedDuringSubmit
  }

  const setRemote: NodeRuntimeStore['setRemote'] = (nodeId, state, options) => {
    if (state) {
      if (isSuperseded(nodeId, state.runId)) {
        if (state.runId && isSettledState(state)) {
          cancellingRuns.delete(state.runId)
        }
        return
      }
      const prevRemote = remote.get(nodeId)
      const prevOpt = optimistic.get(nodeId)
      if (state.runId) {
        if (prevOpt?.runId && prevOpt.runId !== state.runId) {
          if (prevOpt.createdAt !== undefined && state.createdAt !== undefined) {
            if (state.createdAt < prevOpt.createdAt) {
              markSuperseded(nodeId, state.runId)
              if (isSettledState(state)) cancellingRuns.delete(state.runId)
              return
            }
          } else if (isSettledState(state)) {
            markSuperseded(nodeId, state.runId)
            cancellingRuns.delete(state.runId)
            return
          }
        }
        if (prevRemote && isStaleRemoteUpdate(nodeId, prevRemote, state, options)) {
          if (prevRemote.runId && prevRemote.runId !== state.runId) {
            markSuperseded(nodeId, state.runId)
          }
          if (isSettledState(state)) {
            cancellingRuns.delete(state.runId)
          }
          return
        }
        if (prevRemote?.runId && prevRemote.runId !== state.runId) {
          markSuperseded(nodeId, prevRemote.runId)
        }
        if (prevOpt?.runId && prevOpt.runId !== state.runId) {
          markSuperseded(nodeId, prevOpt.runId)
          optimistic.delete(nodeId)
        }
        runToNode.set(state.runId, nodeId)
        if (isSettledState(state)) {
          cancellingRuns.delete(state.runId)
        }
      }
      if (options?.source === 'live' && options.syncEpoch !== undefined) {
        liveEpochByNode.set(nodeId, options.syncEpoch)
      }
      const nextRemote = state.runId && cancellingRuns.has(state.runId) && !isSettledState(state)
        ? { ...state, cancelling: true }
        : state
      remote.set(nodeId, nextRemote)
      const opt = optimistic.get(nodeId)
      if (opt?.runId && state.runId === opt.runId) {
        optimistic.delete(nodeId)
      }
    } else {
      remote.delete(nodeId)
    }
    notify(nodeId)
  }

  return {
    setMediaUploading(nodeId, uploading) {
      if (uploading) uploads.add(nodeId)
      else uploads.delete(nodeId)
      notify(nodeId)
    },

    get(nodeId) {
      return merge(nodeId, optimistic.get(nodeId), remote.get(nodeId))
    },

    getRemote(nodeId) {
      return decorateState(nodeId, remote.get(nodeId))
    },

    subscribe(nodeId, listener) {
      let set = listeners.get(nodeId)
      if (!set) {
        set = new Set()
        listeners.set(nodeId, set)
      }
      set.add(listener)
      return () => {
        set.delete(listener)
        if (!set.size) listeners.delete(nodeId)
      }
    },

    setRemote,

    getMerged(nodeId, external) {
      const authoritative = external ?? remote.get(nodeId)
      return merge(nodeId, optimistic.get(nodeId), authoritative)
    },

    wrapFlows(flows, options) {
      const resolveCurrent = (nodeId: NodeId): CanvasNodeRuntimeState | undefined => (
        merge(nodeId, optimistic.get(nodeId), options?.getExternalRuntime?.(nodeId) ?? remote.get(nodeId))
      )
      const runTarget = async (
        targetId: NodeId,
        invoke: () => Promise<CanvasFlowRunHandle> | CanvasFlowRunHandle,
        memberIds?: readonly NodeId[],
      ): Promise<CanvasFlowRunHandle> => {
        const existing = inFlightRuns.get(targetId)
        if (existing) return existing
        if (uploads.has(targetId) || memberIds?.some(id => uploads.has(id))) {
          throw new Error('HUA_CANVAS_MEDIA_UPLOADING')
        }
        const current = resolveCurrent(targetId)
        if (isBusyRuntimeState(current) && current?.runId) {
          return { id: current.runId }
        }
        if (current?.status === 'unknown' && !current.unknownConfirmed && !options?.confirmsThroughMembers?.(targetId)) {
          throw new Error('HUA_FLOW_UNKNOWN_CONFIRMATION_REQUIRED')
        }
        if (memberIds) {
          for (const memberId of memberIds) {
            const memberState = resolveCurrent(memberId)
            if (memberState?.status === 'unknown' && !memberState.unknownConfirmed) {
              throw new Error('HUA_FLOW_UNKNOWN_CONFIRMATION_REQUIRED')
            }
          }
        }
        const remoteBeforeSubmit = remote.get(targetId)
        optimistic.set(targetId, { submitting: true })
        notify(targetId)
        const runPromise = (async () => {
          try {
            const handle = await invoke()
            runToNode.set(handle.id, targetId)
            const prevRemote = remote.get(targetId)
            if (isReceiptSuperseded(targetId, handle, prevRemote, remoteBeforeSubmit)) {
              markSuperseded(targetId, handle.id)
              if (optimistic.get(targetId)?.submitting) {
                optimistic.delete(targetId)
              }
              notify(targetId)
              return handle
            }
            if (prevRemote?.runId && prevRemote.runId !== handle.id) {
              markSuperseded(targetId, prevRemote.runId)
            }
            if (prevRemote?.runId === handle.id) {
              optimistic.delete(targetId)
            } else {
              optimistic.set(targetId, {
                runId: handle.id,
                status: 'running',
                ...(handle.createdAt !== undefined ? { createdAt: handle.createdAt } : {}),
                ...(cancellingRuns.has(handle.id) ? { cancelling: true } : {}),
              })
            }
            notify(targetId)
            return handle
          } catch (error) {
            if (optimistic.get(targetId)?.submitting) {
              optimistic.delete(targetId)
              notify(targetId)
            }
            throw error
          } finally {
            inFlightRuns.delete(targetId)
          }
        })()
        inFlightRuns.set(targetId, runPromise)
        return runPromise
      }

      return {
        ...(flows.estimate && { estimate: flows.estimate }),
        run(target) {
          return runTarget(target.nodeId, () => flows.run(target))
        },

        ...(flows.runDownstream ? {
          runDownstream(target) {
            return runTarget(target.nodeId, () => {
              if (!flows.runDownstream) throw new Error('HUA_FLOW_UNAVAILABLE')
              return flows.runDownstream(target)
            })
          },
        } : {}),

        ...(flows.runGroup ? {
          runGroup(target) {
            const memberIds = target.memberIds ?? options?.getGroupRunnableMemberIds?.(target.groupId)
            return runTarget(target.groupId, () => {
              if (!flows.runGroup) throw new Error('HUA_FLOW_UNAVAILABLE')
              return flows.runGroup(target)
            }, memberIds)
          },
        } : {}),

        ...(flows.retryDownload ? {
          async retryDownload(target) {
            const { nodeId } = target
            const existing = inFlightRuns.get(nodeId)
            if (existing) return existing
            const current = merge(nodeId, optimistic.get(nodeId), remote.get(nodeId))
            if (isBusyRuntimeState(current) && current?.runId) {
              return { id: current.runId }
            }
            const remoteBeforeRetry = remote.get(nodeId)
            const submission = current?.submission
            optimistic.set(nodeId, {
              ...(current?.runId ? { runId: current.runId } : {}),
              ...(current?.createdAt !== undefined ? { createdAt: current.createdAt } : {}),
              status: 'downloading',
              ...(submission && { submission }),
              submitting: true,
            })
            notify(nodeId)
            const retryPromise = (async () => {
              try {
                if (!flows.retryDownload) {
                  throw Object.assign(
                    new Error('HUA_TASK_DOWNLOAD_RECOVERY_UNAVAILABLE'),
                    { code: 'HUA_TASK_DOWNLOAD_RECOVERY_UNAVAILABLE' },
                  )
                }
                const handle = await flows.retryDownload(target)
                runToNode.set(handle.id, nodeId)
                const latestRemote = remote.get(nodeId)
                if (latestRemote && latestRemote !== remoteBeforeRetry && latestRemote.runId === handle.id) {
                  optimistic.delete(nodeId)
                } else {
                  optimistic.set(nodeId, {
                    runId: handle.id,
                    status: 'downloading',
                    ...(submission && { submission }),
                    ...(handle.createdAt !== undefined ? { createdAt: handle.createdAt } : {}),
                    ...(cancellingRuns.has(handle.id) ? { cancelling: true } : {}),
                  })
                }
                notify(nodeId)
                return handle
              } catch (error) {
                if (optimistic.get(nodeId)?.submitting) {
                  optimistic.delete(nodeId)
                  notify(nodeId)
                }
                throw error
              } finally {
                inFlightRuns.delete(nodeId)
              }
            })()
            inFlightRuns.set(nodeId, retryPromise)
            return retryPromise
          },
        } : {}),

        ...(flows.retrySave ? {
          async retrySave(target) {
            const { nodeId } = target
            const existing = inFlightSaveRetries.get(nodeId)
            if (existing) return existing
            const savePromise = (async () => {
              try {
                if (!flows.retrySave) {
                  throw Object.assign(
                    new Error('HUA_FLOW_STORAGE_FAILED'),
                    { code: 'HUA_FLOW_STORAGE_FAILED' },
                  )
                }
                const update = await flows.retrySave(target)
                setRemote(
                  nodeId,
                  {
                    runId: update.runId,
                    status: update.status,
                    ...(update.createdAt !== undefined ? { createdAt: update.createdAt } : {}),
                    ...(update.updatedAt !== undefined ? { updatedAt: update.updatedAt } : {}),
                    ...(update.error !== undefined ? { error: update.error } : {}),
                    ...(update.submission && { submission: update.submission }),
                    ...(update.cloudDisplay && { cloudDisplay: update.cloudDisplay }),
                    ...(update.byok && { byok: true }),
                    ...(update.errorCode !== undefined ? { errorCode: update.errorCode } : {}),
                  },
                  { source: 'live' },
                )
                return update
              } finally {
                inFlightSaveRetries.delete(nodeId)
              }
            })()
            inFlightSaveRetries.set(nodeId, savePromise)
            return savePromise
          },
        } : {}),

        async cancel(runId) {
          const nodeId = runToNode.get(runId)
          cancellingRuns.add(runId)
          if (nodeId) {
            const opt = optimistic.get(nodeId)
            if (opt?.runId === runId && !isSettledState(opt)) {
              optimistic.set(nodeId, { ...opt, cancelling: true })
            }
            const rem = remote.get(nodeId)
            if (rem?.runId === runId && !isSettledState(rem)) {
              remote.set(nodeId, { ...rem, cancelling: true })
            }
            notify(nodeId)
          }
          try {
            await flows.cancel(runId)
          } catch (error) {
            cancellingRuns.delete(runId)
            if (nodeId) {
              const opt = optimistic.get(nodeId)
              if (opt?.runId === runId) optimistic.set(nodeId, stripCancelling(opt))
              const rem = remote.get(nodeId)
              if (rem?.runId === runId) remote.set(nodeId, stripCancelling(rem))
              notify(nodeId)
            }
            throw error
          }
        },

        confirmUnknown(target) {
          confirmedUnknownRuns.add(unknownConfirmationKey(target.nodeId, target.runId))
          flows.confirmUnknown?.(target)
          notify(target.nodeId)
        },

        ...(flows.selectOutput ? {
          selectOutput(target) {
            if (!flows.selectOutput) throw new Error('HUA_FLOW_UNAVAILABLE')
            return flows.selectOutput(target)
          },
        } : {}),
      }
    },
  }
}
