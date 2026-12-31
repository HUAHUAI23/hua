/**
 * Host Y.Doc rooms and SQLite persistence for @hua/canvas.
 *
 * @module @hua/canvas-yjs
 */

import type {} from '@deepseek-ai/dsh-api-workspace-controller'
import type { Workspace } from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-session-persistence'
import { SplitFiles } from './split-storage.ts'
import { split, splitDrafts, undoSplit } from './splits.ts'
import type { CanvasSplit, CanvasSplitResult } from '@hua/canvas'
import { syncWorkspaces } from './workspaces.ts'
import { CANVAS_MIGRATIONS } from './migrations.ts'
import type { Context } from '@deepseek-ai/cordis'
import { Service } from '@deepseek-ai/cordis'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import Schema from '@deepseek-ai/schemastery'
import { type RemoteStream, Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {
  CanvasGenerationChoice,
  CanvasGenerationDefaults,
  CanvasManagement,
  AgentCallId,
  ApplyResult,
  CanvasChange,
  CanvasAnnotateImageInput,
  CanvasCollageInput,
  CanvasCollageResult,
  CanvasCropImageInput,
  CanvasCropImageResult,
  CanvasOp,
  CanvasOrigin,
  CanvasService,
  CanvasWorkspace,
  CanvasSnapshot,
  ChangeOptions,
  UndoScope,
} from '@hua/canvas'
import type { AgentUndoStatus, CanvasMeta } from '@hua/canvas/types'
import type { InsertPlanInput, InsertPlanResult, PlanOrigin } from '@hua/canvas'
import type { CanvasPreview, CanvasTarget, CanvasAddLeaf, CanvasAddNode, CanvasEdit, CanvasDelta, CanvasFrame, CanvasAck, CanvasCreateRequest, CanvasView, CanvasListValue } from './types.ts'
import { CanvasError, canvasProject } from '@hua/canvas'
import {
  CanvasEdgeSchema, CanvasIdSchema, CanvasNodeSchema, DocumentIdSchema, ModelKeySchema, NodeIdSchema, ProjectIdSchema,
} from '@hua/contracts'
import type { CanvasEdge, CanvasNode, NodeFrame, NodeInit } from '@hua/contracts'
import type { MediaDerive, MediaStore } from '@hua/media-store'
import type { CanvasId, MediaObjectId, NodeId, ProjectId } from '@hua/ids'
import { newCanvasId, newEdgeId, newNodeId } from '@hua/ids'
import type { HuaDb, SqliteRow, SqliteSession } from '@hua/db'
import * as Y from 'yjs'
import { captureNodes, pasteNodes } from './clipboard.ts'
import { editCanvasNodeImage } from './crop.ts'
import { collageCanvasImages } from './collage.ts'
import { invalidOperation, membershipChanges, parseChoice, stageOperations } from './operations.ts'
import { captureStep, previewHistory, previewPlanHistory, recordWrites, type HistoryStep } from './history.ts'
import { validateCanvas } from './validate.ts'
import { placePlan, planChangesForWrites, planResult, projectPlan, validatePlanInput, type PlanChange, type PlanProjectionRecord } from './plan.ts'

type SplitOrigin = Extract<CanvasOrigin, { author: 'agent' }>

/** Provider settings for update-log compaction. */
export interface Config {
  /** Active hua desktop profile directory, absent outside desktop. */
  readonly desktopProfileDir?: string
  /** Merge interval for consecutive edits to the same text field. */
  readonly captureTimeout?: number
  /** Number of un-compacted updates that triggers a snapshot. */
  readonly snapshotUpdateThreshold: number
  /** Time without room activity before a snapshot is written. */
  readonly snapshotIdleMs: number
  /** Maximum uncompressed JSON bytes per canvas downlink item, including the envelope. */
  readonly maxFrameBytes: number
  /** Maximum wait for a receiver to acknowledge a delivered delta. */
  readonly ackTimeoutMs: number
}

/** Schemastery configuration for the Host canvas provider. */
export const Config = Schema.object({
  desktopProfileDir: Schema.string(),
  captureTimeout: Schema.natural().default(500),
  snapshotUpdateThreshold: Schema.natural().min(1).default(500),
  ackTimeoutMs: Schema.natural().min(1).max(2_147_483_647).default(30_000),
  maxFrameBytes: Schema.natural().min(1).default(1_048_576),
  snapshotIdleMs: Schema.natural().min(1_000).default(30_000),
})

/** Plugin name used by the Host profile. */
export const name = 'hua-canvas-yjs'

/** Canvas migrations require the database service. */
export const inject = ['huaDb']

export { CANVAS_MIGRATIONS }

/** Internal methods shared by the Canvas service and sync implementation. */
export interface CanvasYjsProvider extends Required<Pick<CanvasService, 'splitText' | 'undoSplit'>>, Pick<CanvasService, 'manage' | 'undo' | 'redo' | 'canUndoAgentCall' | 'undoAgentCall' | 'redoAgentCall'> {
  /** @param registrations - 底座登记的目录。@returns 完成迁移并同步已加载房间后的工作区映射。 */
  syncWorkspaces(registrations: readonly Workspace[]): readonly CanvasWorkspace[]
  /** Creates canvas metadata and an empty Host-owned room. */
  create(input: { readonly title: string; readonly projectId?: ProjectId }): CanvasMeta
  /** Lists non-deleted canvas metadata. */
  list(filter?: { readonly projectId?: ProjectId }): readonly CanvasMeta[]
  /** Reads and validates the current canvas projection. */
  read(id: CanvasId): CanvasSnapshot
  /** Reads persisted metadata for one canvas. */
  get(id: CanvasId): CanvasMeta
  /** Atomically binds a Session unless the canvas already has one. */
  bindSession(id: CanvasId, sessionId: SessionId): SessionId
  /** Looks up a live canvas by its main Session. */
  canvasForSession(sessionId: SessionId): CanvasId | undefined
  /** Lists live canvases changed by a Session's Agent calls, in creation order. */
  canvasesChangedBy(sessionId: SessionId): readonly CanvasId[]
  /** Returns a stable fingerprint of the current canvas content. */
  fingerprint(id: CanvasId): string
  /** Returns persisted changes after a sequence, excluding an optional origin. */
  describeChanges(id: CanvasId, sinceSeq: number, options?: ChangeOptions): readonly CanvasChange[]
  /** Returns a full state or differential update and its durable sequence. */
  snapshot(id: CanvasId, stateVector?: Uint8Array): { readonly seq: number; readonly update: Uint8Array }
  /** Return the next durable transaction or request a snapshot after compaction. */
  nextDelta(id: CanvasId, cursor: number, signal: AbortSignal): Promise<CanvasDelta | null>
  /** Persists a validated Host transaction before publishing it to the room. */
  transact(id: CanvasId, origin: CanvasOrigin, writes: readonly CanvasWrite[]): number
  /** Writes a compacted snapshot and removes update rows covered by it. */
  compact(id: CanvasId): void
  /** Inserts or recompiles a reviewed plan without starting generation. */
  insertPlan(id: CanvasId, input: InsertPlanInput, origin: PlanOrigin): InsertPlanResult
  /** Preview the ordered layout or commit a single adjacent image. */
  collageImages(input: CanvasCollageInput, origin: CanvasOrigin, signal?: AbortSignal): Promise<CanvasCollageResult>
  /** Non-destructively crops an image generation or image upload node in one undoable transaction. */
  cropImage(input: CanvasCropImageInput, origin: CanvasOrigin, signal?: AbortSignal): Promise<CanvasCropImageResult>

  /** Save image annotations in one undoable transaction. */
  annotateImage(input: CanvasAnnotateImageInput, origin: CanvasOrigin, signal?: AbortSignal): Promise<CanvasCropImageResult>
}

/** Validated internal writes that pass through the provider's single-node writer. */
export type CanvasWrite =
  | { readonly kind: 'real_person_mode'; readonly enabled: boolean }
  | { readonly kind: 'generation_default'; readonly media: 'image' | 'video'; readonly choice: CanvasGenerationChoice | null }
  | { readonly kind: 'write_node'; readonly node: CanvasNode }
  | { readonly kind: 'remove_node'; readonly nodeId: NodeId }
  | { readonly kind: 'write_edge'; readonly edge: CanvasEdge }
  | { readonly kind: 'remove_edge'; readonly edgeId: CanvasEdge['id'] }

type AgentOrigin = Extract<CanvasOrigin, { author: 'agent' }>

interface AgentHistory {
  readonly origin: AgentOrigin
  readonly changes: CanvasChange[]
  manager: Y.UndoManager | null
  status: 'available' | 'already-undone' | 'superseded'
}

interface CanvasRoom {
  readonly doc: Y.Doc
  readonly calls: Map<string, AgentHistory>
  readonly receipts: Map<number, AgentHistory>
  readonly restoredSeq: number
  readonly clients: Map<string, Y.UndoManager>
  readonly plans: Map<string, { readonly origin: PlanOrigin; readonly manager: Y.UndoManager }>
  lastTextEdit?: CanvasChange
  writeVersions: Map<string, number>
  seq: number
  lastActivityAt: number
  readonly plan: Map<string, PlanProjectionRecord>
}

/** Registers canvas tables and the internal Host provider service. */
export function apply(ctx: Context, config: Config): void {
  const disposeMigrations = ctx.huaDb.registerMigrations('canvas', CANVAS_MIGRATIONS)

  const provider = new CanvasYjsProviderService(ctx.huaDb, config, error => {
    ctx.logger('canvas-yjs').warn('Canvas recovery stopped on invalid persisted data', { error })
  }, (canvasId, nodeIds) => {
    if (ctx.bail('hua/canvas/membership-busy', { canvasId, nodeIds })) {
      throw invalidOperation('Wait for the current run before changing group membership')
    }
  })
  ctx.inject(['workspaceRegistry'], scope => {
    scope.on('workspace/before-relocate', path => {
      const projects = provider.syncWorkspaces(scope.workspaceRegistry.list())
      if (projects.some(item => item.path === path)) throw invalidOperation('该目录已关联其他工作区的创作数据。')
    })
  })
  ctx.inject(['mediaStore'], scope => {
    scope.effect(() => scope.mediaStore.registerOwnerKind('canvas_node', 'backup'), 'canvas upload references')
    scope.effect(() => scope.mediaStore.registerOwnerScope('canvas_node',
      ownerId => canvasProject(provider, CanvasIdSchema.parse(ownerId.split(':', 1)[0])),
      (ownerId, mediaId) => provider.uploadDetails(ownerId, mediaId)), 'canvas upload project scope')
    scope.effect(() => {
      provider.mediaStore = scope.mediaStore
      return () => { provider.mediaStore = undefined }
    }, 'canvas media store')
  })
  ctx.inject(['mediaDerive'], scope => {
    scope.effect(() => {
      provider.mediaDerive = scope.mediaDerive
      return () => { provider.mediaDerive = undefined }
    }, 'canvas media derive')
  })
  new CanvasServiceController(ctx, provider)
  new CanvasYjsService(ctx, provider)
  ctx.plugin(CanvasRemoteController, config)
  ctx.effect(() => {
    const timer = setInterval(() => { provider.compactIdle() }, config.snapshotIdleMs)
    timer.unref()
    return () => {
      clearInterval(timer)
      provider.dispose()
      disposeMigrations()
    }
  }, 'canvas-yjs.lifecycle')
}

function isGroupInit(node: CanvasAddNode): node is Exclude<CanvasAddNode, CanvasAddLeaf> {
  return node.nodeType === 'node_group'
}

function addLeafInit(leaf: CanvasAddLeaf): NodeInit {
  switch (leaf.nodeType) {
    case 'image_generation':
    case 'video_generation':
      return {
        nodeType: leaf.nodeType, title: leaf.title,
        ...(leaf.model !== undefined && { model: ModelKeySchema.parse(leaf.model) }),
        ...(leaf.prompt !== undefined && { prompt: leaf.prompt }),
        ...(leaf.params !== undefined && { params: leaf.params }),
      }
    case 'text':
      return { nodeType: 'text', title: leaf.title, text: '' }
    case 'local_upload':
      return { nodeType: 'local_upload', title: leaf.title, ...(leaf.media && { media: leaf.media }) }
  }
}

async function acknowledged(acknowledgements: AsyncIterator<CanvasAck>, seq: number, signal: AbortSignal, timeoutMs: number): Promise<boolean> {
  if (signal.aborted) return false
  const deadline = Promise.withResolvers<null>()
  const stop = () => { deadline.resolve(null) }
  const timer = setTimeout(stop, timeoutMs)
  signal.addEventListener('abort', stop, { once: true })
  try {
    const ack = await Promise.race([acknowledgements.next(), deadline.promise])
    return ack !== null && !ack.done && ack.value.appliedSeq === seq
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
  }
}

// Expand selected groups on the authoritative graph.
function removalOps(nodes: readonly CanvasNode[], ids: readonly string[]): CanvasOp[] {
  const selected = new Set(ids.map(id => NodeIdSchema.parse(id)))
  const children = new Map<NodeId, CanvasNode[]>()
  for (const node of nodes) {
    const parent = node.frame.parentId
    if (!parent) continue
    const members = children.get(parent) ?? []
    members.push(node)
    children.set(parent, members)
  }
  const ops: CanvasOp[] = []
  function visit(node: CanvasNode, inherited: boolean): void {
    const remove = selected.delete(node.id) || inherited
    if (node.data.nodeType === 'document_ref') return
    for (const member of children.get(node.id) ?? []) visit(member, remove)
    if (remove) ops.push(node.data.nodeType === 'node_group'
      ? { op: 'ungroup', groupId: node.id } : { op: 'remove_node', nodeId: node.id })
  }
  for (const node of nodes) if (!node.frame.parentId) visit(node, false)
  if (selected.size) throw new CanvasError('Canvas node was not found', 'HUA_CANVAS_NODE_NOT_FOUND')
  if (!ops.length) throw invalidOperation('Select a removable canvas node')
  return ops
}

/** Canvas metadata and view preferences for Home. */
export class CanvasRemoteController extends TypertRemoteService {
  private readonly clipboard = new WeakMap<AbortSignal, { canvasId: CanvasId; nodes: CanvasNode[] }>()
  private readonly lastImage = new WeakMap<AbortSignal, Map<CanvasId, { seq: number; nodeId: NodeId; undo: readonly CanvasOp[] }>>()

  static inject = ['huaDb', 'canvasYjs', 'canvas', 'remoteAccess', 'typert', 'typertGateway']

  constructor(ctx: Context, private readonly limits: Pick<Config, 'maxFrameBytes' | 'ackTimeoutMs' | 'desktopProfileDir'>) {
    super(ctx, 'canvasRemote', { namespace: 'canvas' })
  }

  /** Snapshot and sequence are taken from the same committed document. */
  @Remote('snapshot')
  snapshot(target: CanvasTarget, vector: string): CanvasDelta {
    const id = target.canvasId
    return this.ctx.canvasYjs.snapshot(id, vector ? Buffer.from(vector, 'base64') : undefined)
  }

  /** Apply a person gesture under the connection's identity. */
  @Remote('edit')
  edit(target: CanvasTarget, edit: CanvasEdit): number | { seq: number; nodeId: string } {
    const id = target.canvasId
    const peer = this.ctx.invocation?.peer
    if (!peer) throw invalidOperation('Canvas edit requires a connection')
    const origin = { author: 'person', clientId: peer.id } as const
    if (edit.op === 'set_generation_default' || edit.op === 'set_real_person_mode') return this.ctx.canvas.apply(id, [edit], origin).seq
    if (edit.op === 'undo_add_image') {
      const additions = this.lastImage.get(peer.signal)
      const last = additions?.get(id)
      if (!last || last.seq !== edit.seq || this.ctx.canvas.read(id).seq !== last.seq) {
        throw invalidOperation('Image creation is no longer the latest edit for this connection')
      }
      const result = this.ctx.canvas.apply(id, last.undo, origin)
      additions?.delete(id)
      return result.seq
    }
    if (edit.op === 'add_image' || edit.op === 'add_node') {
      const node: CanvasAddNode = edit.op === 'add_image'
        ? { nodeType: 'image_generation', title: edit.title, ...(edit.model !== undefined && { model: edit.model }) }
        : edit.node
      const frame = { position: { x: edit.x, y: edit.y } }
      const group = isGroupInit(node)
      const ops: CanvasOp[] = group
        ? [{ op: 'group', tempId: 'node', title: node.title, nodeIds: [], emptyPosition: frame.position }]
        : [{ op: 'add_node', tempId: 'node', node: addLeafInit(node), frame }]
      if (edit.op === 'add_node' && edit.incoming) {
        if (group) throw invalidOperation('Cannot connect to a group')
        ops.push({ op: 'connect', incoming: edit.incoming, targetTempId: 'node' })
      }
      const result = this.ctx.canvas.apply(id, ops, origin)
      const nodeId = NodeIdSchema.parse(result.created.node)
      const undo: CanvasOp[] = group ? [{ op: 'ungroup', groupId: nodeId }] : [{ op: 'remove_node', nodeId }]
      const receipt = { seq: result.seq, nodeId, undo }
      const additions = this.lastImage.get(peer.signal) ?? new Map<CanvasId, typeof receipt>()
      additions.set(id, receipt)
      this.lastImage.set(peer.signal, additions)
      return { seq: receipt.seq, nodeId: receipt.nodeId }
    }
    if (edit.op === 'add') {
      const ops: CanvasOp[] = [{ op: 'add_node', node: { nodeType: 'text', title: edit.title, text: edit.text } }]
      return this.ctx.canvas.apply(id, ops, origin).seq
    }
    if (edit.op === 'copy_nodes' || edit.op === 'duplicate_nodes' || edit.op === 'paste_nodes') {
      const snapshot = this.ctx.canvas.read(id)
      const saved = this.clipboard.get(peer.signal)
      const copied = edit.op === 'paste_nodes'
        ? saved?.canvasId === id ? saved.nodes : undefined
        : captureNodes(snapshot.nodes, edit.nodeIds)
      if (!copied) throw invalidOperation('Clipboard is empty for this canvas')
      if (edit.op === 'copy_nodes') {
        this.clipboard.set(peer.signal, { canvasId: id, nodes: copied })
        return snapshot.seq
      }
      const { ops, first } = pasteNodes(copied, snapshot.nodes, edit.viewport, edit.groupBounds)
      const result = this.ctx.canvas.apply(id, ops, origin)
      return { seq: result.seq, nodeId: NodeIdSchema.parse(result.created[first]) }
    }
    if (edit.op === 'rename_group') {
      const group = this.ctx.canvas.read(id).nodes.find(node => node.id === edit.nodeId)
      if (!group || group.data.nodeType !== 'node_group'
        || group.data.title !== edit.expectedTitle) throw invalidOperation('Group changed before rename')
      return this.ctx.canvas.apply(id, [{ op: 'update_node', nodeId: group.id,
        patch: { nodeType: group.data.nodeType, title: edit.title } }], origin).seq
    }
    if (edit.op === 'attach_to_group') {
      return this.ctx.canvas.apply(id, [{
        op: 'attach_to_group', groupId: NodeIdSchema.parse(edit.groupId),
        nodeIds: edit.nodeIds.map(key => NodeIdSchema.parse(key)), ...(edit.position !== undefined && { position: edit.position }),
      }], origin).seq
    }
    if (edit.op === 'resize_group') {
      const nodes = this.ctx.canvas.read(id).nodes
      const group = nodes.find(node => node.id === edit.groupId)
      if (!group || group.data.nodeType !== 'node_group'
        || nodes.some(node => node.frame.parentId === group.id)) throw invalidOperation('Select an empty group')
      const frame = { ...group.frame, position: { x: edit.x, y: edit.y }, size: { width: edit.width, height: edit.height } }
      return this.ctx.canvas.apply(id, [{ op: 'move', frames: { [group.id]: frame } }], origin).seq
    }
    if (edit.op === 'detach') {
      const member = this.ctx.canvas.read(id).nodes.find(node => node.id === edit.nodeId)
      if (!member?.frame.parentId) throw invalidOperation('Select a grouped node')
      const { parentId: _parentId, ...frame } = member.frame
      return this.ctx.canvas.apply(id, [{ op: 'move', detach: true, frames: { [member.id]: frame } }], origin).seq
    }
    if (edit.op === 'remove_nodes') {
      const ops = removalOps(this.ctx.canvas.read(id).nodes, edit.nodeIds)
      return this.ctx.canvas.apply(id, ops, origin).seq
    }
    const nodes = new Map(this.ctx.canvas.read(id).nodes.map(node => [node.id, node]))
    const frames: Record<string, NodeFrame> = {}
    for (const { id: key, x, y } of edit.positions) {
      const node = nodes.get(NodeIdSchema.parse(key))
      if (!node) throw new CanvasError('Canvas node was not found', 'HUA_CANVAS_NODE_NOT_FOUND')
      frames[key] = { ...node.frame, position: { x, y } }
    }
    return this.ctx.canvas.apply(id, [{ op: 'move', frames }], origin).seq
  }

  /**
   * Check a recorded navigation target before switching away from the conversation.
   * @param target - canvas recorded by the tool.
   * @param nodeId - node recorded by the tool.
   * @returns whether the live canvas contains that node.
   */
  @Remote('hasNode')
  hasNode(target: CanvasTarget, nodeId: string): boolean {
    try {
      return this.ctx.canvas.read(target.canvasId).nodes.some(node => node.id === nodeId)
    } catch (error) {
      if (error instanceof CanvasError && error.code === 'HUA_CANVAS_NOT_FOUND') return false
      throw error
    }
  }

  /** Undo the connected person's latest gesture. */
  @Remote('undo')
  undo(target: CanvasTarget): void {
    this.ctx.canvas.undo(historyTarget(target), this.personOrigin())
  }

  /** Redo the connected person's last undone gesture. */
  @Remote('redo')
  redo(target: CanvasTarget): void {
    this.ctx.canvas.redo(historyTarget(target), this.personOrigin())
  }

  private personOrigin() {
    const peer = this.ctx.invocation?.peer
    if (!peer) throw invalidOperation('Canvas history requires a connection')
    return { author: 'person', clientId: peer.id } as const
  }

  /** Query the Host-owned undo state for one recorded Agent call.
   * @param target - target canvas.
   * @param callId - recorded Agent tool call ID.
   * @param seq - canvas sequence from the tool result.
   * @returns the Host's current undo state.
   */
  @Remote('canUndoAgentCall')
  canUndoAgentCall(target: CanvasTarget, callId: string, seq: number): AgentUndoStatus {
    return this.ctx.canvas.canUndoAgentCall(historyTarget(target), callId, historySequence(seq))
  }

  /** Undo only the origin group authorized for one recorded Agent call.
   * @param target - target canvas.
   * @param callId - recorded Agent tool call ID.
   * @param seq - canvas sequence from the tool result.
   * @returns `undone` or the current state that prevents an undo.
   */
  @Remote('undoAgentCall')
  undoAgentCall(target: CanvasTarget, callId: string, seq: number): AgentUndoStatus {
    return this.ctx.canvas.undoAgentCall(historyTarget(target), callId, historySequence(seq))
  }

  /** Restore the recorded call identified by its write sequence. */
  @Remote('redoAgentCall')
  redoAgentCall(target: CanvasTarget, callId: string, seq: number): AgentUndoStatus {
    return this.ctx.canvas.redoAgentCall(historyTarget(target), callId, historySequence(seq))
  }

  /** Send one durable update at a time until the receiver needs a fresh snapshot. */
  @Remote({ mode: 'stream' })
  async *follow(target: CanvasTarget, afterSeq: number, signal: AbortSignal): RemoteStream<CanvasFrame, CanvasAck> {
    const id = target.canvasId
    const invocation = this.ctx.invocation
    if (!invocation || !Number.isSafeInteger(afterSeq) || afterSeq < 0) throw invalidOperation('Invalid stream cursor')
    const acknowledgements = invocation.uplink<CanvasAck>()[Symbol.asyncIterator]()
    let cursor = afterSeq
    while (!signal.aborted) {
      const delta = await this.ctx.canvasYjs.nextDelta(id, cursor, signal)
      if (!delta) return
      // Both directions use the same JSON item envelope. The uplink capacity only applies to acknowledgements.
      const envelope = invocation.uplinkWindow?.frameOverheadBytes ?? 0
      const frame: CanvasFrame = {
        seq: delta.seq,
        update: Buffer.from(delta.update).toString('base64'),
        ...(delta.origin === undefined ? {} : { origin: delta.origin }),
      }
      const metadata = Buffer.byteLength(JSON.stringify({ ...frame, update: '' }))
      if (envelope + metadata + 4 * Math.ceil(delta.update.byteLength / 3) > this.limits.maxFrameBytes) return
      yield frame
      if (!await acknowledged(acknowledgements, delta.seq, signal, this.limits.ackTimeoutMs)) return
      cursor = delta.seq
    }
  }

  private async currentProject(sessionId: SessionId | undefined, workspaces: readonly CanvasWorkspace[]) {
    if (sessionId === undefined) return workspaces.find(item => item.workspaceId)?.projectId
    const projectId = this.ctx.canvas.projectForSession?.(sessionId)
    if (projectId || !workspaces.length || sessionId.startsWith('writing-')) return projectId
    // 移除或重新登记目录后，底座的成员列表不再包含原会话。
    const session = this.ctx.get('sessions')?.get(sessionId) ?? await this.ctx.get('sessionPersistence')?.stat(sessionId)
    return workspaces.find(item => item.path === session?.header.cwd)?.projectId
  }

  /** Read the asset directory without layout data. Invalid entries are reported separately.
   * @param sessionId - Session used to select the current workspace.
   * @returns Available canvases, workspaces and IDs of unreadable rows.
   */
  @Remote('listForLibrary')
  async listForLibrary(sessionId?: SessionId): Promise<CanvasListValue & { unreadableIds: string[] }> {
    const workspaces = this.ctx.canvas.workspaces?.() ?? []
    const currentProjectId = await this.currentProject(sessionId, workspaces)
    const items: CanvasMeta[] = []
    const unreadableIds: string[] = []
    for (const row of canvasRows(this.ctx.huaDb)) {
      try {
        items.push(readCanvasRow(row))
      } catch (error) {
        const canvasId = String(row.id)
        this.ctx.logger('canvas-yjs').warn('Cannot read canvas directory entry', { canvasId, error })
        unreadableIds.push(canvasId)
      }
    }
    return {
      items, views: [], unreadableIds, ...(currentProjectId && { currentProjectId }),
      workspaces: workspaces.map(({ projectId, title, workspaceId }) =>
        ({ projectId, title, registered: !!workspaceId })),
    }
  }

  /** Only a request without a Session may select the default workspace. */
  @Remote('list')
  async list(sessionId?: SessionId): Promise<CanvasListValue> {
    const workspaces = this.ctx.canvas.workspaces?.() ?? []
    const currentProjectId = await this.currentProject(sessionId, workspaces)
    const drafts = this.ctx.huaDb.read(splitDrafts)
    const items = this.ctx.canvas.list().map(item => {
      const draft = drafts.get(item.id)
      return draft ? { ...item, draft } : item
    })
    const rows = this.ctx.huaDb.read(db => db.all('SELECT canvas_id, width, mode FROM canvas_view_state'))
    const byId = new Map(rows.map(row => [row.canvas_id, row]))
    const views: CanvasView[] = []
    for (const { id } of items) {
      const row = byId.get(id)
      if (!row) continue
      const { width, mode } = row
      if (typeof width !== 'number' || !Number.isInteger(width) || width < 280 || width > 640 ||
        !(mode === 'docked' || mode === 'floating' || mode === 'conversation' || mode === 'canvas' || mode === 'collapsed')) {
        throw new CanvasError('Invalid saved canvas layout', 'HUA_CANVAS_STORAGE_FAILED')
      }
      views.push({ canvasId: id, width, mode })
    }
    const { desktopProfileDir } = this.limits
    return {
      items, views, ...(desktopProfileDir && { desktopProfileDir }),
      ...(currentProjectId && { currentProjectId }),
      ...(workspaces.length && { workspaces: workspaces.map(({ projectId, title, workspaceId }) =>
        ({ projectId, title, registered: !!workspaceId })) }),
    }
  }

  /** Save the layout without changing the canvas modification date. */
  @Remote('saveView')
  saveView(view: CanvasView): CanvasView {
    if (!Number.isInteger(view.width) || view.width < 280 || view.width > 640) throw invalidOperation('Invalid panel width')
    this.ctx.huaDb.transaction(db => {
      if (!db.get('SELECT id FROM canvases WHERE id = ? AND deleted_at IS NULL', [view.canvasId])) {
        throw new CanvasError('Canvas was not found', 'HUA_CANVAS_NOT_FOUND')
      }
      db.run(`INSERT INTO canvas_view_state (canvas_id, width, mode) VALUES (?, ?, ?)
        ON CONFLICT(canvas_id) DO UPDATE SET width = excluded.width, mode = excluded.mode`, [view.canvasId, view.width, view.mode])
    })
    return view
  }

  /** Read the node count and newest image or video IDs for a gallery cover. */
  @Remote('preview')
  preview(target: CanvasTarget): CanvasPreview {
    const { nodes } = this.ctx.canvas.read(CanvasIdSchema.parse(target.canvasId))
    const covers = new Set<MediaObjectId>()
    for (const { data } of nodes) {
      if (data.nodeType === 'local_upload' && (data.media?.kind === 'image' || data.media?.kind === 'video')) {
        covers.add(data.media.mediaObjectId)
      }
      if (data.nodeType === 'image_generation' || data.nodeType === 'video_generation') {
        for (const version of data.mediaView.versions) for (const id of version.mediaIds) covers.add(id)
      }
    }
    // UUIDv7 orders imports independently of where the user places or moves a node.
    return { count: nodes.length, covers: [...covers].sort().reverse().slice(0, 3) }
  }

  /** Apply the same directory operation as the assistant. */
  @Remote('manage')
  manage(input: CanvasManagement): CanvasMeta {
    return this.ctx.canvas.manage({ ...input, canvasId: CanvasIdSchema.parse(input.canvasId) })
  }

  /** Create one canvas from the Home view. */
  @Remote('create')
  async create(input: CanvasCreateRequest): Promise<CanvasMeta> {
    const { title, sessionId } = input
    const signal = this.ctx.invocation?.signal ?? new AbortController().signal
    try {
      await this.ctx.canvas.prepareWorkspace?.(signal)
    } catch (cause) {
      signal.throwIfAborted()
      throw new RemoteError('canvas/workspace-unavailable', 'Could not prepare the default workspace.', {}, { cause })
    }
    if (sessionId === undefined) return this.ctx.canvas.create({ title })
    const projectId = await this.currentProject(sessionId, this.ctx.canvas.workspaces?.() ?? [])
    if (!projectId) throw invalidOperation('请先切换到工作区内的对话。')
    return this.ctx.canvas.create({ title, projectId })
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'canvas/workspace-unavailable': {}
  }
}

/** Public Host Canvas Service that validates operations before using the Y.Doc writer. */
export class CanvasServiceController extends Service implements CanvasService {
  private readonly provider: CanvasYjsProvider

  constructor(ctx: Context, provider: CanvasYjsProvider) {
    super(ctx, 'canvas')
    this.provider = provider
  }

  async prepareWorkspace(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    const registry = this.ctx.get('workspaceRegistry')
    if (!registry || registry.list().length) return
    const controller = this.ctx.get('workspaceController')
    if (!controller) return
    try {
      await controller.initializeDefault(signal)
    } catch (cause) {
      signal.throwIfAborted()
      throw new CanvasError('无法创建默认工作区，请选择可写目录后重试。', 'HUA_CANVAS_OP_INVALID', { cause })
    }
    signal.throwIfAborted()
  }

  workspaces(): readonly CanvasWorkspace[] {
    const registry = this.ctx.get('workspaceRegistry')
    return registry ? this.provider.syncWorkspaces(registry.list()) : []
  }

  keepWorkspace(projectId: ProjectId): void {
    if (!this.workspaces().some(item => item.projectId === projectId)) throw invalidOperation('工作区不存在。')
    this.ctx.huaDb.transaction(db => { db.run('UPDATE canvas_workspaces SET keep_here=1 WHERE project_id=?', [projectId]) })
  }

  projectForSession(sessionId: SessionId, cwd?: string): ProjectId | undefined {
    if (sessionId.startsWith('writing-')) return undefined
    const items = this.workspaces()
    if (!items.length) return undefined
    const bound = items.find(item => item.sessionIds.includes(sessionId))
    if (bound) return bound.projectId
    const main = this.provider.canvasForSession(sessionId)
    if (main) return this.provider.get(main).projectId
    const project = items.find(item => item.path === cwd)
    if (project) return project.projectId
    if (cwd !== undefined) throw invalidOperation('请先切换到工作区内的对话。')
    return undefined
  }

  /** Creates an empty persisted canvas. */
  create(input: { readonly title: string; readonly projectId?: ProjectId }): CanvasMeta {
    if (input.projectId || !this.ctx.get('workspaceRegistry')) return this.provider.create(input)
    const projectId = this.workspaces().find(item => item.workspaceId)?.projectId
    if (!projectId) throw invalidOperation('请先选择工作区。')
    return this.provider.create({ title: input.title, projectId })
  }

  splitText(input: CanvasSplit, origin: SplitOrigin): CanvasSplitResult {
    return this.provider.splitText(input, origin)
  }

  undoSplit(batchId: string, origin: SplitOrigin): CanvasSplitResult {
    return this.provider.undoSplit(batchId, origin)
  }

  /** Apply a directory change outside node undo history. */
  manage(input: CanvasManagement): CanvasMeta {
    return this.provider.manage(input)
  }

  /** Lists non-deleted canvases. */
  list(filter?: { readonly projectId?: ProjectId }): readonly CanvasMeta[] {
    this.workspaces()
    return this.provider.list(filter)
  }

  /** Reads a validated snapshot of one canvas. */
  read(id: CanvasId): CanvasSnapshot {
    return this.provider.read(id)
  }

  /** Reads persisted metadata for one canvas. */
  get(id: CanvasId): CanvasMeta {
    this.workspaces()
    return this.provider.get(id)
  }

  /** Binds a Session once and returns the winning identity. */
  bindSession(id: CanvasId, sessionId: SessionId): SessionId {
    return this.provider.bindSession(id, sessionId)
  }

  /** Looks up a live canvas by its main Session. */
  canvasForSession(sessionId: SessionId): CanvasId | undefined {
    return this.provider.canvasForSession(sessionId)
  }

  /** Lists live canvases changed by a Session's Agent calls, in creation order. */
  canvasesChangedBy(sessionId: SessionId): readonly CanvasId[] {
    return this.provider.canvasesChangedBy(sessionId)
  }

  undo(id: CanvasId, scope: UndoScope): void {
    this.provider.undo(id, scope)
  }

  redo(id: CanvasId, scope: UndoScope): void {
    this.provider.redo(id, scope)
  }

  redoAgentCall(id: CanvasId, callId: AgentCallId, seq?: number): AgentUndoStatus {
    return this.provider.redoAgentCall(id, callId, seq)
  }

  /** Reports the current authorization state for one Agent call. */
  canUndoAgentCall(id: CanvasId, callId: AgentCallId, seq?: number): AgentUndoStatus {
    return this.provider.canUndoAgentCall(id, callId, seq)
  }

  /** Applies the undo item authorized for one Agent call. */
  undoAgentCall(id: CanvasId, callId: AgentCallId, seq?: number): AgentUndoStatus {
    return this.provider.undoAgentCall(id, callId, seq)
  }

  /** Returns a stable fingerprint of the current canvas content. */
  fingerprint(id: CanvasId): string {
    return this.provider.fingerprint(id)
  }

  /** Returns persisted changes after a sequence, excluding an optional origin. */
  describeChanges(id: CanvasId, sinceSeq: number, options?: ChangeOptions): readonly CanvasChange[] {
    return this.provider.describeChanges(id, sinceSeq, options)
  }

  /** Stages the whole batch against one snapshot before committing its validated projection. */
  apply(id: CanvasId, ops: readonly CanvasOp[], origin: CanvasOrigin): ApplyResult {
    const { writes, created } = stageOperations(this.provider.read(id), ops, origin)
    return { seq: this.provider.transact(id, origin, writes), created }
  }

  /** Inserts a reviewed plan through the Host-owned Yjs provider. */
  insertPlan(id: CanvasId, input: InsertPlanInput, origin: PlanOrigin): InsertPlanResult {
    return this.provider.insertPlan(id, input, origin)
  }

  /** Non-destructively crops a canvas image node through the shared Host derivation service. */
  cropImage(input: CanvasCropImageInput, origin: CanvasOrigin, signal?: AbortSignal): Promise<CanvasCropImageResult> {
    return this.provider.cropImage(input, origin, signal)
  }

  /** Save image annotations in one undoable transaction. */
  annotateImage(input: CanvasAnnotateImageInput, origin: CanvasOrigin, signal?: AbortSignal): Promise<CanvasCropImageResult> {
    return this.provider.annotateImage(input, origin, signal)
  }

  /** Measure the layout or add an adjacent collage under the caller’s undo origin. */
  collageImages(input: CanvasCollageInput, origin: CanvasOrigin, signal?: AbortSignal): Promise<CanvasCollageResult> {
    return this.provider.collageImages(input, origin, signal)
  }
}

function historySequence(seq: number): number {
  if (!Number.isSafeInteger(seq) || seq < 1) throw invalidOperation('Invalid canvas write sequence')
  return seq
}

function historyTarget(target: CanvasTarget): CanvasId {
  if (Object.keys(target).some(key => key !== 'canvasId')) throw invalidOperation('Unexpected canvas history parameters')
  return target.canvasId
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Internal Host provider for canvas rooms and persisted Yjs updates. */
    canvasYjs: CanvasYjsProvider
  }
}

