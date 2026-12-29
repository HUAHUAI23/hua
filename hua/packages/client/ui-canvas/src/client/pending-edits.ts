/** Per-node pending edit store that preserves local edits across delayed Yjs deltas and serializes writes. */

import type { CanvasNode } from '@hua/contracts'
import type { NodeId } from '@hua/ids'

type GenerationNodeData = Extract<CanvasNode['data'], { nodeType: 'video_generation' | 'image_generation' }>
type SelectedOutput = GenerationNodeData['mediaView']['selected']
type NodeModel = GenerationNodeData['model']
type NodeParams = GenerationNodeData['params']

type ParamsPatch =
  | { readonly mode: 'replace'; readonly value: NodeParams }
  | { readonly mode: 'merge'; readonly set: NodeParams; readonly deleted: readonly string[] }

interface GenerationNodeDataPatch {
  readonly kind: 'generation'
  readonly nodeType: GenerationNodeData['nodeType']
  readonly title?: string
  readonly prompt?: string
  readonly model?: { readonly value: NodeModel }
  readonly mediaSlots?: GenerationNodeData['mediaSlots']
  readonly params?: ParamsPatch
  readonly selectedOutput?: { readonly value: SelectedOutput }
}

interface ReplaceNodeDataPatch {
  readonly kind: 'replace'
  readonly data: CanvasNode['data']
}

interface TextPatch {
  readonly kind: 'text'
  readonly title?: string
  readonly text?: string
}

type NodeDataPatch = GenerationNodeDataPatch | TextPatch | ReplaceNodeDataPatch

/** Both the encoded prompt and the exact text typed by the user can be significant. */
export interface ConflictDraft {
  readonly stored: string
  readonly shown?: string
}

function editableField(data: CanvasNode['data'] | undefined) {
  if (data?.nodeType === 'text') return data.text
  return isGenerationNodeData(data) ? data.prompt : undefined
}

function editedField(patch: NodeDataPatch | undefined) {
  if (patch?.kind === 'text') return patch.text
  return patch?.kind === 'generation' ? patch.prompt : undefined
}

// Retain unrelated edits (including a model or title changed in the same write).
function withoutField(patch: NodeDataPatch | undefined): NodeDataPatch | undefined {
  if (!patch || patch.kind === 'replace') return patch
  if (patch.kind === 'text') return patch.title === undefined ? undefined : { kind: 'text', title: patch.title }
  const { prompt: _prompt, ...rest } = patch
  return rest.title !== undefined || rest.model || rest.mediaSlots || rest.params || rest.selectedOutput ? rest : undefined
}

interface PendingWrite {
  readonly revision: number
  patch: NodeDataPatch | undefined
}

interface PendingEntry {
  readMirror: () => CanvasNode['data'] | undefined
  mirrorField: string | undefined
  sending: string | undefined
  echoes: Map<number, string>
  fallbackData: CanvasNode['data']
  lastVisibleData: CanvasNode['data']
  unreconciledPatch: NodeDataPatch | undefined
  failedPatch: NodeDataPatch | undefined
  queuedWrites: PendingWrite[]
  lastConfirmedData: CanvasNode['data'] | undefined
  lastConfirmedSeq: number | undefined
  revision: number
  overlayVersion: number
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
  overlayVersion: number
  merged: CanvasNode
}

/**
 * Deeply compare two JSON-compatible values while ignoring object keys whose value is `undefined`.
 * @param left First value to compare.
 * @param right Second value to compare.
 * @returns True when both values are structurally equal.
 */
export function sameJsonValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    return left.every((item, index) => sameJsonValue(item, right[index]))
  }
  const leftEntries = Object.entries(left).filter(([, value]) => value !== undefined)
  const rightEntries = Object.entries(right).filter(([, value]) => value !== undefined)
  if (leftEntries.length !== rightEntries.length) return false
  for (const [key, value] of leftEntries) {
    if (!Object.hasOwn(right, key)) return false
    if (!sameJsonValue(value, (right as Record<string, unknown>)[key])) return false
  }
  return true
}

