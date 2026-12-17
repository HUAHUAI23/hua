/** Per-node pending edit store that preserves local edits across delayed Yjs deltas and serializes writes. */

import type { CanvasNode } from '@hua/contracts'
import type { NodeId } from '@hua/ids'

interface PendingEntry {
  data: CanvasNode['data']
  lastConfirmedData: CanvasNode['data'] | undefined
  lastConfirmedSeq: number | undefined
  revision: number
  inFlight: number
  confirmedSeq: number | undefined
  queue: Promise<void>
  lastWriteOutcome: { revision: number; ok: boolean; error?: unknown } | undefined
}

/** Error thrown by flush() when the latest persisted edit for a node failed to save. */
export class PendingEditSaveError extends Error {
  readonly code = 'HUA_CANVAS_SAVE_FAILED'

  constructor(cause?: unknown) {
    super('Could not save pending node edits before running.', { cause })
    this.name = 'PendingEditSaveError'
  }
}

interface MergedNodeCache {
  base: CanvasNode
  pendingData: CanvasNode['data']
  merged: CanvasNode
}

/** Per-node pending edit store shared by Surface's selected inspector and canvas cards. */
export interface PendingNodeEditStore {
  get(nodeId: NodeId): CanvasNode['data'] | undefined
  mergeNode(node: CanvasNode | undefined): CanvasNode | undefined
  subscribe(nodeId: string, listener: () => void): () => void
  submit(
    nodeId: NodeId,
    nextData: CanvasNode['data'],
    persist: (data: CanvasNode['data'], confirmedData: CanvasNode['data'] | undefined) => Promise<number>,
    getConfirmedData: () => CanvasNode['data'] | undefined,
    getMirrorSeq: () => number,
    onError: () => void,
    onSuccess?: () => void,
  ): Promise<void>
  reconcileSeq(mirrorSeq: number): void
  flush(nodeId: NodeId): Promise<void>
  clear(): void
}

/**
 * Create a per-node pending edit store that keeps uncommitted inspector edits visible
 * until the matching server sequence arrives on the Yjs mirror, while serializing Host writes.
 * @returns PendingNodeEditStore instance.
 */
export function createPendingNodeEditStore(): PendingNodeEditStore {
  const entries = new Map<NodeId, PendingEntry>()
  const listeners = new Map<string, Set<() => void>>()
  const mergedCache = new Map<string, MergedNodeCache>()

  const notify = (nodeId: string): void => {
    mergedCache.delete(nodeId)
    const set = listeners.get(nodeId)
    if (!set) return
    for (const listener of set) listener()
  }

  return {
    get(nodeId) {
      return entries.get(nodeId)?.data
    },

    mergeNode(node) {
      if (!node) return undefined
      const pending = entries.get(node.id)
      if (!pending) return node
      const cached = mergedCache.get(node.id)
      if (cached && cached.base === node && cached.pendingData === pending.data) {
        return cached.merged
      }
      const merged: CanvasNode = { ...node, data: pending.data }
      mergedCache.set(node.id, { base: node, pendingData: pending.data, merged })
      return merged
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

    submit(nodeId, nextData, persist, getConfirmedData, getMirrorSeq, onError, onSuccess) {
      const existing = entries.get(nodeId)
      const revision = (existing?.revision ?? 0) + 1
      const entry: PendingEntry = existing ?? {
        data: nextData,
        lastConfirmedData: undefined,
        lastConfirmedSeq: undefined,
        revision,
        inFlight: 0,
        confirmedSeq: undefined,
        queue: Promise.resolve(),
        lastWriteOutcome: undefined,
      }
      entry.data = nextData
      entry.revision = revision
      entry.inFlight += 1
      entry.confirmedSeq = undefined
      entry.lastWriteOutcome = undefined
      entries.set(nodeId, entry)
      notify(nodeId)

      const runWrite = entry.queue.then(async () => {
        const baselineData =
          entry.lastConfirmedData !== undefined
          && entry.lastConfirmedSeq !== undefined
          && getMirrorSeq() < entry.lastConfirmedSeq
            ? entry.lastConfirmedData
            : getConfirmedData()
        try {
          const confirmedSeq = await persist(nextData, baselineData)
          entry.lastConfirmedData = nextData
          entry.lastConfirmedSeq = confirmedSeq
          if (entry.revision === revision) {
            entry.lastWriteOutcome = { revision, ok: true }
          }
          const current = entries.get(nodeId)
          if (current !== entry) return
          entry.inFlight = Math.max(0, entry.inFlight - 1)
          if (entry.revision !== revision) return
          onSuccess?.()
          if (getMirrorSeq() >= confirmedSeq) {
            entries.delete(nodeId)
            notify(nodeId)
          } else {
            entry.confirmedSeq = confirmedSeq
          }
        } catch (error) {
          if (entry.revision === revision) {
            entry.lastWriteOutcome = { revision, ok: false, error }
          }
          const current = entries.get(nodeId)
          if (current !== entry) return
          entry.inFlight = Math.max(0, entry.inFlight - 1)
          if (entry.revision === revision) {
            if (
              entry.lastConfirmedData !== undefined
              && entry.lastConfirmedSeq !== undefined
              && getMirrorSeq() < entry.lastConfirmedSeq
            ) {
              entry.data = entry.lastConfirmedData
              entry.confirmedSeq = entry.lastConfirmedSeq
              notify(nodeId)
            } else {
              entries.delete(nodeId)
              notify(nodeId)
            }
          }
          onError()
        }
      })
      entry.queue = runWrite
      return runWrite
    },

    reconcileSeq(mirrorSeq) {
      const cleared: NodeId[] = []
      for (const [nodeId, entry] of entries) {
        if (entry.inFlight === 0 && entry.confirmedSeq !== undefined && mirrorSeq >= entry.confirmedSeq) {
          cleared.push(nodeId)
        }
      }
      for (const nodeId of cleared) {
        entries.delete(nodeId)
        notify(nodeId)
      }
    },

    async flush(nodeId) {
      while (true) {
        const entry = entries.get(nodeId)
        if (!entry || entry.inFlight === 0) return
        const pendingQueue = entry.queue
        await pendingQueue
        const latest = entries.get(nodeId)
        if (latest && latest !== entry) continue
        if (latest && latest.inFlight > 0 && latest.queue !== pendingQueue) continue
        if (entry.lastWriteOutcome && !entry.lastWriteOutcome.ok) {
          throw new PendingEditSaveError(entry.lastWriteOutcome.error)
        }
        return
      }
    },

    clear() {
      if (!entries.size) return
      const cleared = Array.from(entries.keys())
      entries.clear()
      for (const nodeId of cleared) notify(nodeId)
    },
  }
}