/** Cordis provider exposing internal canvas persistence methods. */
export class CanvasYjsService extends Service implements CanvasYjsProvider {
  private readonly provider: CanvasYjsProviderService

  constructor(ctx: Context, provider: CanvasYjsProviderService) {
    super(ctx, 'canvasYjs')
    this.provider = provider
  }

  syncWorkspaces(registrations: readonly Workspace[]): readonly CanvasWorkspace[] {
    return this.provider.syncWorkspaces(registrations)
  }

  /** Creates canvas metadata and an empty Host-owned room. */
  create(input: { readonly title: string; readonly projectId?: ProjectId }): CanvasMeta {
    return this.provider.create(input)
  }

  splitText(input: CanvasSplit, origin: SplitOrigin): CanvasSplitResult {
    return this.provider.splitText(input, origin)
  }

  undoSplit(batchId: string, origin: SplitOrigin): CanvasSplitResult {
    return this.provider.undoSplit(batchId, origin)
  }

  /** Apply a directory change outside node undo history. */
  manage(input: CanvasManagement): CanvasMeta {
    return this.provider.manage(input)
  }

  /** Lists non-deleted canvas metadata. */
  list(filter?: { readonly projectId?: ProjectId }): readonly CanvasMeta[] {
    return this.provider.list(filter)
  }