/**
 * Compare two optional selected output pointers for equality.
 * @param left First selection pointer.
 * @param right Second selection pointer.
 * @returns True when both point to the same task output or are both undefined.
 */
export function sameSelectedOutput(
  left: { readonly taskId: string; readonly index: number } | undefined,
  right: { readonly taskId: string; readonly index: number } | undefined,
): boolean {
  if (left === right) return true
  if (!left || !right) return false
  return left.taskId === right.taskId && left.index === right.index
}

function isGenerationNodeData(data: CanvasNode['data'] | undefined): data is GenerationNodeData {
  return data?.nodeType === 'video_generation' || data?.nodeType === 'image_generation'
}

function diffParams(
  prevParams: Readonly<NodeParams>,
  nextParams: Readonly<NodeParams>,
): ParamsPatch | undefined {
  if (prevParams === nextParams || sameJsonValue(prevParams, nextParams)) return undefined
  const set: NodeParams = {}
  const deleted: string[] = []
  for (const [key, value] of Object.entries(nextParams)) {
    if (!Object.hasOwn(prevParams, key) || !sameJsonValue(prevParams[key], value)) {
      set[key] = value
    }
  }
  for (const key of Object.keys(prevParams)) {
    if (!Object.hasOwn(nextParams, key)) {
      deleted.push(key)
    }
  }
  if (!Object.keys(set).length && !deleted.length) return undefined
  return { mode: 'merge', set, deleted }
}

function applyParamsPatch(
  baseParams: Readonly<NodeParams>,
  patch: ParamsPatch,
): NodeParams {
  if (patch.mode === 'replace') return { ...patch.value }
  const deleted = new Set(patch.deleted)
  const next: NodeParams = {}
  for (const [key, value] of Object.entries(baseParams)) {
    if (!deleted.has(key)) next[key] = value
  }
  for (const [key, value] of Object.entries(patch.set)) next[key] = value
  return next
}

function mergeParamsPatches(
  earlier: ParamsPatch | undefined,
  later: ParamsPatch | undefined,
): ParamsPatch | undefined {
  if (!earlier) return later
  if (!later) return earlier
  if (later.mode === 'replace') return later
  if (earlier.mode === 'replace') {
    return { mode: 'replace', value: applyParamsPatch(earlier.value, later) }
  }
  const deleted = new Set(earlier.deleted)
  const laterDeleted = new Set(later.deleted)
  const set: NodeParams = {}
  for (const [key, value] of Object.entries(earlier.set)) {
    if (!laterDeleted.has(key)) set[key] = value
  }
  for (const [key, value] of Object.entries(later.set)) {
    set[key] = value
    deleted.delete(key)
  }
  for (const key of later.deleted) {
    deleted.add(key)
  }
  return { mode: 'merge', set, deleted: [...deleted] }
}

function diffNodeData(
  prevData: CanvasNode['data'] | undefined,
  nextData: CanvasNode['data'],
): NodeDataPatch {
  if (prevData?.nodeType === 'text' && nextData.nodeType === 'text') {
    return {
      kind: 'text',
      ...(prevData.title !== nextData.title ? { title: nextData.title } : {}),
      ...(prevData.text !== nextData.text ? { text: nextData.text } : {}),
    }
  }
  if (!isGenerationNodeData(nextData) || !isGenerationNodeData(prevData) || prevData.nodeType !== nextData.nodeType) {
    return { kind: 'replace', data: nextData }
  }
  const modelChanged = prevData.model !== nextData.model
  const paramsPatch = modelChanged
    ? (sameJsonValue(prevData.params, nextData.params)
        ? undefined
        : { mode: 'replace' as const, value: { ...nextData.params } })
    : diffParams(prevData.params, nextData.params)
  return {
    kind: 'generation',
    nodeType: nextData.nodeType,
    ...(prevData.title !== nextData.title ? { title: nextData.title } : {}),
    ...(prevData.prompt !== nextData.prompt ? { prompt: nextData.prompt } : {}),
    ...(modelChanged ? { model: { value: nextData.model } } : {}),
    ...(!sameJsonValue(prevData.mediaSlots, nextData.mediaSlots) ? { mediaSlots: nextData.mediaSlots } : {}),
    ...(paramsPatch ? { params: paramsPatch } : {}),
    ...(!sameSelectedOutput(prevData.mediaView.selected, nextData.mediaView.selected)
      ? { selectedOutput: { value: nextData.mediaView.selected } }
      : {}),
  }
}