  /** Reads and validates the current canvas projection. */
  read(id: CanvasId): CanvasSnapshot {
    return this.provider.read(id)
  }

  /** Reads persisted metadata for one canvas. */
  get(id: CanvasId): CanvasMeta {
    return this.provider.get(id)
  }

  /** Atomically binds a Session unless the canvas already has one. */
  bindSession(id: CanvasId, sessionId: SessionId): SessionId {
    return this.provider.bindSession(id, sessionId)
  }

  /** Looks up a live canvas by its main Session. */
  canvasForSession(sessionId: SessionId): CanvasId | undefined {
    return this.provider.canvasForSession(sessionId)
  }

  /** Lists live canvases changed by a Session's Agent calls, in creation order. */
  canvasesChangedBy(sessionId: SessionId): readonly CanvasId[] {
    return this.provider.canvasesChangedBy(sessionId)
  }

  undo(id: CanvasId, scope: UndoScope): void {
    this.provider.undo(id, scope)
  }

  redo(id: CanvasId, scope: UndoScope): void {
    this.provider.redo(id, scope)
  }

  redoAgentCall(id: CanvasId, callId: AgentCallId, seq?: number): AgentUndoStatus {
    return this.provider.redoAgentCall(id, callId, seq)
  }

  /** Reports the current authorization state for one Agent call. */
  canUndoAgentCall(id: CanvasId, callId: AgentCallId, seq?: number): AgentUndoStatus {
    return this.provider.canUndoAgentCall(id, callId, seq)
  }