function mergeNodeDataPatches(
  earlier: NodeDataPatch | undefined,
  later: NodeDataPatch | undefined,
): NodeDataPatch | undefined {
  if (!earlier) return later
  if (!later) return earlier
  if (later.kind === 'replace') return later
  if (earlier.kind === 'replace') {
    return { kind: 'replace', data: applyNodeDataPatch(earlier.data, later, earlier.data) }
  }
  if (later.kind === 'text') return earlier.kind === 'text' ? { ...earlier, ...later } : later
  if (earlier.kind === 'text') return later
  if (earlier.nodeType !== later.nodeType) return later
  const mediaSlots = later.mediaSlots ?? earlier.mediaSlots
  const params = mergeParamsPatches(earlier.params, later.params)
  return {
    kind: 'generation',
    nodeType: later.nodeType,
    ...(later.title !== undefined
      ? { title: later.title }
      : earlier.title !== undefined
        ? { title: earlier.title }
        : {}),
    ...(later.prompt !== undefined
      ? { prompt: later.prompt }
      : earlier.prompt !== undefined
        ? { prompt: earlier.prompt }
        : {}),
    ...(later.model !== undefined
      ? { model: later.model }
      : earlier.model !== undefined
        ? { model: earlier.model }
        : {}),
    ...(mediaSlots ? { mediaSlots } : {}),
    ...(params ? { params } : {}),
    ...(later.selectedOutput !== undefined
      ? { selectedOutput: later.selectedOutput }
      : earlier.selectedOutput !== undefined
        ? { selectedOutput: earlier.selectedOutput }
        : {}),
  }
}

function applyNodeDataPatch(
  baseData: CanvasNode['data'] | undefined,
  patch: NodeDataPatch | undefined,
  fallbackData: CanvasNode['data'],
): CanvasNode['data'] {
  if (!patch) return baseData ?? fallbackData
  if (patch.kind === 'replace') return patch.data
  if (patch.kind === 'text') {
    if (baseData?.nodeType !== 'text') return fallbackData
    return { ...baseData, title: patch.title ?? baseData.title, text: patch.text ?? baseData.text }
  }
  if (!isGenerationNodeData(baseData) || baseData.nodeType !== patch.nodeType) return fallbackData
  if (
    patch.title === undefined
    && patch.prompt === undefined
    && patch.model === undefined
    && patch.mediaSlots === undefined
    && patch.params === undefined
    && patch.selectedOutput === undefined
  ) {
    return baseData
  }
  const nextMediaView = patch.selectedOutput === undefined
    ? baseData.mediaView
    : patch.selectedOutput.value !== undefined
      ? { ...baseData.mediaView, selected: patch.selectedOutput.value }
      : { versions: baseData.mediaView.versions }
  const nextParams = patch.params ? applyParamsPatch(baseData.params, patch.params) : baseData.params
  const nextTitle = patch.title ?? baseData.title
  const nextPrompt = patch.prompt ?? baseData.prompt
  const hasModel = patch.model !== undefined ? patch.model.value !== undefined : baseData.model !== undefined
  const nextModel = patch.model !== undefined ? patch.model.value : baseData.model

  const baseRest = { ...baseData }
  delete baseRest.model
  return {
    ...baseRest,
    title: nextTitle,
    prompt: nextPrompt,
    mediaSlots: patch.mediaSlots ?? baseData.mediaSlots,
    params: nextParams,
    mediaView: nextMediaView,
    ...(hasModel && nextModel !== undefined ? { model: nextModel } : {}),
  }
}

function collectActivePatch(entry: PendingEntry): NodeDataPatch | undefined {
  let combined = mergeNodeDataPatches(entry.unreconciledPatch, entry.failedPatch)
  for (const item of entry.queuedWrites) {
    combined = mergeNodeDataPatches(combined, item.patch)
  }
  return combined
}

/** Per-node pending edit store shared by Surface's selected inspector and canvas cards. */
export interface PendingNodeEditStore {
  conflict(nodeId: NodeId): ConflictDraft | undefined
  setConflict(nodeId: NodeId, draft: ConflictDraft | undefined): void
  assertResolved(nodeId: NodeId): void
  get(nodeId: NodeId): CanvasNode['data'] | undefined
  mergeNode(node: CanvasNode | undefined): CanvasNode | undefined
  /** Stable plan snapshot shared by node views until the mirror or a local edit changes. */
  mergeNodes(nodes: readonly CanvasNode[]): readonly CanvasNode[]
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
  clear(): ReadonlyMap<NodeId, ConflictDraft>
}

/**
 * A new selection supersedes pending saves. Only requests already sent to the Host must finish in order.
 * @returns The latest copy result for immediate paste, and controls for starting or clearing a copy.
 */
export function createNodeClipboard() {
  let current: Promise<boolean> | undefined
  let sending: Promise<boolean> | undefined
  return {
    get current() { return current },
    clear() { current = undefined },
    copy(saved: Promise<void>, send: () => Promise<void>) {
      const request: Promise<boolean> = saved.then(async () => {
        await sending
        if (current !== request) return false
        sending = request
        await send()
        return current === request
      }).catch(() => false)
      current = request
      return request
    },
  }
}

/**
 * Wait for every member of the subtrees the Host will capture, including collapsed groups.
 * @param nodes Complete mirror, independent of the visible cards.
 * @param selected Explicit copy or duplicate selection.
 * @param edits Local writes that must succeed before capture.
 */
export async function flushClipboardEdits(
  nodes: readonly CanvasNode[],
  selected: readonly string[],
  edits: PendingNodeEditStore,
): Promise<void> {
  const ids = new Set(selected)
  let previousSize: number
  do {
    previousSize = ids.size
    for (const node of nodes) {
      if (node.frame.parentId && ids.has(node.frame.parentId)) ids.add(node.id)
    }
  } while (ids.size !== previousSize)
  const captured = nodes.filter(node => ids.has(node.id))
  if (captured.length !== ids.size) throw new Error('HUA_CANVAS_NODE_NOT_FOUND')
  await Promise.all(captured.map(node => edits.flush(node.id)))
}

/**
 * Create a per-node pending edit store that keeps uncommitted inspector edits visible
 * until the matching server sequence arrives on the Yjs mirror, while serializing Host writes.
 * @param drafts Unresolved drafts from the last mount of this canvas.
 * @returns PendingNodeEditStore instance.
 */