  /** Applies the undo item authorized for one Agent call. */
  undoAgentCall(id: CanvasId, callId: AgentCallId, seq?: number): AgentUndoStatus {
    return this.provider.undoAgentCall(id, callId, seq)
  }

  /** Returns a stable fingerprint of the current canvas content. */
  fingerprint(id: CanvasId): string {
    return this.provider.fingerprint(id)
  }

  /** Returns persisted changes after a sequence, excluding an optional origin. */
  describeChanges(id: CanvasId, sinceSeq: number, options?: ChangeOptions): readonly CanvasChange[] {
    return this.provider.describeChanges(id, sinceSeq, options)
  }

  /** Returns a full state or differential update and its durable sequence. */
  snapshot(id: CanvasId, stateVector?: Uint8Array): { readonly seq: number; readonly update: Uint8Array } {
    return this.provider.snapshot(id, stateVector)
  }

  /** Wait for the next durable update. */
  nextDelta(id: CanvasId, cursor: number, signal: AbortSignal): Promise<CanvasDelta | null> {
    return this.provider.nextDelta(id, cursor, signal)
  }

  /** Persists a validated Host transaction before publishing it to the room. */
  transact(id: CanvasId, origin: CanvasOrigin, writes: readonly CanvasWrite[]): number {
    return this.provider.transact(id, origin, writes)
  }

  /** Inserts a reviewed plan through the Host-owned Yjs provider. */
  insertPlan(id: CanvasId, input: InsertPlanInput, origin: PlanOrigin): InsertPlanResult {
    return this.provider.insertPlan(id, input, origin)
  }

  /** Non-destructively crops a canvas image node through the shared Host derivation service. */
  cropImage(input: CanvasCropImageInput, origin: CanvasOrigin, signal?: AbortSignal): Promise<CanvasCropImageResult> {
    return this.provider.cropImage(input, origin, signal)
  }

  /** Save image annotations in one undoable transaction. */
  annotateImage(input: CanvasAnnotateImageInput, origin: CanvasOrigin, signal?: AbortSignal): Promise<CanvasCropImageResult> {
    return this.provider.annotateImage(input, origin, signal)
  }

  /** Measure the layout or add an adjacent collage under the caller’s undo origin. */
  collageImages(input: CanvasCollageInput, origin: CanvasOrigin, signal?: AbortSignal): Promise<CanvasCollageResult> {
    return this.provider.collageImages(input, origin, signal)
  }

  /** Writes a compacted snapshot and removes update rows covered by it. */
  compact(id: CanvasId): void {
    this.provider.compact(id)
  }
}

/** SQLite-backed room collection, also usable with a temporary database in tests. */
export class CanvasYjsProviderService implements CanvasYjsProvider {
  /** Only writes changing upload references require the media plugin. */
  mediaStore: MediaStore | undefined
  /** Non-destructive image edits use the shared Host media derivation service. */
  mediaDerive: MediaDerive | undefined
  readonly #database: HuaDb
  readonly #config: Config
  readonly #steps = new WeakMap<Y.UndoManager['undoStack'][number], HistoryStep>()
  readonly #rooms = new Map<CanvasId, CanvasRoom>()
  readonly #warn: (error: unknown) => void

  constructor(
    database: HuaDb, config: Config, warn: (error: unknown) => void = () => {},
    private readonly checkMembership?: (canvasId: CanvasId, nodeIds: ReadonlySet<NodeId>) => void,
  ) {
    this.#database = database
    this.#config = config
    this.#warn = warn
  }