export function createPendingNodeEditStore(drafts?: ReadonlyMap<NodeId, ConflictDraft>): PendingNodeEditStore {
  const conflicts = new Map(drafts)
  const entries = new Map<NodeId, PendingEntry>()
  const listeners = new Map<string, Set<() => void>>()
  const mergedCache = new Map<string, MergedNodeCache>()
  let listCache: { base: readonly CanvasNode[]; merged: readonly CanvasNode[] } | undefined

  const notify = (nodeId: string): void => {
    listCache = undefined
    mergedCache.delete(nodeId)
    const set = listeners.get(nodeId)
    if (!set) return
    for (const listener of set) listener()
  }

  // A delta may arrive before its receipt, or several receipts before their deltas.
  // Only compare the edited field, never the optimistic overlay or unrelated parameters.
  const observe = (nodeId: NodeId, entry: PendingEntry, seq: number) => {
    if (entries.get(nodeId) !== entry) return
    const data = entry.readMirror()
    const field = editableField(data)
    const previous = entry.mirrorField
    entry.mirrorField = field
    const echo = entry.echoes.get(seq)
    for (const key of entry.echoes.keys()) {
      if (key <= seq) entry.echoes.delete(key)
    }
    if (!data || field === undefined || field === previous || field === entry.sending || field === echo) return
    const stored = editedField(collectActivePatch(entry))
    if (stored === undefined || stored === field) return
    conflicts.set(nodeId, { stored })
    entry.unreconciledPatch = withoutField(entry.unreconciledPatch)
    entry.failedPatch = withoutField(entry.failedPatch)
    for (const write of entry.queuedWrites) write.patch = withoutField(write.patch)
    entry.lastVisibleData = applyNodeDataPatch(data, collectActivePatch(entry), data)
    entry.overlayVersion += 1
    notify(nodeId)
  }

  return {
    conflict: nodeId => conflicts.get(nodeId),
    setConflict(nodeId, draft) {
      if (draft) conflicts.set(nodeId, draft)
      else conflicts.delete(nodeId)
      notify(nodeId)
    },
    assertResolved(nodeId) {
      if (conflicts.has(nodeId)) throw new PendingEditSaveError()
    },
    get(nodeId) {
      return entries.get(nodeId)?.lastVisibleData
    },

    mergeNode(node) {
      if (!node) return undefined
      const pending = entries.get(node.id)
      if (!pending) return node
      const cached = mergedCache.get(node.id)
      if (cached && cached.base === node && cached.overlayVersion === pending.overlayVersion) {
        return cached.merged
      }
      const activePatch = collectActivePatch(pending)
      const mergedData = applyNodeDataPatch(node.data, activePatch, pending.fallbackData)
      pending.lastVisibleData = mergedData
      const merged: CanvasNode = mergedData === node.data ? node : { ...node, data: mergedData }
      mergedCache.set(node.id, { base: node, overlayVersion: pending.overlayVersion, merged })
      return merged
    },

    mergeNodes(nodes) {
      if (!entries.size) return nodes
      if (listCache?.base !== nodes) {
        listCache = { base: nodes, merged: nodes.map(node => this.mergeNode(node) ?? node) }
      }
      return listCache.merged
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
      const prevVisible = existing ? existing.lastVisibleData : getConfirmedData()
      const patch = diffNodeData(prevVisible, nextData)
      const deltaPatch = conflicts.has(nodeId) ? withoutField(patch) : patch
      const revision = (existing?.revision ?? 0) + 1
      const queuedWrite: PendingWrite = { revision, patch: deltaPatch }
      const entry: PendingEntry = existing ?? {
        readMirror: getConfirmedData,
        mirrorField: editableField(prevVisible),
        sending: undefined,
        echoes: new Map(),
        fallbackData: nextData,
        lastVisibleData: nextData,
        unreconciledPatch: undefined,
        failedPatch: undefined,
        queuedWrites: [],
        lastConfirmedData: undefined,
        lastConfirmedSeq: undefined,
        revision,
        overlayVersion: 0,
        inFlight: 0,
        confirmedSeq: undefined,
        queue: Promise.resolve(),
        lastWriteOutcome: undefined,
      }
      entry.fallbackData = nextData
      entry.lastVisibleData = nextData
      entry.queuedWrites.push(queuedWrite)
      entry.revision = revision
      entry.overlayVersion += 1
      entry.inFlight += 1
      entry.confirmedSeq = undefined
      entry.lastWriteOutcome = undefined
      entries.set(nodeId, entry)
      notify(nodeId)

      const runWrite = entry.queue.then(async () => {
        observe(nodeId, entry, getMirrorSeq())
        const baselineData =
          entry.lastConfirmedData !== undefined
          && entry.lastConfirmedSeq !== undefined
          && getMirrorSeq() < entry.lastConfirmedSeq
            ? entry.lastConfirmedData
            : getConfirmedData()
        queuedWrite.patch = mergeNodeDataPatches(entry.failedPatch, queuedWrite.patch)
        entry.failedPatch = undefined
        const dataToPersist = applyNodeDataPatch(baselineData, queuedWrite.patch, nextData)
        entry.sending = editedField(queuedWrite.patch)
        try {
          const confirmedSeq = queuedWrite.patch
            ? await persist(dataToPersist, baselineData)
            : entry.lastConfirmedSeq ?? getMirrorSeq()
          observe(nodeId, entry, getMirrorSeq())
          if (entry.sending !== undefined && getMirrorSeq() < confirmedSeq) {
            entry.echoes.set(confirmedSeq, entry.sending)
          }
          entry.sending = undefined
          const index = entry.queuedWrites.indexOf(queuedWrite)
          if (index >= 0) entry.queuedWrites.splice(index, 1)
          entry.failedPatch = undefined
          entry.lastConfirmedData = dataToPersist
          entry.lastConfirmedSeq = confirmedSeq
          if (getMirrorSeq() >= confirmedSeq) {
            entry.unreconciledPatch = undefined
          } else {
            entry.unreconciledPatch = mergeNodeDataPatches(entry.unreconciledPatch, queuedWrite.patch)
          }
          entry.overlayVersion += 1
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
          entry.sending = undefined
          const index = entry.queuedWrites.indexOf(queuedWrite)
          if (index >= 0) entry.queuedWrites.splice(index, 1)
          if (entry.revision === revision) {
            entry.lastWriteOutcome = { revision, ok: false, error }
          }
          const current = entries.get(nodeId)
          if (current !== entry) return
          entry.inFlight = Math.max(0, entry.inFlight - 1)
          if (entry.revision === revision) {
            entry.failedPatch = undefined
            entry.queuedWrites.length = 0
            if (
              entry.lastConfirmedData !== undefined
              && entry.lastConfirmedSeq !== undefined
              && getMirrorSeq() < entry.lastConfirmedSeq
            ) {
              entry.fallbackData = entry.lastConfirmedData
              entry.lastVisibleData = entry.lastConfirmedData
              entry.confirmedSeq = entry.lastConfirmedSeq
              entry.overlayVersion += 1
              notify(nodeId)
            } else {
              entries.delete(nodeId)
              notify(nodeId)
            }
          } else {
            entry.failedPatch = queuedWrite.patch
            entry.overlayVersion += 1
          }
          onError()
        }
      })
      entry.queue = runWrite
      return runWrite
    },

    reconcileSeq(mirrorSeq) {
      const cleared: NodeId[] = []
      const updated: NodeId[] = []
      for (const [nodeId, entry] of entries) {
        observe(nodeId, entry, mirrorSeq)
        if (entry.inFlight === 0 && entry.confirmedSeq !== undefined && mirrorSeq >= entry.confirmedSeq) {
          cleared.push(nodeId)
        } else if (
          entry.unreconciledPatch !== undefined
          && entry.lastConfirmedSeq !== undefined
          && mirrorSeq >= entry.lastConfirmedSeq
        ) {
          entry.unreconciledPatch = undefined
          entry.overlayVersion += 1
          updated.push(nodeId)
        }
      }
      for (const nodeId of cleared) {
        entries.delete(nodeId)
        notify(nodeId)
      }
      for (const nodeId of updated) {
        notify(nodeId)
      }
    },

    async flush(nodeId) {
      while (true) {
        this.assertResolved(nodeId)
        const entry = entries.get(nodeId)
        if (!entry || entry.inFlight === 0) return
        const pendingQueue = entry.queue
        await pendingQueue
        this.assertResolved(nodeId)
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
      const drafts = new Map(conflicts)
      const cleared = new Set([...entries.keys(), ...conflicts.keys()])
      conflicts.clear()
      entries.clear()
      for (const nodeId of cleared) notify(nodeId)
      return drafts
    },
  }
}