  syncWorkspaces(registrations: readonly Workspace[]): readonly CanvasWorkspace[] {
    const { workspaces, updates } = syncWorkspaces(this.#database, registrations, this.#rooms)
    for (const { id, update, seq, timestamp } of updates) {
      const room = this.#rooms.get(id)
      if (!room) continue
      Y.applyUpdate(room.doc, update, 'workspace-migration')
      this.publishUpdate(id, room, seq, timestamp)
    }
    return workspaces
  }

  /** Creates canvas metadata and an empty Host-owned room. */
  create(input: { readonly title: string; readonly projectId?: ProjectId }): CanvasMeta {
    return this.createEntry(input)
  }

  splitText(input: CanvasSplit, origin: SplitOrigin): CanvasSplitResult {
    return this.batch(input, origin)
  }

  undoSplit(batchId: string, origin: SplitOrigin): CanvasSplitResult {
    return this.batch(batchId, origin)
  }

  private batch(input: CanvasSplit | string, origin: SplitOrigin): CanvasSplitResult {
    const publish: Array<() => void> = []
    const timestamp = Date.now()
    const files = new SplitFiles()
    let result: CanvasSplitResult
    try {
      result = this.#database.transaction(db => {
        const writer = {
          get: (id: CanvasId) => this.get(id),
          read: (id: CanvasId) => this.read(id),
          remove: (id: CanvasId) => {
            db.run('UPDATE canvases SET deleted_at=?, updated_at=? WHERE id=?', [timestamp, timestamp, id])
            publish.push(() => { this.closeRoom(id) })
          },
          write: (id: CanvasId, part: CanvasSplit['parts'][number], nodeId?: NodeId) => {
            const title = checkedTitle(part.title)
            const data = { nodeType: 'text', title, text: part.text } as const
            const room = nodeId && this.getRoom(id)
            const before = room ? readSnapshot(id, room) : { id, seq: 0, nodes: [], edges: [] }
            const { writes, created } = stageOperations(before, [nodeId
              ? { op: 'update_node', nodeId, patch: data }
              : { op: 'add_node', tempId: 'text', node: data }], origin)
            if (room) db.run('UPDATE canvases SET title=? WHERE id=?', [title, id])
            else {
              if (typeof input === 'string') throw invalidOperation('撤销缺少原文节点')
              db.run('INSERT INTO canvases (id,title,project_id,created_at,updated_at) VALUES (?,?,?,?,?)',
                [id, title, input.projectId, timestamp, timestamp])
            }
            const doc = room ? cloneDocument(room.doc) : createDocument()
            try {
              const vector = Y.encodeStateVector(doc)
              const seq = before.seq + 1
              const changes = deriveChanges(before, writes, seq, origin)
              doc.transact(() => {
                applyWrites(doc, writes)
                recordNodeAttributions(doc, changes, seq, origin, timestamp)
              }, origin)
              const target = nodeId ?? created.text
              const node = readDocument(doc).nodes.find(item => item.id === target)
              if (!node) throw invalidOperation('未能定位拆分节点')
              const update = Y.encodeStateAsUpdate(doc, vector)
              appendUpdate(db, id, seq, timestamp, update, origin, changes)
              if (room) publish.push(() => {
                supersedeOverlappingCalls(room, origin, changes)
                Y.applyUpdate(room.doc, update, origin)
                recordWrites(room.writeVersions, changes)
                this.publishUpdate(id, room, seq, timestamp)
              })
              return { nodeId: node.id, frame: JSON.stringify(node.frame) }
            } finally {
              doc.destroy()
            }
          },
        }
        return typeof input === 'string' ? undoSplit(db, writer, input, origin) : split(db, writer, input, origin, files)
      })
    } catch (error) {
      try {
        files.rollback()
      } catch (cleanupError) {
        this.#warn(cleanupError)
      }
      if (error instanceof CanvasError) throw error
      throw storageError('画布拆分未能保存，请核对来源和批次', error)
    }
    for (const apply of publish) apply()
    return result
  }

  private closeRoom(id: CanvasId): void {
    this.#rooms.get(id)?.doc.destroy()
    this.#rooms.delete(id)
    for (const wake of this.#readers.get(id) ?? []) wake()
  }

  /** A copy has independent node identities, history and session binding. */
  manage({ action, canvasId, title }: CanvasManagement): CanvasMeta {
    const meta = this.get(canvasId)
    const updatedAt = Date.now()
    if (action === 'delete') {
      if (meta.title !== title) throw invalidOperation('Confirm the current canvas title before deletion')
      const room = this.getRoom(canvasId)
      this.#database.transaction(db => {
        db.run('UPDATE canvases SET deleted_at = ?, updated_at = ? WHERE id = ?', [updatedAt, updatedAt, canvasId])
        this.syncMedia(db, canvasId, readSnapshot(canvasId, room).nodes, [])
      })
      this.closeRoom(canvasId)
      return meta
    }
    if (action === 'duplicate') {
      return this.createEntry({ title, ...(meta.projectId && { projectId: meta.projectId }) }, this.read(canvasId))
    }
    const name = checkedTitle(title)
    this.#database.transaction(db => db.run('UPDATE canvases SET title = ?, updated_at = ? WHERE id = ?', [name, updatedAt, canvasId]))
    return { ...meta, title: name, updatedAt }
  }

  private createEntry(input: { readonly title: string; readonly projectId?: ProjectId }, source?: CanvasSnapshot): CanvasMeta {
    const title = checkedTitle(input.title)
    const doc = createDocument()
    const projectId = input.projectId
    const id = newCanvasId()
    const timestamp = Date.now()
    try {
      if (source) copyGraph(doc, source)
      this.#database.transaction(session => {
        session.run(
          'INSERT INTO canvases (id, title, project_id, session_id, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?)',
          [id, title, projectId ?? null, timestamp, timestamp],
        )
        if (source) {
          session.run('INSERT INTO canvas_snapshots (canvas_id, state, state_vector, last_seq, created_at) VALUES (?, ?, ?, 0, ?)',
            [id, Y.encodeStateAsUpdate(doc), Y.encodeStateVector(doc), timestamp])
          this.syncMedia(session, id, [], readDocument(doc).nodes)
        }
      })
    } catch (error) {
      doc.destroy()
      throw storageError('Canvas metadata could not be created', error)
    }
    this.#rooms.set(id, createRoom(doc, 0, timestamp))
    return { id, title, ...(projectId === undefined ? {} : { projectId }), createdAt: timestamp, updatedAt: timestamp }
  }

  /** Lists non-deleted canvas metadata, optionally filtered by project. */
  list(filter: { readonly projectId?: ProjectId } = {}): readonly CanvasMeta[] {
    return canvasRows(this.#database, filter.projectId).map(readCanvasRow)
  }

  /** Reads the current validated room projection. */
  read(id: CanvasId): CanvasSnapshot {
    return readSnapshot(id, this.getRoom(id))
  }

  /** Resolve the filename of the referenced version even when a different version is selected. */
  uploadDetails(ownerId: string, mediaId: MediaObjectId) {
    const [id, nodeId, suffix] = ownerId.split(':')
    const canvasId = CanvasIdSchema.parse(id)
    if (!nodeId || (suffix && !/^v\d+$/.test(suffix))) return { canvasId }
    let room: CanvasRoom
    try {
      room = this.getRoom(canvasId)
    } catch (error) {
      if (error instanceof CanvasError && error.code === 'HUA_CANVAS_NOT_FOUND') return
      throw error
    }
    const node = room.doc.getMap('nodes').get(nodeId)
    if (!node) return
    const { data } = readNode(nodeId, node, room.doc.getMap('nodeFrames').get(nodeId))
    if (data.nodeType !== 'local_upload' || !data.media) return
    const versions = data.uploadHistory?.versions ?? [data.media]
    const upload = versions[suffix ? Number(suffix.slice(1)) - 1 : 0]
    if (upload?.mediaObjectId !== mediaId) return
    return { canvasId, ...(upload.name && { title: upload.name }) }
  }

  /** Reads persisted metadata for one canvas. */
  get(id: CanvasId): CanvasMeta {
    try {
      const row = this.#database.read(session => session.get(
        'SELECT id, title, project_id, session_id, created_at, updated_at FROM canvases WHERE id = ? AND deleted_at IS NULL', [id],
      ))
      if (row === undefined) throw new CanvasError('Canvas was not found', 'HUA_CANVAS_NOT_FOUND')
      return readCanvasRow(row)
    } catch (error) {
      if (error instanceof CanvasError) throw error
      throw storageError('Canvas metadata could not be read', error)
    }
  }

  /** Looks up a live canvas by its main Session. */
  canvasForSession(sessionId: SessionId): CanvasId | undefined {
    try {
      const row = this.#database.read(session => session.get(
        'SELECT id FROM canvases WHERE session_id = ? AND deleted_at IS NULL', [sessionId],
      ))
      return row === undefined ? undefined : CanvasIdSchema.parse(row.id)
    } catch (error) {
      throw storageError('Canvas Session binding could not be resolved', error)
    }
  }

  canvasesChangedBy(sessionId: SessionId): readonly CanvasId[] {
    try {
      return this.#database.read(session => session.all(`SELECT id FROM canvases WHERE deleted_at IS NULL
        AND id IN (SELECT canvas_id FROM canvas_agent_calls WHERE session_id = ?) ORDER BY created_at, rowid`, [sessionId]))
        .map(row => CanvasIdSchema.parse(row.id))
    } catch (error) {
      throw storageError('Canvases changed by a Session could not be listed', error)
    }
  }

  /** Returns a stable fingerprint of the current canvas content. */
  fingerprint(id: CanvasId): string {
    const snapshot = this.read(id)
    return fingerprintSnapshot(snapshot)
  }

  /** Inserts or recompiles a reviewed plan without starting generation. */
  insertPlan(id: CanvasId, input: InsertPlanInput, origin: PlanOrigin): InsertPlanResult {
    const owner = this.get(id)
    const room = this.getRoom(id)
    const graph = validatePlanInput(owner, id, input, origin, this.fingerprint(id))
    const before = this.read(id)
    const projected = projectPlan(graph, before.nodes, before.edges, [...room.plan.values()])
    const currentNodes = new Map(before.nodes.map(node => [node.id, node]))
    const currentEdges = new Map(before.edges.map(edge => [edge.id, edge]))
    const writes: CanvasWrite[] = []
    const placement = placePlan(before, projected, input.section, origin)
    for (const nodeId of placement.removed) writes.push({ kind: 'remove_node', nodeId })
    for (const node of placement.nodes.values()) {
      if (!isDeepStrictEqual(currentNodes.get(node.id), node)) writes.push({ kind: 'write_node', node })
    }
    for (const edge of projected.edges) {
      if (!isDeepStrictEqual(currentEdges.get(edge.id), edge)) writes.push({ kind: 'write_edge', edge })
    }
    for (const edge of before.edges) if (!projected.edges.some(candidate => candidate.id === edge.id)) writes.push({ kind: 'remove_edge', edgeId: edge.id })
    const seq = writes.length ? this.commitWrites(id, origin, writes, projected.changes) : before.seq
    if (seq === before.seq && projected.changes.length) {
      // A new fingerprint alone does not create a Yjs update.
      try {
        this.#database.transaction(session => { persistPlanChanges(session, id, projected.changes) })
      } catch (error) {
        throw storageError('Canvas plan projection could not be persisted', error)
      }
      applyPlanChanges(room, projected.changes)
    }
    return planResult(id, seq, projected, placement.sectionNodeId)
  }

  /** Returns persisted changes after a sequence, excluding an optional origin. */
  describeChanges(id: CanvasId, sinceSeq: number, options: ChangeOptions = {}): readonly CanvasChange[] {
    if (!Number.isSafeInteger(sinceSeq) || sinceSeq < 0) {
      throw new CanvasError('Canvas change cursor is invalid', 'HUA_CANVAS_SYNC_INVALID')
    }
    const room = this.getRoom(id)
    if (sinceSeq > room.seq) {
      throw new CanvasError('Canvas change cursor is ahead of the current sequence', 'HUA_CANVAS_SYNC_INVALID')
    }
    try {
      const rows = this.#database.read(session => {
        const snapshot = session.get('SELECT last_seq FROM canvas_snapshots WHERE canvas_id = ?', [id])
        const lastSnapshotSeq = snapshot === undefined ? 0 : readInteger(snapshot.last_seq, 'snapshot sequence')
        if (sinceSeq < lastSnapshotSeq) {
          throw new CanvasError('Canvas change history was compacted before this cursor', 'HUA_CANVAS_CHANGE_CURSOR_EXPIRED')
        }
        return session.all('SELECT seq, changes_json FROM canvas_updates WHERE canvas_id = ? AND seq > ? ORDER BY seq', [id, sinceSeq])
      })
      const changes: CanvasChange[] = []
      for (const row of rows) {
        const parsed = parseStoredChanges(row.changes_json)
        if (parsed.length === 0) {
          throw new CanvasError('Canvas change history is unavailable for this cursor', 'HUA_CANVAS_CHANGE_HISTORY_UNAVAILABLE')
        }
        for (const change of parsed) {
          if (options.excludeOrigin !== undefined && change.origin.author === options.excludeOrigin) continue
          changes.push(change)
        }
      }
      return changes
    } catch (error) {
      if (error instanceof CanvasError) throw error
      throw storageError('Canvas change history could not be read', error)
    }
  }

  /** Returns the status of a live Agent undo group or its durable expired state. */
  canUndoAgentCall(id: CanvasId, callId: AgentCallId, seq?: number): AgentUndoStatus {
    const history = this.agentHistory(id, callId, seq)
    return typeof history === 'string' ? history : history.status
  }

  private agentHistory(id: CanvasId, callId: AgentCallId, seq?: number): AgentHistory | 'unknown-call' | 'history-cleared' {
    this.get(id)
    const room = this.getRoom(id)
    if (seq !== undefined) {
      const history = room.receipts.get(seq)
      if (history) return history.origin.callId === callId ? history : 'unknown-call'
      if (seq > room.restoredSeq || seq < 1) return 'unknown-call'
    }
    try {
      const rows = this.#database.read(db => db.all(
        'SELECT session_id FROM canvas_agent_calls WHERE canvas_id = ? AND call_id = ? LIMIT 2', [id, callId],
      ))
      const [record] = rows
      if (!record) return 'unknown-call'
      // Compaction can remove old receipts. Never match a replayed card to a newer live group.
      if (seq !== undefined) return 'history-cleared'
      if (rows.length !== 1) return 'unknown-call'
      return room.calls.get(JSON.stringify([record.session_id, callId])) ?? 'history-cleared'
    } catch (error) {
      throw storageError('Canvas Agent undo history could not be read', error)
    }
  }

  undo(id: CanvasId, scope: UndoScope): void {
    this.applyHistory(id, scope, 'undo')
  }

  redo(id: CanvasId, scope: UndoScope): void {
    this.applyHistory(id, scope, 'redo')
  }

  undoAgentCall(id: CanvasId, callId: AgentCallId, seq?: number): AgentUndoStatus {
    return this.applyAgentHistory(id, this.agentHistory(id, callId, seq), 'undo')
  }

  redoAgentCall(id: CanvasId, callId: AgentCallId, seq?: number): AgentUndoStatus {
    return this.applyAgentHistory(id, this.agentHistory(id, callId, seq), 'redo')
  }

  private applyHistory(id: CanvasId, scope: UndoScope, action: 'undo' | 'redo'): void {
    if (scope.author === 'agent') {
      this.get(id)
      const history = this.getRoom(id).calls.get(JSON.stringify([scope.sessionId, scope.callId]))
      if (history) this.applyAgentHistory(id, history, action)
      return
    }
    const room = this.getRoom(id)
    const manager = scope.author === 'plan' ? room.plans.get(scope.planRunId)?.manager : room.clients.get(scope.clientId)
    if (!manager) return
    if (scope.author === 'plan') {
      this.commitHistory(id, room, scope, manager, action)
      return
    }
    const stack = action === 'undo' ? manager.undoStack : manager.redoStack
    // Graph dependencies throw before the pop so a later retry sees the same gesture.
    while (stack.length && !this.commitHistory(id, room, scope, manager, action)) {
      stack.pop()
    }
  }

  private applyAgentHistory(id: CanvasId, history: AgentHistory | 'unknown-call' | 'history-cleared', action: 'undo' | 'redo'): AgentUndoStatus {
    if (typeof history === 'string') return history
    if (history.status !== (action === 'undo' ? 'available' : 'already-undone')) return history.status
    if (!history.manager) return 'history-cleared'
    const room = this.getRoom(id)
    if (!this.commitHistory(id, room, history.origin, history.manager, action)) {
      supersede(history)
      return 'superseded'
    }
    history.status = action === 'undo' ? 'already-undone' : 'available'
    return action === 'undo' ? 'undone' : 'available'
  }

  private validateMembership(id: CanvasId, before: readonly CanvasNode[], after: readonly CanvasNode[]): void {
    const affected = membershipChanges(before, after)
    if (affected.size) this.checkMembership?.(id, affected)
  }

  private commitHistory(id: CanvasId, room: CanvasRoom, origin: UndoScope, manager: Y.UndoManager, action: 'undo' | 'redo'): boolean {
    const stack = action === 'undo' ? manager.undoStack : manager.redoStack
    const inverse = action === 'undo' ? manager.redoStack : manager.undoStack
    const items = origin.author === 'person' ? stack.slice(-1) : stack.toReversed()
    if (!items.length) return false
    const steps = items.map(item => this.#steps.get(item)).filter(step => step !== undefined)
    if (steps.length !== items.length) return false
    const before = readDocument(room.doc)
    const preview = previewHistory(before, room.writeVersions, steps, action)
    if (!preview) return false
    const planChanges = previewPlanHistory(room.plan, steps, action)
    if (!planChanges) return false
    this.validateMembership(id, before.nodes, preview.nodes)
    const beforeVector = Y.encodeStateVector(room.doc)
    const seq = room.seq + 1
    const timestamp = Date.now()
    try {
      for (const step of steps) {
        const popped = manager[action]()
        const opposite = inverse.at(-1)
        if (!popped || !opposite || this.#steps.get(popped) !== step) throw invalidOperation('Canvas history no longer matches the recorded edit')
        this.#steps.set(opposite, step)
      }
      const after = readDocument(room.doc)
      const update = Y.encodeStateAsUpdate(room.doc, beforeVector)
      const changes: CanvasChange[] = [{ seq, origin, kind: 'field_changed', field: action,
        summary: action === 'undo' ? 'Changes reverted' : 'Changes restored' }]
      this.persistUpdate(id, seq, timestamp, update, origin, changes, planChanges, before.nodes, after.nodes)
    } catch (error) {
      // Reopen from the durable log so aborted Yjs clocks cannot reach readers.
      this.#rooms.delete(id)
      room.doc.destroy()
      throw storageError(`Canvas ${action} could not be persisted`, error)
    }
    applyPlanChanges(room, planChanges)
    room.writeVersions = preview.versions
    supersedeOverlappingCalls(room, origin, steps.flatMap(step => step.changes))
    this.publishUpdate(id, room, seq, timestamp)
    return true
  }

  /** Atomically stores the first Session identity associated with a canvas. */
  bindSession(id: CanvasId, sessionId: SessionId): SessionId {
    try {
      return this.#database.transaction(session => {
        const row = session.get('SELECT session_id FROM canvases WHERE id = ? AND deleted_at IS NULL', [id])
        if (row === undefined) throw new CanvasError('Canvas was not found', 'HUA_CANVAS_NOT_FOUND')
        if (typeof row.session_id === 'string') return SessionId(row.session_id)
        session.run('UPDATE canvases SET session_id = ?, updated_at = ? WHERE id = ? AND session_id IS NULL', [
          sessionId, Date.now(), id,
        ])
        const bound = session.get('SELECT session_id FROM canvases WHERE id = ? AND deleted_at IS NULL', [id])
        if (typeof bound?.session_id !== 'string') {
          throw new CanvasError('Canvas Session binding could not be read', 'HUA_CANVAS_STORAGE_FAILED')
        }
        return SessionId(bound.session_id)
      })
    } catch (error) {
      if (error instanceof CanvasError) throw error
      throw storageError('Canvas Session binding could not be stored', error)
    }
  }

  /** Returns a Yjs full-state or differential update and its durable sequence. */
  snapshot(id: CanvasId, stateVector?: Uint8Array): { readonly seq: number; readonly update: Uint8Array } {
    const room = this.getRoom(id)
    try {
      return { seq: room.seq, update: Y.encodeStateAsUpdate(room.doc, stateVector) }
    } catch (error) {
      throw new CanvasError('Canvas state vector is invalid', 'HUA_CANVAS_SYNC_INVALID', { cause: error })
    }
  }

  readonly #readers = new Map<CanvasId, Set<() => void>>()

  /** Wait without buffering mutations and replay from SQLite in commit order. */
  async nextDelta(id: CanvasId, cursor: number, signal: AbortSignal): Promise<CanvasDelta | null> {
    signal.throwIfAborted()
    if (this.getRoom(id).seq === cursor) {
      const readers = this.#readers.get(id) ?? new Set<() => void>()
      this.#readers.set(id, readers)
      const { promise, resolve } = Promise.withResolvers<void>()
      const wake = () => { resolve() }
      readers.add(wake)
      signal.addEventListener('abort', wake, { once: true })
      try {
        await promise
        signal.throwIfAborted()
      } finally {
        signal.removeEventListener('abort', wake)
        readers.delete(wake)
        if (!readers.size) this.#readers.delete(id)
      }
    }
    const seq = cursor + 1
    const row = this.#database.read(db => db.get('SELECT "update", origin_json FROM canvas_updates WHERE canvas_id = ? AND seq = ?', [id, seq]))
    if (!row) return null
    return { seq, update: readBlob(row.update, 'update'), origin: parseStoredOrigin(row.origin_json) }
  }

  /** Validates and atomically persists a Host transaction before publishing it to the room. */
  transact(id: CanvasId, origin: CanvasOrigin, writes: readonly CanvasWrite[]): number {
    return this.commitWrites(id, origin, writes)
  }

  /** Non-destructively crops an image generation or image upload node in one undoable transaction. */
  cropImage(input: CanvasCropImageInput, origin: CanvasOrigin, signal?: AbortSignal): Promise<CanvasCropImageResult> {
    return editCanvasNodeImage(this, this.mediaDerive, 'crop', input, origin, signal)
  }

  /** Save image annotations in one undoable transaction. */
  annotateImage(input: CanvasAnnotateImageInput, origin: CanvasOrigin, signal?: AbortSignal): Promise<CanvasCropImageResult> {
    return editCanvasNodeImage(this, this.mediaDerive, 'annotate', input, origin, signal)
  }

  /** Measure the layout or add an adjacent collage under the caller’s undo origin. */
  collageImages(input: CanvasCollageInput, origin: CanvasOrigin, signal?: AbortSignal): Promise<CanvasCollageResult> {
    return collageCanvasImages(this, this.mediaDerive, input, origin, signal)
  }

  private commitWrites(id: CanvasId, origin: CanvasOrigin, writes: readonly CanvasWrite[], projection?: readonly PlanChange[]): number {
    const canonicalOrigin = normalizeOrigin(origin)
    if (canonicalOrigin === null) {
      throw new CanvasError('Canvas update origin is invalid', 'HUA_CANVAS_OP_INVALID')
    }
    const room = this.getRoom(id)
    const nextDoc = cloneDocument(room.doc)
    const beforeVector = Y.encodeStateVector(nextDoc)
    // State-vector diffs can include earlier deletions even when this transaction is a no-op.
    const transaction = { emittedUpdate: false }
    const before = readSnapshot(id, room)
    let after: CanvasSnapshot
    nextDoc.once('update', () => { transaction.emittedUpdate = true })
    try {
      nextDoc.transact(() => { applyWrites(nextDoc, writes) }, canonicalOrigin)
      after = readSnapshot(id, { ...room, doc: nextDoc })
      this.validateMembership(id, before.nodes, after.nodes)
    } catch (error) {
      nextDoc.destroy()
      if (error instanceof CanvasError) throw error
      throw new CanvasError('Canvas update is invalid', 'HUA_CANVAS_OP_INVALID', { cause: error })
    }

    if (!transaction.emittedUpdate) {
      nextDoc.destroy()
      return room.seq
    }
    const seq = room.seq + 1
    const changes = deriveChanges(before, writes, seq, canonicalOrigin)
    const planChanges = projection ?? planChangesForWrites(room.plan, changes, before, after)
    const timestamp = Date.now()
    nextDoc.transact(() => { recordNodeAttributions(nextDoc, changes, seq, canonicalOrigin, timestamp) }, canonicalOrigin)
    const update = Y.encodeStateAsUpdate(nextDoc, beforeVector)
    try {
      this.persistUpdate(id, seq, timestamp, update, canonicalOrigin, changes, planChanges, before.nodes, after.nodes)
    } catch (error) {
      nextDoc.destroy()
      throw new CanvasError('Canvas update could not be persisted', 'HUA_CANVAS_STORAGE_FAILED', { cause: error })
    }

    const agent = canonicalOrigin.author === 'agent' ? canonicalOrigin : null
    supersedeOverlappingCalls(room, canonicalOrigin, changes)
    let manager: Y.UndoManager | undefined
    let token: CanvasOrigin = canonicalOrigin
    if (agent) {
      const key = JSON.stringify([agent.sessionId, agent.callId])
      let existing = room.calls.get(key)
      if (!existing) {
        manager = new Y.UndoManager(room.doc, { trackedOrigins: new Set([agent]), captureTimeout: 0 })
        existing = { origin: agent, changes: [...changes], manager, status: 'available' }
        room.calls.set(key, existing)
      } else if (existing.manager) {
        manager = existing.manager
        existing.status = 'available'
        token = existing.origin
        existing.changes.push(...changes)
      }
      room.receipts.set(seq, existing)
    } else if (canonicalOrigin.author === 'plan') {
      const existing = room.plans.get(canonicalOrigin.planRunId)
      if (existing) {
        manager = existing.manager
        token = existing.origin
      } else {
        manager = new Y.UndoManager(room.doc, { trackedOrigins: new Set([canonicalOrigin]), captureTimeout: 0 })
        room.plans.set(canonicalOrigin.planRunId, { origin: canonicalOrigin, manager })
      }
    } else if (canonicalOrigin.author === 'person') {
      const { clientId } = canonicalOrigin
      manager = room.clients.get(clientId)
      if (!manager) {
        const { captureTimeout } = this.#config
        manager = new Y.UndoManager(room.doc, {
          trackedOrigins: new Set([clientId]), ...(captureTimeout === undefined ? {} : { captureTimeout }),
        })
        room.clients.set(clientId, manager)
      }
      const edit = changes.length === 1 ? changes[0] : undefined
      const previous = room.lastTextEdit
      if (edit?.kind === 'field_changed' && (edit.field === 'text' || edit.field === 'prompt')) {
        if (previous?.seq !== room.seq || previous.origin.author !== 'person' || previous.origin.clientId !== clientId ||
            previous.nodeId !== edit.nodeId || previous.field !== edit.field) manager.stopCapturing()
        room.lastTextEdit = edit
      } else {
        manager.stopCapturing()
      }
    }
    Y.applyUpdate(room.doc, update, canonicalOrigin.author === 'person' ? canonicalOrigin.clientId : token)
    applyPlanChanges(room, planChanges)
    const previousVersions = recordWrites(room.writeVersions, changes)
    const item = manager?.undoStack.at(-1)
    if (item) this.#steps.set(item, captureStep(changes, previousVersions, before, after, planChanges, this.#steps.get(item)))
    nextDoc.destroy()
    this.publishUpdate(id, room, seq, timestamp)
    return seq
  }

  private persistUpdate(id: CanvasId, seq: number, timestamp: number, update: Uint8Array, origin: CanvasOrigin, changes: readonly CanvasChange[], planChanges: readonly PlanChange[], before: readonly CanvasNode[], after: readonly CanvasNode[]): void {
    this.#database.transaction(session => {
      appendUpdate(session, id, seq, timestamp, update, origin, changes)
      persistPlanChanges(session, id, planChanges)
      this.syncMedia(session, id, before, after)
    })
  }

  private syncMedia(session: SqliteSession, id: CanvasId, before: readonly CanvasNode[], after: readonly CanvasNode[]): void {
    const prior = nodeMedia(before, !!this.mediaStore)
    const next = nodeMedia(after, !!this.mediaStore)
    for (const key of new Set([...prior.keys(), ...next.keys()])) {
      const oldRef = prior.get(key)
      const newRef = next.get(key)
      if (oldRef?.mediaObjectId === newRef?.mediaObjectId && oldRef?.uploaded === newRef?.uploaded) continue
      if (!this.mediaStore) throw invalidOperation('Canvas upload requires the media store')
      const owner = (uploaded?: true) => ({ kind: 'canvas_node', id: `${id}:${key}`, role: uploaded ? 'upload' : 'source' })
      if (oldRef) this.mediaStore.unref(oldRef.mediaObjectId, owner(oldRef.uploaded), session)
      if (newRef) this.mediaStore.restore(newRef.mediaObjectId, owner(newRef.uploaded), session)
    }
  }

  private publishUpdate(id: CanvasId, room: CanvasRoom, seq: number, timestamp: number): void {
    room.seq = seq
    room.lastActivityAt = timestamp
    for (const wake of this.#readers.get(id) ?? []) wake()
    let updateCount: number
    try {
      updateCount = this.updateCount(id)
    } catch (error) {
      this.#warn(error)
      return
    }
    if (updateCount < this.#config.snapshotUpdateThreshold) return
    try {
      this.compact(id)
    } catch (error) {
      this.#warn(error)
    }
  }

  /** Replaces the latest snapshot and removes only updates it covers. */
  compact(id: CanvasId): void {
    const room = this.getRoom(id)
    const state = Y.encodeStateAsUpdate(room.doc)
    const stateVector = Y.encodeStateVector(room.doc)
    const timestamp = Date.now()
    try {
      this.#database.transaction(session => {
        session.run(
          'INSERT INTO canvas_snapshots (canvas_id, state, state_vector, last_seq, created_at) VALUES (?, ?, ?, ?, ?) ' +
          'ON CONFLICT(canvas_id) DO UPDATE SET state = excluded.state, state_vector = excluded.state_vector, last_seq = excluded.last_seq, created_at = excluded.created_at',
          [id, state, stateVector, room.seq, timestamp],
        )
        session.run('DELETE FROM canvas_updates WHERE canvas_id = ? AND seq <= ?', [id, room.seq])
      })
    } catch (error) {
      throw new CanvasError('Canvas snapshot could not be persisted', 'HUA_CANVAS_STORAGE_FAILED', { cause: error })
    }
  }

  /** Compacts active rooms after they have been idle for the configured interval. */
  compactIdle(now = Date.now()): void {
    for (const [id, room] of this.#rooms) {
      if (room.seq === 0 || now - room.lastActivityAt < this.#config.snapshotIdleMs) continue
      try {
        this.compact(id)
      } catch (error) {
        this.#warn(error)
      }
    }
  }

  /** Destroys cached Y.Doc rooms when the provider stops. */
  dispose(): void {
    for (const readers of this.#readers.values()) for (const wake of readers) wake()
    for (const room of this.#rooms.values()) {
      room.doc.destroy()
    }
    this.#rooms.clear()
  }

  private updateCount(id: CanvasId): number {
    const row = this.#database.read(session => session.get('SELECT COUNT(*) AS count FROM canvas_updates WHERE canvas_id = ?', [id]))
    if (typeof row?.count !== 'number') throw new CanvasError('Canvas update count is invalid', 'HUA_CANVAS_STORAGE_FAILED')
    return row.count
  }

  private getRoom(id: CanvasId): CanvasRoom {
    const cached = this.#rooms.get(id)
    if (cached) return cached
    let exists: SqliteRow | undefined
    try {
      exists = this.#database.read(session => session.get('SELECT id FROM canvases WHERE id = ? AND deleted_at IS NULL', [id]))
    } catch (error) {
      throw storageError('Canvas metadata could not be read', error)
    }
    if (exists === undefined) throw new CanvasError('Canvas was not found', 'HUA_CANVAS_NOT_FOUND')

    let doc = createDocument()
    let seq = 0
    const plan = new Map<string, PlanProjectionRecord>()
    try {
      this.#database.read(session => {
        const snapshot = session.get('SELECT state, last_seq FROM canvas_snapshots WHERE canvas_id = ?', [id])
        if (snapshot !== undefined) {
          Y.applyUpdate(doc, readBlob(snapshot.state, 'snapshot state'))
          validateDocument(doc)
          seq = readInteger(snapshot.last_seq, 'snapshot sequence')
        }
        const rows = session.all('SELECT seq, "update" AS "update", origin_json, changes_json FROM canvas_updates WHERE canvas_id = ? AND seq > ? ORDER BY seq', [id, seq])
        for (const row of rows) {
          const updateSeq = readInteger(row.seq, 'update sequence')
          if (updateSeq !== seq + 1) {
            throw new CanvasError('Canvas update log has a sequence gap', 'HUA_CANVAS_STORAGE_FAILED')
          }
          try {
            parseStoredOrigin(row.origin_json)
            if (row.changes_json !== '[]') parseStoredChanges(row.changes_json)
          } catch (error) {
            this.#warn(error)
            throw storageError('Canvas update log contains an invalid origin', error)
          }
          const candidate = cloneDocument(doc)
          try {
            Y.applyUpdate(candidate, readBlob(row.update, 'update'))
            validateDocument(candidate)
            doc.destroy()
            doc = candidate
            seq = updateSeq
          } catch (error) {
            candidate.destroy()
            this.#warn(error)
            throw storageError('Canvas update log contains an invalid Yjs update', error)
          }
        }
        const projectionRows = session.all('SELECT projection_key, node_id, document_id, input_fingerprint, projected_prompt, output_json FROM canvas_plan_projections WHERE canvas_id = ?', [id])
        for (const row of projectionRows) {
          if (typeof row.projection_key !== 'string' || typeof row.node_id !== 'string' || typeof row.document_id !== 'string' || typeof row.input_fingerprint !== 'string') {
            throw new CanvasError('Canvas plan projection is invalid', 'HUA_CANVAS_STORAGE_FAILED')
          }
          let output: PlanProjectionRecord['output']
          if (row.output_json !== null) {
            try {
              const parsed: unknown = JSON.parse(String(row.output_json))
              if (typeof parsed !== 'object' || parsed === null) throw new TypeError('Invalid output')
              const inputFingerprint = getOwnProperty(parsed, 'inputFingerprint')
              const prompt = getOwnProperty(parsed, 'prompt')
              if (typeof inputFingerprint !== 'string' || typeof prompt !== 'string') throw new TypeError('Invalid output')
              output = { inputFingerprint, prompt }
            } catch (error) {
              throw storageError('Canvas plan output projection is invalid', error)
            }
          }
          plan.set(row.projection_key, { key: row.projection_key, nodeId: NodeIdSchema.parse(row.node_id), documentId: DocumentIdSchema.parse(row.document_id), inputFingerprint: row.input_fingerprint, ...(typeof row.projected_prompt === 'string' ? { projectedPrompt: row.projected_prompt } : {}), ...(output ? { output } : {}) })
        }
      })
    } catch (error) {
      doc.destroy()
      if (error instanceof CanvasError) throw error
      throw new CanvasError('Canvas state could not be restored from SQLite', 'HUA_CANVAS_STORAGE_FAILED', { cause: error })
    }
    const room = createRoom(doc, seq, Date.now(), plan)
    this.#rooms.set(id, room)
    return room
  }
}

function appendUpdate(session: SqliteSession, id: CanvasId, seq: number, timestamp: number, update: Uint8Array, origin: CanvasOrigin, changes: readonly CanvasChange[]): void {
  session.run('INSERT INTO canvas_updates (canvas_id, seq, "update", origin_json, changes_json, created_at) VALUES (?, ?, ?, ?, ?, ?)', [
    id, seq, update, JSON.stringify(origin), JSON.stringify(changes), timestamp,
  ])
  session.run('UPDATE canvases SET updated_at = ? WHERE id = ?', [timestamp, id])
  if (origin.author === 'agent') {
    session.run('INSERT OR IGNORE INTO canvas_agent_calls (canvas_id, session_id, call_id) VALUES (?, ?, ?)', [
      id, origin.sessionId, origin.callId,
    ])
  }
}

function supersedeOverlappingCalls(room: CanvasRoom, origin: CanvasOrigin, changes: readonly CanvasChange[]): void {
  const agent = origin.author === 'agent' ? origin : null
  for (const history of room.calls.values()) {
    if (!history.manager || (history.origin.callId === agent?.callId && history.origin.sessionId === agent.sessionId)) continue
    if (changes.some(next => history.changes.some(prior => overlaps(prior, next)))) supersede(history)
  }
}

function overlaps(prior: CanvasChange, next: CanvasChange): boolean {
  if (prior.nodeId !== next.nodeId) return false
  return prior.field === undefined || next.field === undefined || prior.field === next.field
}

function supersede(history: AgentHistory): void {
  history.manager?.clear()
  history.manager?.destroy()
  history.manager = null
  history.changes.length = 0
  history.status = 'superseded'
}

function checkedTitle(title: string): string {
  const name = title.trim()
  if (!name || name.length > 200) throw invalidOperation('Canvas title must contain 1 to 200 characters')
  return name
}

function copyGraph(doc: Y.Doc, source: CanvasSnapshot): void {
  if (source.realPersonMode) doc.getMap('meta').set('realPersonMode', true)
  for (const [kind, choice] of Object.entries(source.generationDefaults ?? {})) {
    doc.getMap('meta').set('generation.' + kind, structuredClone(choice))
  }
  const ids = new Map(source.nodes.map(node => [node.id, newNodeId()]))
  const mapped = (id: NodeId) => {
    const next = ids.get(id)
    if (!next) throw invalidOperation('Missing node in canvas copy')
    return next
  }
  for (const node of source.nodes) {
    const { data, frame } = structuredClone(node)
    if (frame.parentId) frame.parentId = mapped(frame.parentId)
    if ('mediaSlots' in data) {
      for (const items of Object.values(data.mediaSlots)) {
        for (const item of items) {
          if (item.source.type === 'node_output') item.source.nodeId = mapped(item.source.nodeId)
        }
      }
    }
    writeNode(doc, { ...node, id: mapped(node.id), data, frame })
  }
  for (const edge of source.edges) {
    writeEdge(doc, { ...edge, id: newEdgeId(), source: mapped(edge.source), target: mapped(edge.target) })
  }
  validateDocument(doc)
}

function createDocument(): Y.Doc {
  const doc = new Y.Doc()
  doc.getMap('nodes')
  doc.getMap('nodeFrames')
  doc.getMap('edges')
  doc.getMap('meta')
  doc.getMap('nodeAttributions')
  return doc
}

function applyPlanChanges(room: CanvasRoom, changes: readonly PlanChange[]): void {
  for (const { key, after } of changes) {
    if (after) room.plan.set(key, after)
    else room.plan.delete(key)
  }
}

function persistPlanChanges(session: SqliteSession, id: CanvasId, changes: readonly PlanChange[]): void {
  for (const { key, after } of changes) {
    if (!after) {
      session.run('DELETE FROM canvas_plan_projections WHERE canvas_id = ? AND projection_key = ?', [id, key])
      continue
    }
    session.run(
      'INSERT OR REPLACE INTO canvas_plan_projections (canvas_id, projection_key, node_id, document_id, input_fingerprint, projected_prompt, output_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [id, key, after.nodeId, after.documentId, after.inputFingerprint, after.projectedPrompt ?? null, after.output ? JSON.stringify(after.output) : null],
    )
  }
}

function createRoom(doc: Y.Doc, seq: number, lastActivityAt: number, plan = new Map<string, PlanProjectionRecord>()): CanvasRoom {
  return { doc, seq, lastActivityAt, restoredSeq: seq, receipts: new Map(), calls: new Map(), clients: new Map(), plans: new Map(), writeVersions: new Map(), plan }
}

function cloneDocument(doc: Y.Doc): Y.Doc {
  const clone = createDocument()
  Y.applyUpdate(clone, Y.encodeStateAsUpdate(doc))
  return clone
}

function recordNodeAttributions(doc: Y.Doc, changes: readonly CanvasChange[], seq: number, origin: CanvasOrigin, timestamp: number): void {
  const attributions = doc.getMap<unknown>('nodeAttributions')
  const added = new Set<string>()
  for (const change of changes) {
    if (change.kind === 'node_added' && change.nodeId !== undefined) added.add(change.nodeId)
  }
  for (const change of changes) {
    if (change.nodeId === undefined) continue
    if (change.kind === 'node_removed') {
      attributions.delete(change.nodeId)
      continue
    }
    if (origin.author === 'person') continue
    if (change.kind !== 'node_added' && change.kind !== 'field_changed' && change.kind !== 'output_selected') continue
    // A flow appends output versions under its own origin. Keep the edit that links to the conversation.
    if (origin.author === 'plan' && change.kind === 'field_changed' && change.field === 'mediaView'
      && attributions.has(change.nodeId)) continue
    const action = added.has(change.nodeId) ? 'created' : 'modified'
    if (origin.author === 'agent') {
      attributions.set(change.nodeId, {
        author: 'agent',
        action,
        timestamp,
        seq,
        sessionId: origin.sessionId,
        callId: origin.callId,
      })
    } else {
      attributions.set(change.nodeId, {
        author: 'plan',
        action,
        timestamp,
        seq,
        planRunId: origin.planRunId,
      })
    }
  }
}

function applyWrites(doc: Y.Doc, writes: readonly CanvasWrite[]): void {
  for (const write of writes) {
    switch (write.kind) {
      case 'real_person_mode': {
        const meta = doc.getMap('meta')
        if (!write.enabled) meta.delete('realPersonMode')
        else if (!meta.has('realPersonMode')) meta.set('realPersonMode', true)
        break
      }
      case 'generation_default': {
        const meta = doc.getMap('meta')
        const key = 'generation.' + write.media
        if (write.choice === null) meta.delete(key)
        else if (!isDeepStrictEqual(meta.get(key), write.choice)) meta.set(key, write.choice)
        break
      }
      case 'write_node':
        writeNode(doc, write.node)
        break
      case 'remove_node':
        writeNode(doc, write.nodeId)
        break
      case 'write_edge':
        writeEdge(doc, write.edge)
        break
      case 'remove_edge':
        writeEdge(doc, write.edgeId)
        break
    }
  }
}

function writeNode(doc: Y.Doc, nodeOrId: CanvasNode | NodeId): void {
  const nodes = doc.getMap<Y.Map<unknown>>('nodes')
  const frames = doc.getMap<Y.Map<unknown>>('nodeFrames')
  if (typeof nodeOrId === 'string') {
    nodes.delete(nodeOrId)
    frames.delete(nodeOrId)
    return
  }
  const parsed = CanvasNodeSchema.parse(nodeOrId)
  const node = parsed
  const existing = nodes.get(node.id)
  const stored = existing ?? new Y.Map<unknown>()
  if (existing !== undefined &&
      (stored.get('createdBy') !== node.createdBy || getStoredNodeType(stored) !== node.data.nodeType)) {
    throw new CanvasError('Canvas node identity fields cannot be changed', 'HUA_CANVAS_OP_INVALID')
  }
  const previousData = existing?.get('data')
  const storedData = previousData instanceof Y.Map ? previousData : new Y.Map<unknown>()
  if (existing === undefined) {
    stored.set('id', node.id)
    stored.set('createdBy', node.createdBy)
    stored.set('data', storedData)
    nodes.set(node.id, stored)
  } else if (previousData !== storedData) {
    stored.set('data', storedData)
  }
  writeNodeData(storedData, node.data)

  const existingFrame = frames.get(node.id)
  const frame = existingFrame ?? new Y.Map<unknown>()
  if (!existingFrame || !jsonEqual(frame.get('position'), node.frame.position)) frame.set('position', node.frame.position)
  if (node.frame.size === undefined) frame.delete('size')
  else if (!existingFrame || !jsonEqual(frame.get('size'), node.frame.size)) frame.set('size', node.frame.size)
  if (node.frame.parentId === undefined) frame.delete('parentId')
  else if (!existingFrame || frame.get('parentId') !== node.frame.parentId) frame.set('parentId', node.frame.parentId)
  if (existingFrame === undefined) frames.set(node.id, frame)
}

function writeNodeData(stored: Y.Map<unknown>, data: CanvasNode['data']): void {
  for (const field of Array.from(stored.keys())) {
    if (!(field in data)) stored.delete(field)
  }
  for (const [field, value] of Object.entries(data)) {
    if ((field === 'prompt' || field === 'text') && typeof value === 'string') {
      const existing = stored.get(field)
      const text = existing instanceof Y.Text ? existing : new Y.Text()
      if (existing !== text) stored.set(field, text)
      if (text.toJSON() !== value) {
        if (text.length > 0) text.delete(0, text.length)
        if (value.length > 0) text.insert(0, value)
      }
    } else if (!jsonEqual(stored.get(field), value)) {
      stored.set(field, value)
    }
  }
}

function writeEdge(doc: Y.Doc, edgeOrId: CanvasEdge | CanvasEdge['id']): void {
  if (typeof edgeOrId === 'string') {
    doc.getMap('edges').delete(edgeOrId)
    return
  }
  const edge = CanvasEdgeSchema.parse(edgeOrId)
  const stored = new Y.Map<unknown>()
  for (const [field, value] of Object.entries(edge)) stored.set(field, value)
  doc.getMap('edges').set(edge.id, stored)
}

function isYMap(value: unknown): value is Y.Map<unknown> {
  return value instanceof Y.Map
}

function getStoredNodeType(node: Y.Map<unknown>): unknown {
  const data = node.get('data')
  return isYMap(data) ? data.get('nodeType') : undefined
}

// A direct attachment can outlive its original asset or upload node. Graph inputs follow their source node.
function nodeMedia(nodes: readonly CanvasNode[], includeGenerationMedia: boolean) {
  const references = new Map<string, { mediaObjectId: MediaObjectId; uploaded?: true | undefined }>()
  for (const { id, data } of nodes) {
    if (data.nodeType === 'local_upload' && data.media) {
      const versions = data.uploadHistory?.versions ?? [data.media]
      versions.forEach((version, index) => {
        references.set(index === 0 ? id : `${id}:v${index + 1}`, version)
      })
    }
    if (includeGenerationMedia && 'mediaSlots' in data) {
      for (const items of Object.values(data.mediaSlots)) {
        for (const item of items) {
          if (item.source.type === 'media_object') references.set(`${id}:${item.id}`, item.source)
        }
      }
    }
    // A crop can share bytes with any original. Each version owns its output even while another is selected.
    if (includeGenerationMedia && data.nodeType === 'image_generation') {
      for (const version of data.mediaView.versions) {
        version.mediaIds.forEach((mediaObjectId, index) => {
          references.set(`${id}:output:${version.taskId}:${index}`, { mediaObjectId })
        })
      }
    }
  }
  return references
}

function readSnapshot(id: CanvasId, room: CanvasRoom): CanvasSnapshot {
  const { nodes, edges } = readDocument(room.doc)
  const generationDefaults: CanvasGenerationDefaults = {}
  const meta = room.doc.getMap('meta')
  for (const kind of ['image', 'video'] as const) {
    const key = 'generation.' + kind
    if (meta.has(key)) generationDefaults[kind] = parseChoice(meta.get(key))
  }
  return { id, seq: room.seq, nodes, edges,
    ...(meta.get('realPersonMode') === true && { realPersonMode: true }),
    ...(Object.keys(generationDefaults).length && { generationDefaults }) }
}

function readDocument(doc: Y.Doc): { readonly nodes: readonly CanvasNode[]; readonly edges: readonly CanvasEdge[] } {
  const nodesMap = doc.getMap<Y.Map<unknown>>('nodes')
  const framesMap = doc.getMap<Y.Map<unknown>>('nodeFrames')
  const edgesMap = doc.getMap<Y.Map<unknown>>('edges')
  if (framesMap.size !== nodesMap.size) throw graphError('Canvas node frames do not match the node set')
  for (const key of framesMap.keys()) {
    if (!nodesMap.has(key)) throw graphError('Canvas contains a frame without a node')
  }
  const nodes = Array.from(nodesMap.entries(), ([key, node]) => readNode(key, node, framesMap.get(key)))
  const edges = Array.from(edgesMap.entries(), ([key, edge]) => readEdge(key, edge))
  validateCanvas(nodes, edges)
  return { nodes, edges }
}

function validateDocument(doc: Y.Doc): void {
  readDocument(doc)
}

function readNode(key: string, value: unknown, frameValue: unknown): CanvasNode {
  if (!(isYMap(value)) || !(isYMap(frameValue))) {
    throw graphError('Canvas nodes and frames must use nested Y.Maps')
  }
  if (value.size !== 3) throw graphError('Unexpected stored canvas node fields')
  const data = value.get('data')
  if (!(isYMap(data))) throw graphError('Canvas node data must use a nested Y.Map')
  const nodeType = data.get('nodeType')
  const textField = nodeType === 'image_generation' || nodeType === 'video_generation' ? 'prompt' : nodeType === 'text' ? 'text' : undefined
  if (textField !== undefined && !(data.get(textField) instanceof Y.Text)) {
    throw graphError('Canvas prompt and text fields must use Y.Text')
  }
  const parsed = CanvasNodeSchema.safeParse({
    ...Object.fromEntries(value.entries()),
    data: Object.fromEntries(Array.from(data.entries(), ([field, entry]) => [field, readText(entry)])),
    frame: Object.fromEntries(frameValue.entries()),
  })
  if (!parsed.success) throw new CanvasError('Stored canvas node is invalid', 'HUA_CANVAS_GRAPH_INVALID', { cause: parsed.error })
  if (parsed.data.id !== key) throw graphError('Canvas node key and id differ')
  return parsed.data
}

function readEdge(key: string, value: unknown): CanvasEdge {
  if (!(isYMap(value))) throw graphError('Canvas edges must use nested Y.Maps')
  const parsed = CanvasEdgeSchema.safeParse(Object.fromEntries(value.entries()))
  if (!parsed.success) throw new CanvasError('Stored canvas edge is invalid', 'HUA_CANVAS_GRAPH_INVALID', { cause: parsed.error })
  if (parsed.data.id !== key) throw graphError('Canvas edge key and id differ')
  return parsed.data
}

function readText(value: unknown): unknown {
  return value instanceof Y.Text ? value.toJSON() : value
}

function normalizeOrigin(value: unknown): CanvasOrigin | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const author = getOwnProperty(value, 'author')
  if (author === 'person') {
    const clientId = getOwnProperty(value, 'clientId')
    return typeof clientId === 'string' && clientId.length > 0 ? { author, clientId } : null
  }
  if (author === 'agent') {
    const sessionId = getOwnProperty(value, 'sessionId')
    const callId = getOwnProperty(value, 'callId')
    return typeof sessionId === 'string' && sessionId.length > 0 && typeof callId === 'string' && callId.length > 0
      ? { author, sessionId, callId }
      : null
  }
  if (author === 'plan') {
    const planRunId = getOwnProperty(value, 'planRunId')
    return typeof planRunId === 'string' && planRunId.length > 0 ? { author, planRunId } : null
  }
  return null
}

function parseStoredOrigin(value: unknown): CanvasOrigin {
  if (typeof value !== 'string') throw storageError('Canvas update origin is not text', new TypeError('Expected a string'))
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch (error) {
    throw storageError('Canvas update origin is invalid JSON', error)
  }
  const origin = normalizeOrigin(parsed)
  if (origin === null) throw storageError('Canvas update origin has invalid fields', new TypeError('Invalid origin fields'))
  return origin
}

function parseStoredChanges(value: unknown): readonly CanvasChange[] {
  if (typeof value !== 'string') throw storageError('Canvas change record is not text', new TypeError('Expected a string'))
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch (error) {
    throw storageError('Canvas change record is invalid JSON', error)
  }
  if (!Array.isArray(parsed)) throw storageError('Canvas change record is not an array', new TypeError('Expected an array'))
  return parsed.map((entry, index) => parseStoredChange(entry, index))
}

function parseStoredChange(value: unknown, index: number): CanvasChange {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw storageError(`Canvas change ${index} is not an object`, new TypeError('Expected an object'))
  }
  const seq = getOwnProperty(value, 'seq')
  const origin = normalizeOrigin(getOwnProperty(value, 'origin'))
  const kind = getOwnProperty(value, 'kind')
  const nodeId = getOwnProperty(value, 'nodeId')
  const field = getOwnProperty(value, 'field')
  const summary = getOwnProperty(value, 'summary')
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 1 || origin === null ||
      !isCanvasChangeKind(kind) || (nodeId !== undefined && !NodeIdSchema.safeParse(nodeId).success) ||
      (field !== undefined && typeof field !== 'string') ||
      (summary !== undefined && typeof summary !== 'string')) {
    throw storageError(`Canvas change ${index} has invalid fields`, new TypeError('Invalid change fields'))
  }
  return {
    seq,
    origin,
    kind,
    ...(nodeId === undefined ? {} : { nodeId: NodeIdSchema.parse(nodeId) }),
    ...(field === undefined ? {} : { field }),
    ...(summary === undefined ? {} : { summary }),
  }
}

function isCanvasChangeKind(value: unknown): value is CanvasChange['kind'] {
  return value === 'node_added' || value === 'node_removed' || value === 'field_changed' ||
    value === 'edge_changed' || value === 'output_selected'
}

function deriveChanges(before: CanvasSnapshot, writes: readonly CanvasWrite[], seq: number, origin: CanvasOrigin): readonly CanvasChange[] {
  const nodes = new Map(before.nodes.map(node => [node.id, node]))
  const edges = new Map(before.edges.map(edge => [edge.id, edge]))
  const changes: CanvasChange[] = []
  const seen = new Set<string>()
  const add = (change: Omit<CanvasChange, 'seq' | 'origin'>): void => {
    const key = `${change.kind}:${change.nodeId ?? ''}:${change.field ?? ''}`
    if (seen.has(key)) return
    seen.add(key)
    changes.push({ seq, origin, ...change })
  }
  for (const write of writes) {
    if (write.kind === 'real_person_mode') {
      add({ kind: 'field_changed', field: 'realPersonMode' })
    } else if (write.kind === 'generation_default') {
      add({ kind: 'field_changed', field: 'generation.' + write.media })
    } else if (write.kind === 'write_node') {
      const prior = nodes.get(write.node.id)
      if (prior === undefined) {
        add({ kind: 'node_added', nodeId: write.node.id, summary: `${write.node.data.nodeType} ${boundSummary(write.node.data.title)}` })
      } else {
        const fields = new Set([...Object.keys(prior.data), ...Object.keys(write.node.data)].sort())
        for (const field of fields) {
          if (jsonEqual(prior.data[field as keyof typeof prior.data], write.node.data[field as keyof typeof write.node.data])) continue
          if (field === 'mediaView' && 'mediaView' in prior.data && 'mediaView' in write.node.data) {
            const { selected, versions } = write.node.data.mediaView
            if (!jsonEqual(prior.data.mediaView.selected, selected)) {
              const summary = selected ? `Task ${selected.taskId}, output ${selected.index + 1}` : 'Follow latest successful output'
              add({ kind: 'output_selected', nodeId: write.node.id, field, summary })
              if (jsonEqual(prior.data.mediaView.versions, versions)) continue
            }
          }
          const summary = summarizeField(write.node, field)
          add({ kind: 'field_changed', nodeId: write.node.id, field, ...(summary === undefined ? {} : { summary }) })
        }
        if (!jsonEqual(prior.frame, write.node.frame)) {
          add({ kind: 'field_changed', nodeId: write.node.id, field: 'frame', summary: summarizeFrame(write.node, prior.frame.parentId) })
        }
      }
      nodes.set(write.node.id, write.node)
    } else if (write.kind === 'remove_node') {
      if (nodes.has(write.nodeId)) add({ kind: 'node_removed', nodeId: write.nodeId })
      nodes.delete(write.nodeId)
    } else if (write.kind === 'write_edge') {
      const prior = edges.get(write.edge.id)
      if (prior === undefined || !jsonEqual(prior, write.edge)) add({ kind: 'edge_changed', field: write.edge.id })
      edges.set(write.edge.id, write.edge)
    } else {
      if (edges.has(write.edgeId)) add({ kind: 'edge_changed', field: write.edgeId })
      edges.delete(write.edgeId)
    }
  }
  return changes
}

function jsonEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

function summarizeField(node: CanvasNode, field: string): string | undefined {
  const value = readDataField(node.data, field)
  if (typeof value === 'string') return boundSummary(value)
  if (value === undefined) return undefined
  return boundSummary(JSON.stringify(value))
}

function readDataField(data: CanvasNode['data'], field: string): string | number | boolean | object | undefined {
  if (field === 'nodeType') return data.nodeType
  if (field === 'title') return data.title
  switch (data.nodeType) {
    case 'node_group':
      return undefined
    case 'document_ref':
      return field === 'documentId' ? data.documentId : undefined
    case 'video_generation':
    case 'image_generation':
      if (field === 'prompt') return data.prompt
      if (field === 'model') return data.model
      if (field === 'params') return data.params
      if (field === 'mediaSlots') return data.mediaSlots
      if (field === 'mediaView') return data.mediaView
      return undefined
    case 'text':
      return field === 'text' ? data.text : undefined
    case 'local_upload':
      return field === 'media' ? data.media : undefined
  }
}

function summarizeFrame(node: CanvasNode, previousParent: NodeId | undefined): string {
  const { x, y } = node.frame.position
  const position = `position (${x}, ${y})`
  if (node.frame.parentId === previousParent) return position
  return node.frame.parentId ? `${position}, group ${node.frame.parentId}` : `${position}, ungrouped`
}

function boundSummary(value: string): string {
  const text = value.replaceAll(/\s+/gu, ' ').trim()
  return text.length <= 120 ? text : `${text.slice(0, 117)}…`
}

function fingerprintSnapshot(snapshot: CanvasSnapshot): string {
  const value = {
    generationDefaults: snapshot.generationDefaults,
    realPersonMode: snapshot.realPersonMode,
    nodes: [...snapshot.nodes].sort((left, right) => left.id.localeCompare(right.id)),
    edges: [...snapshot.edges].sort((left, right) => left.id.localeCompare(right.id)),
  }
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function getOwnProperty(value: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value
}

function canvasRows(database: HuaDb, projectId?: ProjectId): SqliteRow[] {
  try {
    return database.read(session => projectId === undefined
      ? session.all('SELECT id, title, project_id, session_id, created_at, updated_at FROM canvases WHERE deleted_at IS NULL ORDER BY updated_at DESC')
      : session.all('SELECT id, title, project_id, session_id, created_at, updated_at FROM canvases WHERE deleted_at IS NULL AND project_id = ? ORDER BY updated_at DESC', [projectId]))
  } catch (error) {
    throw storageError('Canvas metadata could not be listed', error)
  }
}

function readCanvasRow(row: SqliteRow): CanvasMeta {
  if (typeof row.id !== 'string' || typeof row.title !== 'string' ||
      typeof row.created_at !== 'number' || typeof row.updated_at !== 'number') {
    throw new CanvasError('Canvas metadata row is invalid', 'HUA_CANVAS_STORAGE_FAILED')
  }
  const id = CanvasIdSchema.safeParse(row.id)
  if (!id.success) throw new CanvasError('Canvas metadata contains an invalid id', 'HUA_CANVAS_STORAGE_FAILED', { cause: id.error })
  const projectId = row.project_id === null ? undefined : ProjectIdSchema.safeParse(row.project_id)
  if (projectId !== undefined && !projectId.success) {
    throw new CanvasError('Canvas metadata contains an invalid project id', 'HUA_CANVAS_STORAGE_FAILED', { cause: projectId.error })
  }
  return {
    id: id.data,
    title: row.title,
    ...(projectId === undefined ? {} : { projectId: projectId.data }),
    ...(typeof row.session_id === 'string' ? { sessionId: SessionId(row.session_id) } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function readBlob(value: unknown, field: string): Uint8Array {
  if (!(value instanceof Uint8Array)) throw new CanvasError('Canvas ' + field + ' is not a BLOB', 'HUA_CANVAS_STORAGE_FAILED')
  return value
}

function readInteger(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new CanvasError('Canvas ' + field + ' is invalid', 'HUA_CANVAS_STORAGE_FAILED')
  }
  return value
}

function graphError(message: string): CanvasError {
  return new CanvasError(message, 'HUA_CANVAS_GRAPH_INVALID')
}

function storageError(message: string, cause: unknown): CanvasError {
  return new CanvasError(message, 'HUA_CANVAS_STORAGE_FAILED', { cause })
}
