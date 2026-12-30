import { ReadableStream } from 'node:stream/web'
import { isDeepStrictEqual } from 'node:util'
import type {} from '@deepseek-ai/dsh-client-connection'
import { CANVAS_UPLOAD_PATH } from './types.ts'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { Remote, TypertRemoteService, type RemoteStream } from '@deepseek-ai/dsh-typert-protocol'
import { COLLAGE_LAYOUTS, CanvasError, collectGroupMemberIds, type CanvasAnnotateImageInput, type CanvasCollageInput, type CanvasCollageResult, type CanvasCropImageInput, type CanvasCropImageResult, type CanvasOrigin } from '@hua/canvas'
import type {} from '@hua/canvas-yjs'
import { listVisionChatModels } from '@hua/connections'
import {
  CanvasIdSchema,
  EdgeIdSchema,
  EdgeInitSchema,
  LocalUploadMediaSchema,
  ModelKeySchema,
  NodeIdSchema,
  NodePatchSchema,
  SelectedOutputSchema,
  type NodePatch,
} from '@hua/contracts'
import { FlowError, resolveNodeQuoteInput, resolveNodeTaskInput, validatePlanReferences, type FlowErrorCode, type FlowRunId, type FlowRunView, type Flows, type NodeRunState } from '@hua/flows'
import { GenTaskError, type GenTask } from '@hua/gen-tasks'
import { GenerationError } from '@hua/generation'
import type { CanvasId, GenTaskId, NodeId } from '@hua/ids'
import { MediaError } from '@hua/media-store'
import { z } from 'zod'
import { collectDownstreamRunnablePlan, limitDownstreamPlan, type DownstreamRunnablePlan } from './continuation.ts'
import { reconcileModelParams, validateModelParams } from './model-params.ts'
import { canConvertCanvasGroupMode } from './sections.ts'
import { videoInputOperations } from './video-input.ts'
import type {
  CollageHistory,
  ReplaceUploadRequest,
  ChangeVideoInputRequest,
  ChangeGroupModeRequest,
  GroupModeResult,
  NodeHistoryItem,
  CancelCanvasRunRequest,
  CanvasFlowRunHandle,
  CanvasNodeRunStateUpdate,
  CanvasNodeRunStatus,
  CanvasRunTarget,
  ConnectCanvasEdgeRequest,
  DisconnectCanvasEdgeRequest,
  GenerationModelOption,
  GroupCanvasNodesRequest,
  ImageField,
  ImageModel,
  ImageTarget,
  ImageTask,
  ModelParamField,
  ModelParamValidationResult,
  ModelParamValue,
  ModelParamsUi,
  QuoteCanvasNodeRequest,
  ReconcileModelParamsRequest,
  RetryCanvasNodeDownloadRequest,
  RetryCanvasNodeSaveRequest,
  RunCanvasDownstreamRequest,
  RunCanvasGroupRequest,
  RunCanvasNodeRequest,
  RunImage,
  SelectCanvasOutputRequest,
  UngroupCanvasNodeRequest,
  UpdateCanvasNodeRequest,
  ValidateModelParamsRequest,
} from './types.ts'

function deriveParamsUiFromJsonSchema(properties: Record<string, unknown> | undefined): ModelParamsUi {
  const defaults: Record<string, ModelParamValue> = {}
  const fields: ModelParamField[] = []
  if (!properties) return { defaults, fields }
  for (const [key, raw] of Object.entries(properties)) {
    if (key === 'prompt' || !raw || typeof raw !== 'object') continue
    const prop = raw as {
      enum?: unknown[]
      type?: unknown
      default?: unknown
      minimum?: unknown
      maximum?: unknown
    }
    const defaultValue = typeof prop.default === 'string' || typeof prop.default === 'number' || typeof prop.default === 'boolean'
      ? prop.default
      : undefined
    if (defaultValue !== undefined) defaults[key] = defaultValue
    if (Array.isArray(prop.enum)) {
      const options = prop.enum
        .filter((item): item is string | number => typeof item === 'string' || typeof item === 'number')
        .map(value => ({ label: String(value), value: String(value) }))
      if (options.length) {
        fields.push({
          key,
          label: key,
          kind: 'select',
          section: 'basic',
          ...(defaultValue !== undefined ? { defaultValue } : {}),
          options,
        })
      }
      continue
    }
    const min = typeof prop.minimum === 'number' ? prop.minimum : undefined
    const max = typeof prop.maximum === 'number' ? prop.maximum : undefined
    if (prop.type === 'boolean') {
      fields.push({ key, label: key, kind: 'boolean', section: 'basic', ...(defaultValue !== undefined ? { defaultValue } : {}) })
    } else if (prop.type === 'integer') {
      fields.push({
        key,
        label: key,
        kind: 'integer',
        section: 'basic',
        ...(defaultValue !== undefined ? { defaultValue } : {}),
        ...(min !== undefined ? { min } : {}),
        ...(max !== undefined ? { max } : {}),
        step: 1,
      })
    } else if (prop.type === 'number') {
      fields.push({
        key,
        label: key,
        kind: 'number',
        section: 'basic',
        ...(defaultValue !== undefined ? { defaultValue } : {}),
        ...(min !== undefined ? { min } : {}),
        ...(max !== undefined ? { max } : {}),
      })
    } else if (prop.type === 'string') {
      fields.push({ key, label: key, kind: 'text', section: 'basic', ...(defaultValue !== undefined ? { defaultValue } : {}) })
    }
  }
  return { defaults, fields }
}

function toNodePatch(request: UpdateCanvasNodeRequest): NodePatch {
  return NodePatchSchema.parse({
    nodeType: request.nodeType,
    ...(request.title !== undefined ? { title: request.title } : {}),
    ...(request.prompt !== undefined ? { prompt: request.prompt } : {}),
    ...(request.text !== undefined ? { text: request.text } : {}),
    ...(request.model !== undefined ? { model: request.model } : {}),
    ...(request.params !== undefined ? { params: request.params } : {}),
    ...(request.mediaSlots !== undefined ? { mediaSlots: request.mediaSlots } : {}),
    ...(request.selectedOutput !== undefined ? { selectedOutput: request.selectedOutput } : {}),
  })
}

interface DownloadRecoveryTarget {
  readonly canvasId: CanvasId
  readonly nodeId: NodeId
  readonly runId: FlowRunId
}

interface DownloadRecoveryError {
  readonly code: FlowErrorCode
  readonly detail?: string
}

function isActiveTaskStage(status: GenTask['status']): status is 'queued' | 'submitting' | 'running' | 'downloading' {
  return status === 'queued' || status === 'submitting' || status === 'running' || status === 'downloading'
}

function isRecoverableFlowTaskFailure(state: NodeRunState, task: GenTask | undefined): boolean {
  return Boolean(task && state.status === 'failed' && state.errorCode === 'HUA_FLOW_TASK_FAILED' && state.genTaskId === task.id)
}

function isRecoverableStorageFailure(state: NodeRunState, task: GenTask | undefined): boolean {
  return Boolean(
    task
    && task.status === 'succeeded'
    && state.status === 'failed'
    && state.errorCode === 'HUA_FLOW_STORAGE_FAILED'
    && state.genTaskId === task.id,
  )
}

function hasPersistedTaskOutput(
  node: { readonly data?: unknown } | undefined,
  taskId: GenTaskId,
): boolean {
  if (!node || !node.data || typeof node.data !== 'object' || !('mediaView' in node.data)) return false
  const { mediaView } = node.data as { mediaView?: { versions?: ReadonlyArray<{ taskId: GenTaskId }> } }
  return Boolean(mediaView?.versions?.some(version => version.taskId === taskId))
}

function projectNodeRunState(
  state: NodeRunState,
  task?: GenTask,
  recoveryError?: DownloadRecoveryError,
  recoveredOutputPersisted = false,
): CanvasNodeRunStateUpdate {
  let status: CanvasNodeRunStatus = state.status
  let errorCode: string | undefined
  let error: string | undefined
  const updatedAt = task && task.updatedAt > state.updatedAt ? task.updatedAt : state.updatedAt

  if (state.status === 'running' && task && isActiveTaskStage(task.status)) {
    status = task.status
  } else if (task && isRecoverableFlowTaskFailure(state, task)) {
    if (task.status === 'downloading') {
      status = 'downloading'
    } else if (task.status === 'succeeded') {
      if (recoveryError) {
        status = 'failed'
        errorCode = recoveryError.code
        error = recoveryError.detail
      } else {
        status = 'succeeded'
      }
    } else if (task.status === 'cancelled' || task.status === 'unknown') {
      status = task.status
      errorCode = task.errorCode
      error = task.errorDetail
    } else {
      errorCode = task.errorCode ?? state.errorCode
      error = task.errorDetail ?? state.errorDetail
    }
  } else if (task && isRecoverableStorageFailure(state, task)) {
    if (recoveredOutputPersisted) {
      status = 'succeeded'
    } else {
      status = 'failed'
      errorCode = recoveryError?.code ?? state.errorCode
      error = recoveryError?.detail ?? state.errorDetail
    }
  } else {
    errorCode = state.errorCode === 'HUA_FLOW_TASK_FAILED'
      ? (task?.errorCode ?? state.errorCode)
      : (state.errorCode ?? task?.errorCode)
    error = state.errorDetail ?? task?.errorDetail
  }

  return {
    nodeId: state.nodeId,
    runId: state.runId,
    status,
    ...(state.stale !== undefined ? { stale: state.stale } : {}),
    ...(state.staleReason && { staleReason: state.staleReason }),
    createdAt: state.createdAt,
    updatedAt,
    ...(task?.cloudDisplay && { cloudDisplay: task.cloudDisplay }),
    ...(task?.modelDisplay && { modelDisplay: task.modelDisplay }),
    ...(task?.source === 'byok' && { byok: true }),
    ...(task?.source !== 'cloud' && error !== undefined ? { error } : {}),
    ...(errorCode !== undefined ? { errorCode } : {}),
  }
}

function projectGroupRunState(view: FlowRunView): CanvasNodeRunStateUpdate | undefined {
  if (!('groupId' in view.target)) return undefined
  let succeeded = 0
  let running = 0
  let queued = 0
  let failed = 0
  let cancelled = 0
  let unknown = 0
  for (const member of view.nodes) {
    switch (member.status) {
      case 'succeeded':
        succeeded += 1
        break
      case 'running':
        running += 1
        break
      case 'queued':
        queued += 1
        break
      case 'failed':
        failed += 1
        break
      case 'cancelled':
      case 'skipped':
        cancelled += 1
        break
      case 'unknown':
        unknown += 1
        break
    }
  }
  const failedMember = view.nodes.find(
    member => member.status === 'failed' && (member.errorDetail !== undefined || member.errorCode !== undefined),
  ) ?? view.nodes.find(member => member.status === 'failed')
  return {
    nodeId: view.target.groupId,
    runId: view.id,
    status: view.status,
    createdAt: view.createdAt,
    updatedAt: view.updatedAt,
    groupProgress: {
      total: view.nodes.length,
      succeeded,
      running,
      queued,
      failed,
      cancelled,
      unknown,
    },
    ...(failedMember?.errorDetail !== undefined ? { error: failedMember.errorDetail } : {}),
    ...(failedMember?.errorCode !== undefined ? { errorCode: failedMember.errorCode } : {}),
  }
}

const VideoInputChangeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('mode'), mode: z.enum(['frames', 'references']) }),
  z.object({ kind: z.literal('frame'), slot: z.enum(['firstFrame', 'lastFrame']), itemId: z.string().min(1) }),
  z.object({ kind: z.literal('reference'), itemId: z.string().min(1) }),
  z.object({ kind: z.literal('continue'), source: NodeIdSchema }),
  z.object({ kind: z.literal('uncontinue') }),
])

const GroupKindSchema = z.enum(['flow_group', 'node_group'])

function activePersonRun(flows: Flows, canvasId: CanvasId, target: { nodeId: NodeId } | { groupId: NodeId; members: ReadonlySet<NodeId> }) {
  const run = flows.activeRuns(canvasId).find(run => {
    if (run.origin.author !== 'person') return false
    if ('nodeId' in target) return 'nodeId' in run.target && run.target.nodeId === target.nodeId
    return 'groupId' in run.target && run.target.groupId === target.groupId
      && run.nodes.length === target.members.size && run.nodes.every(node => target.members.has(node.nodeId))
  })
  return run && { id: run.id, createdAt: run.createdAt }
}

/** The Client cannot choose the initiator, connection source or result URLs. */
export class CanvasImages extends TypertRemoteService {
  static inject = ['remoteAccess', 'typert', 'typertGateway', 'canvas', 'generation', 'connections', 'genTasks', 'mediaStore']
  private readonly downloadRecoveries = new Map<GenTaskId, DownloadRecoveryTarget>()
  private readonly recoveryErrors = new Map<GenTaskId, DownloadRecoveryError>()
  private readonly settledFlowTasks = new Set<GenTaskId>()
  private readonly recoverySubscribers = new Map<CanvasId, Set<(update: CanvasNodeRunStateUpdate) => void>>()
  private readonly downstreamWatchers = new Set<{
    canvasId: CanvasId
    nodeId: NodeId
    plan: DownstreamRunnablePlan
    first: CanvasFlowRunHandle
    runs: ReadonlySet<FlowRunId>
    active: ReadonlyMap<NodeId, FlowRunId>
    stop: () => void
  }>()

  constructor(ctx: Context) {
    super(ctx, 'canvasImagesRemote', { namespace: 'canvasImages' })
    this.ctx.effect(() => () => {
      for (const watcher of this.downstreamWatchers) watcher.stop()
      this.downstreamWatchers.clear()
    }, 'canvas downstream rerun watchers')
    this.ctx.on('hua/canvas/run-cancel-requested', ({ id }, related) => {
      for (const watcher of this.downstreamWatchers) {
        if (!watcher.runs.has(id)) continue
        for (const runId of watcher.active.values()) related.add(runId)
        watcher.stop()
      }
    })
    this.ctx.on('hua/canvas/run-state', (view: FlowRunView) => {
      for (const member of view.nodes) {
        if (!member.genTaskId) continue
        if (member.status === 'running' || member.status === 'queued') {
          this.settledFlowTasks.delete(member.genTaskId)
        } else {
          this.settledFlowTasks.add(member.genTaskId)
        }
      }
    })
    this.ctx.on('hua/task/updated', (task: GenTask) => {
      if (task.status !== 'downloading') return
      const flows = this.ctx.get('flows')
      const latest = flows?.nodeState(task.origin.canvasId, task.origin.nodeId)
      if (!latest || !isRecoverableFlowTaskFailure(latest, task)) return
      this.settledFlowTasks.delete(task.id)
      this.downloadRecoveries.set(task.id, {
        canvasId: task.origin.canvasId,
        nodeId: task.origin.nodeId,
        runId: latest.runId,
      })
    })
    this.ctx.on('hua/task/settled', (task: GenTask) => {
      this.handleSettledDownloadRecovery(task)
    })
  }

  /** Return model-owned choices and defaults without sending executable schemas. */
  @Remote('models')
  models(): ImageModel[] {
    return this.ctx.generation.models.list('image').map(({ key, displayName, paramsSchema, ui }) => {
      const { properties } = z.toJSONSchema(paramsSchema, { io: 'input' })
      const fields: ImageField[] = []
      for (const name of ['size', 'quality'] as const) {
        const field = properties?.[name]
        if (!field || typeof field !== 'object' || !field.enum || typeof field.default !== 'string') continue
        fields.push({ key: name, options: field.enum.filter((item): item is string => typeof item === 'string'), initial: field.default })
      }
      const resolvedUi = ui ?? deriveParamsUiFromJsonSchema(properties)
      return { key, displayName, fields, ui: resolvedUi }
    })
  }

  private resolveSpecUi(spec: ReturnType<Context['generation']['models']['get']>): ModelParamsUi {
    if (spec.ui) return spec.ui
    const { properties } = z.toJSONSchema(spec.paramsSchema, { io: 'input' })
    return deriveParamsUiFromJsonSchema(properties)
  }

  /** Return all image and video generation models with ModelSpec UI metadata and connection status. */
  @Remote('generationModels')
  generationModels(): GenerationModelOption[] {
    const { connections } = this.ctx
    const specs: Array<{ spec: ReturnType<Context['generation']['models']['list']>[number]; kind: 'image' | 'video' }> = [
      ...this.ctx.generation.models.list('image').map(spec => ({ spec, kind: 'image' as const })),
      ...this.ctx.generation.models.list('video').map(spec => ({ spec, kind: 'video' as const })),
    ]
    return specs.map(({ spec, kind }) => {
      const resolvedUi = this.resolveSpecUi(spec)
      const source = connections.sourceFor(kind)
      const hasConnection = connections.selector.candidates({ kind, model: spec.key, source }).length > 0
      return {
        key: spec.key,
        kind,
        displayName: spec.displayName,
        ...(spec.description !== undefined ? { description: spec.description } : {}),
        ui: resolvedUi,
        capabilities: { ...spec.capabilities },
        source, hasConnection,
      }
    })
  }

  /** Reconcile persisted node parameters against the target ModelSpec's full paramsSchema. */
  @Remote('reconcileParams')
  reconcileParams(request: ReconcileModelParamsRequest): Record<string, ModelParamValue> {
    const model = ModelKeySchema.parse(request.model)
    const spec = this.ctx.generation.models.get(model)
    return reconcileModelParams(request.params, this.resolveSpecUi(spec), spec.paramsSchema)
  }

  /** Validate node parameters against the target ModelSpec's full paramsSchema. */
  @Remote('validateParams')
  validateParams(request: ValidateModelParamsRequest): ModelParamValidationResult {
    const model = ModelKeySchema.parse(request.model)
    const spec = this.ctx.generation.models.get(model)
    return validateModelParams(request.params, this.resolveSpecUi(spec), spec.paramsSchema)
  }

  /** Persist person edits to a canvas node through the validated Host canvas service. */
  @Remote('updateNode')
  updateNode(request: UpdateCanvasNodeRequest): number {
    const canvasId = CanvasIdSchema.parse(request.canvasId)
    const nodeId = NodeIdSchema.parse(request.nodeId)
    const patch = toNodePatch(request)
    const origin: CanvasOrigin = { author: 'person', clientId: this.ctx.invocation?.peer.id ?? 'local' }
    return this.ctx.canvas.apply(canvasId, [{ op: 'update_node', nodeId, patch }], origin).seq
  }

  /** Replace one upload under the current peer's undo origin. */
  @Remote('replaceUpload')
  replaceUpload(request: ReplaceUploadRequest): number {
    const canvasId = CanvasIdSchema.parse(request.canvasId)
    const nodeId = NodeIdSchema.parse(request.nodeId)
    const origin: CanvasOrigin = { author: 'person', clientId: this.ctx.invocation?.peer.id ?? 'local' }
    if ('selectedUpload' in request) {
      return this.ctx.canvas.apply(canvasId, [{ op: 'update_node', nodeId, patch: {
        nodeType: 'local_upload', selectedUpload: request.selectedUpload,
      } }], origin).seq
    }
    const media = LocalUploadMediaSchema.parse(request.media)
    const snapshot = this.ctx.canvas.read(canvasId)
    const current = snapshot.nodes.find(node => node.id === nodeId)?.data
    if (current?.nodeType !== 'local_upload'
      || (current.media && current.media.kind !== media.kind)
      || !this.ctx.mediaStore.get(media.mediaObjectId)?.mime.startsWith(media.kind + '/')) {
      throw new CanvasError('Invalid replacement media', 'HUA_CANVAS_OP_INVALID')
    }
    return this.ctx.canvas.apply(canvasId, [{ op: 'update_node', nodeId, patch: {
      nodeType: 'local_upload', media, ...(media.name && { title: media.name.slice(0, 200) }),
    } }], origin).seq
  }

  /** Resolve only the lineage of the active upload on this canvas. */
  @Remote('collageSources')
  collageSources(request: RunCanvasNodeRequest): CollageHistory | null {
    const nodeId = NodeIdSchema.parse(request.nodeId)
    const node = this.ctx.canvas.read(CanvasIdSchema.parse(request.canvasId)).nodes.find(item => item.id === nodeId)
    if (node?.data.nodeType !== 'local_upload' || node.data.media?.kind !== 'image') return null
    const record = this.ctx.get('mediaDerive')?.imageLineage(node.data.media.mediaObjectId, nodeId)
    if (record?.kind !== 'collage') return null
    const { sourceNodeIds, ...options } = z.object({
      sourceNodeIds: z.array(NodeIdSchema).min(2), layout: z.enum(COLLAGE_LAYOUTS),
      gap: z.int().min(0).max(512), background: z.string().regex(/^(?:transparent|#[a-fA-F0-9]{6})$/u),
      showNames: z.boolean(),
    }).parse(record.params)
    return { ...options, nodeIds: sourceNodeIds, sourceMediaIds: record.sourceMediaIds }
  }

  /** Preview without writing or create one undoable collage for this peer. */
  @Remote('collageImages')
  async collageImages(request: CanvasCollageInput): Promise<CanvasCollageResult> {
    if (!this.ctx.canvas.collageImages) {
      throw new CanvasError('Canvas collage service is unavailable', 'HUA_CANVAS_OP_INVALID')
    }
    const origin: CanvasOrigin = { author: 'person', clientId: this.ctx.invocation?.peer.id ?? 'local' }
    return this.ctx.canvas.collageImages(request, origin, this.ctx.invocation?.signal)
  }

  /** Non-destructively crop a canvas image node under the current peer's undo origin. */
  @Remote('cropImage')
  async cropImage(request: CanvasCropImageInput): Promise<CanvasCropImageResult> {
    const canvasId = CanvasIdSchema.parse(request.canvasId)
    const nodeId = NodeIdSchema.parse(request.nodeId)
    if (!this.ctx.canvas.cropImage) {
      throw new CanvasError('Canvas image crop service is unavailable', 'HUA_CANVAS_OP_INVALID')
    }
    const origin: CanvasOrigin = { author: 'person', clientId: this.ctx.invocation?.peer.id ?? 'local' }
    return await this.ctx.canvas.cropImage({ ...request, canvasId, nodeId }, origin, this.ctx.invocation?.signal)
  }

  /** Non-destructively annotate a canvas image node under the current peer's undo origin. */
  @Remote('annotateImage')
  async annotateImage(request: CanvasAnnotateImageInput): Promise<CanvasCropImageResult & { visionModels: string[] }> {
    const canvasId = CanvasIdSchema.parse(request.canvasId)
    const nodeId = NodeIdSchema.parse(request.nodeId)
    if (!this.ctx.canvas.annotateImage) {
      throw new CanvasError('Canvas image annotate service is unavailable', 'HUA_CANVAS_OP_INVALID')
    }
    const origin: CanvasOrigin = { author: 'person', clientId: this.ctx.invocation?.peer.id ?? 'local' }
    const visionModels = listVisionChatModels(this.ctx)
    const edited = await this.ctx.canvas.annotateImage({ ...request, canvasId, nodeId }, origin, this.ctx.invocation?.signal)
    return { ...edited, visionModels }
  }

  /** Regroup atomically because the canvas treats a node's type as immutable. */
  @Remote('changeGroupMode')
  changeGroupMode(request: ChangeGroupModeRequest): GroupModeResult {
    const canvasId = CanvasIdSchema.parse(request.canvasId)
    const groupId = NodeIdSchema.parse(request.groupId)
    const nodeType = GroupKindSchema.parse(request.kind)
    const { nodes } = this.ctx.canvas.read(canvasId)
    const group = nodes.find(node => node.id === groupId)
    const flows = this.ctx.get('flows')
    const members = nodes.filter(node => node.frame.parentId === groupId)
    const isActive = (targetId: NodeId): boolean => {
      const state = flows?.nodeState(canvasId, targetId)
      return Boolean(state && state.status !== 'skipped' && isActiveTaskStage(state.status))
    }
    if (!group || !canConvertCanvasGroupMode(nodes, groupId, nodeType)
      || isActive(groupId) || members.some(member => isActive(member.id))) {
      throw new CanvasError('Cannot change group mode', 'HUA_CANVAS_OP_INVALID')
    }
    const origin: CanvasOrigin = { author: 'person', clientId: this.ctx.invocation?.peer.id ?? 'local' }
    const result = this.ctx.canvas.apply(canvasId, [
      { op: 'ungroup', groupId },
      { op: 'group', kind: nodeType, title: group.data.title, tempId: 'group', nodeIds: members.map(member => member.id) },
    ], origin)
    const nodeId = result.created.group
    if (!nodeId) throw new CanvasError('Missing regrouped node', 'HUA_CANVAS_OP_INVALID')
    return { nodeId, seq: result.seq }
  }

  /** Include recent manual attempts and committed outputs from any initiator on this node. */
  @Remote('nodeHistory')
  nodeHistory(request: RunCanvasNodeRequest): NodeHistoryItem[] {
    const canvasId = CanvasIdSchema.parse(request.canvasId)
    const nodeId = NodeIdSchema.parse(request.nodeId)
    const data = this.ctx.canvas.read(canvasId).nodes.find(node => node.id === nodeId)?.data
    if (!data || !('mediaView' in data)) throw new FlowError('HUA_FLOW_TARGET_INVALID')
    const tasks = new Map(this.ctx.genTasks.list({
      origin: { kind: 'canvas_node', canvasId, nodeId, initiator: { author: 'person' } },
    }).map(task => [task.id, task]))
    for (const { taskId } of data.mediaView.versions) {
      if (tasks.has(taskId)) continue
      const task = this.ctx.genTasks.get(taskId)
      if (task?.origin.canvasId === canvasId && task.origin.nodeId === nodeId) tasks.set(taskId, task)
    }
    return [...tasks.values()].sort((a, b) => b.createdAt - a.createdAt).map(task => ({
      taskId: task.id, status: task.status, createdAt: task.createdAt,
      ...(typeof task.draft.params?.prompt === 'string' && { prompt: task.draft.params.prompt }),
      ...(task.errorDetail && { error: task.errorDetail }),
    }))
  }

  /** Group selected canvas nodes into a flow_group or node_group under the person origin. */
  @Remote('groupNodes')
  groupNodes(request: GroupCanvasNodesRequest): number {
    const canvasId = CanvasIdSchema.parse(request.canvasId)
    const nodeIds = z.array(NodeIdSchema).min(1).parse(request.nodeIds)
    const kind = GroupKindSchema.parse(request.kind)
    const origin: CanvasOrigin = { author: 'person', clientId: this.ctx.invocation?.peer.id ?? 'local' }
    return this.ctx.canvas.apply(canvasId, [{ op: 'group', nodeIds, kind }], origin).seq
  }

  /** Ungroup a flow_group or node_group and restore its members to the group's parent under the person origin. */
  @Remote('ungroupNode')
  ungroupNode(request: UngroupCanvasNodeRequest): number {
    const canvasId = CanvasIdSchema.parse(request.canvasId)
    const groupId = NodeIdSchema.parse(request.groupId)
    const origin: CanvasOrigin = { author: 'person', clientId: this.ctx.invocation?.peer.id ?? 'local' }
    return this.ctx.canvas.apply(canvasId, [{ op: 'ungroup', groupId }], origin).seq
  }

  /** Create a validated media, continuation, or reference edge under the person origin. */
  @Remote('connectEdge')
  connectEdge(request: ConnectCanvasEdgeRequest): number {
    const canvasId = CanvasIdSchema.parse(request.canvasId)
    const edge = EdgeInitSchema.parse(request.edge)
    const origin: CanvasOrigin = { author: 'person', clientId: this.ctx.invocation?.peer.id ?? 'local' }
    return this.ctx.canvas.apply(canvasId, [{ op: 'connect', edge }], origin).seq
  }

  /** Remove a canvas edge and its bound media slot item under the person origin. */
  @Remote('disconnectEdge')
  disconnectEdge(request: DisconnectCanvasEdgeRequest): number {
    const canvasId = CanvasIdSchema.parse(request.canvasId)
    const edgeId = EdgeIdSchema.parse(request.edgeId)
    const origin: CanvasOrigin = { author: 'person', clientId: this.ctx.invocation?.peer.id ?? 'local' }
    return this.ctx.canvas.apply(canvasId, [{ op: 'disconnect', edgeId }], origin).seq
  }

  /** Change how a video node uses its media as one undoable step, computed from the confirmed canvas. */
  @Remote('changeVideoInput')
  changeVideoInput(request: ChangeVideoInputRequest): number {
    const canvasId = CanvasIdSchema.parse(request.canvasId)
    const nodeId = NodeIdSchema.parse(request.nodeId)
    const change = VideoInputChangeSchema.parse(request.change)
    const { models } = this.ctx.generation
    const { nodes, edges, seq } = this.ctx.canvas.read(canvasId)
    const ops = videoInputOperations({
      nodeId, nodes, edges,
      capabilitiesOf: ({ data }) => 'model' in data && data.model && models.has(data.model)
        ? models.get(data.model).capabilities
        : undefined,
    }, change)
    if (!ops) throw new CanvasError('Cannot change the media use of this node', 'HUA_CANVAS_OP_INVALID')
    if (!ops.length) return seq
    const origin: CanvasOrigin = { author: 'person', clientId: this.ctx.invocation?.peer.id ?? 'local' }
    return this.ctx.canvas.apply(canvasId, ops, origin).seq
  }

  /** Preview one saved node without submitting a task or deriving new media. */
  @Remote('estimateNode')
  async estimateNode(request: RunCanvasNodeRequest, signal: AbortSignal): Promise<{ amount: number; currency: string }> {
    const snapshot = this.ctx.canvas.read(CanvasIdSchema.parse(request.canvasId))
    const nodeId = NodeIdSchema.parse(request.nodeId)
    const input = resolveNodeTaskInput(this.ctx, snapshot, nodeId)
    const data = snapshot.nodes.find(node => node.id === nodeId)?.data
    if (!data || !('mediaView' in data) || !data.model) throw new FlowError('HUA_FLOW_TARGET_INVALID')
    const { draft, source } = typeof input === 'function' ? {
      draft: { model: data.model, params: { ...data.params, prompt: data.prompt } },
      source: this.ctx.connections.resolveSource('video', data.model),
    } : input.request
    const { amount, currency } = await this.ctx.generation.quote(this.ctx.generation.validate(draft), source, signal)
    return { amount, currency }
  }

  /**
   * 按当前节点与云端连接免费询价。续接视频不提前提取尾帧，账号绑定只留在 Host。
   * @param request - 已保存的画布和节点。
   * @param signal - 面板关闭或参数变化时取消。
   * @returns 预计额度及其有效期，不作为提交凭证。
   */
  @Remote('quoteNode')
  async quoteNode(request: QuoteCanvasNodeRequest, signal: AbortSignal): Promise<{ amount: number; expiresAt: number }> {
    signal.throwIfAborted()
    const snapshot = this.ctx.canvas.read(CanvasIdSchema.parse(request.canvasId))
    const id = NodeIdSchema.parse(request.nodeId)
    const data = snapshot.nodes.find(node => node.id === id)?.data
    if (!data || !('mediaView' in data) || !data.model) throw new FlowError('HUA_FLOW_TARGET_INVALID')
    const kind = data.nodeType === 'image_generation' ? 'image' : 'video'
    const predecessors = z.array(NodeIdSchema).optional().parse(request.predecessors)
    const { draft } = resolveNodeQuoteInput(this.ctx, snapshot, id, predecessors ?? [])
    if (this.ctx.connections.sourceFor(kind) !== 'cloud') {
      throw new GenerationError('Cloud source is no longer selected', 'HUA_GEN_CONNECTION_MISSING')
    }
    const task = this.ctx.generation.validate(draft)
    if (task.kind !== kind) throw new FlowError('HUA_FLOW_INPUT_UNSUPPORTED')
    const { amount, cloud } = await this.ctx.generation.quote(task, 'cloud', signal)
    if (!cloud || this.ctx.connections.sourceFor(kind) !== 'cloud') {
      throw new GenerationError('Cloud quote unavailable', 'HUA_GEN_CONNECTION_MISSING')
    }
    return { amount, expiresAt: cloud.expiresAt }
  }

  /** Start a single-node flow run under the authenticated person origin. */
  @Remote('runNode')
  runNode(request: RunCanvasNodeRequest): CanvasFlowRunHandle {
    const canvasId = CanvasIdSchema.parse(request.canvasId)
    this.ctx.canvas.get(canvasId)
    const nodeId = NodeIdSchema.parse(request.nodeId)
    const node = this.ctx.canvas.read(canvasId).nodes.find(item => item.id === nodeId)
    if (node && (node.data.nodeType === 'video_generation' || node.data.nodeType === 'image_generation')) {
      if (!node.data.model) {
        throw new GenerationError('HUA_GEN_MODEL_NOT_FOUND: Select a model before running', 'HUA_GEN_MODEL_NOT_FOUND')
      }
      const spec = this.ctx.generation.models.get(node.data.model)
      const parsed = spec.paramsSchema.safeParse({ ...node.data.params, prompt: node.data.prompt })
      if (!parsed.success) {
        throw new GenerationError(
          `HUA_GEN_INVALID_CONFIG: ${parsed.error.issues[0]?.message ?? 'Invalid model parameters'}`,
          'HUA_GEN_INVALID_CONFIG',
        )
      }
    }
    const flows = this.ctx.get('flows')
    if (!flows) throw new CanvasError('Canvas flows service is unavailable', 'HUA_CANVAS_OP_INVALID')
    const active = activePersonRun(flows, canvasId, { nodeId })
    if (active && node && 'mediaView' in node.data && node.data.model) {
      this.ctx.connections.resolveSource(node.data.nodeType === 'image_generation' ? 'image' : 'video', node.data.model)
      return active
    }
    const origin: CanvasOrigin = { author: 'person', clientId: this.ctx.invocation?.peer.id ?? 'local' }
    const run = flows.run(canvasId, { nodeId }, origin)
    return { id: run.id, createdAt: run.createdAt }
  }

  /** Start a node and sequentially rerun its reachable downstream DAG, or only the part leading to `until`. */
  @Remote('runDownstream')
  runDownstream(request: RunCanvasDownstreamRequest): CanvasFlowRunHandle {
    const canvasId = CanvasIdSchema.parse(request.canvasId)
    this.ctx.canvas.get(canvasId)
    const nodeId = NodeIdSchema.parse(request.nodeId)
    const snapshot = this.ctx.canvas.read(canvasId)
    const until = NodeIdSchema.optional().parse(request.until)
    const reachable = collectDownstreamRunnablePlan(nodeId, snapshot.nodes, snapshot.edges)
    const plan = until ? limitDownstreamPlan(reachable, until) : reachable
    if (plan.hasCycle) {
      throw new FlowError('HUA_FLOW_CYCLE_DETECTED')
    }
    if (plan.order.length === 0) {
      throw new FlowError('HUA_FLOW_TARGET_INVALID')
    }
    validatePlanReferences(snapshot, plan.order)
    const startNode = snapshot.nodes.find(item => item.id === nodeId)
    if (startNode && (startNode.data.nodeType === 'video_generation' || startNode.data.nodeType === 'image_generation')) {
      if (!startNode.data.model) {
        throw new GenerationError('HUA_GEN_MODEL_NOT_FOUND: Select a model before running', 'HUA_GEN_MODEL_NOT_FOUND')
      }
      const spec = this.ctx.generation.models.get(startNode.data.model)
      const parsed = spec.paramsSchema.safeParse({ ...startNode.data.params, prompt: startNode.data.prompt })
      if (!parsed.success) {
        throw new GenerationError(
          `HUA_GEN_INVALID_CONFIG: ${parsed.error.issues[0]?.message ?? 'Invalid model parameters'}`,
          'HUA_GEN_INVALID_CONFIG',
        )
      }
    }
    const flows = this.ctx.get('flows')
    if (!flows) throw new CanvasError('Canvas flows service is unavailable', 'HUA_CANVAS_OP_INVALID')
    const origin: CanvasOrigin = { author: 'person', clientId: this.ctx.invocation?.peer.id ?? 'local' }
    for (const watcher of this.downstreamWatchers) {
      if (watcher.canvasId !== canvasId || watcher.nodeId !== nodeId) continue
      if (!isDeepStrictEqual(watcher.plan, plan)) throw new FlowError('HUA_FLOW_TARGET_INVALID')
      return watcher.first
    }
    const active = activePersonRun(flows, canvasId, { nodeId })
    if (active && plan.order.length > 1) throw new FlowError('HUA_FLOW_TARGET_INVALID')
    if (active) return active
    const firstRun = flows.run(canvasId, { nodeId }, origin)
    if (plan.order.length <= 1) {
      return { id: firstRun.id, createdAt: firstRun.createdAt }
    }

    const runs = new Set([firstRun.id])
    const activeRuns = new Map<NodeId, FlowRunId>([[nodeId, firstRun.id]])
    const remaining = new Set<NodeId>(plan.order.slice(1))
    const succeeded = new Map<NodeId, FlowRunId>()
    const blocked = new Set<NodeId>()
    let disposed = false

    const markBlocked = (failedNodeId: NodeId): void => {
      blocked.add(failedNodeId)
      let changed = true
      while (changed) {
        changed = false
        for (const candidate of remaining) {
          if (blocked.has(candidate)) continue
          const preds = plan.predecessors.get(candidate) ?? []
          if (preds.some(pred => blocked.has(pred))) {
            blocked.add(candidate)
            remaining.delete(candidate)
            changed = true
          }
        }
      }
    }

    let cleanup: () => void = () => {}
    const dispatchReady = (): void => {
      if (disposed) return
      let progressed = true
      while (progressed) {
        progressed = false
        for (const candidate of remaining) {
          const preds = plan.predecessors.get(candidate) ?? []
          if (preds.some(pred => blocked.has(pred))) {
            remaining.delete(candidate)
            blocked.add(candidate)
            progressed = true
            continue
          }
          const predecessorRuns = preds.map(pred => succeeded.get(pred))
          if (!predecessorRuns.every(id => id !== undefined)) continue
          remaining.delete(candidate)
          try {
            const nextRun = flows.run(canvasId, { nodeId: candidate, predecessorRuns }, origin)
            runs.add(nextRun.id)
            activeRuns.set(candidate, nextRun.id)
          } catch (_runError) {
            // Stop dependents of a downstream node that could not be started while letting independent branches continue.
            markBlocked(candidate)
            progressed = true
          }
        }
      }
      if (activeRuns.size === 0 && remaining.size === 0) {
        cleanup()
      }
    }

    const disposeListener = this.ctx.on('hua/canvas/run-state', (view: FlowRunView) => {
      if (disposed || view.canvasId !== canvasId) return
      let updated = false
      for (const member of view.nodes) {
        const expectedRunId = activeRuns.get(member.nodeId)
        if (!expectedRunId || expectedRunId !== member.runId) continue
        if (member.status === 'running' || member.status === 'queued') continue
        activeRuns.delete(member.nodeId)
        updated = true
        if (member.status === 'succeeded') {
          succeeded.set(member.nodeId, member.runId)
        } else {
          markBlocked(member.nodeId)
        }
      }
      if (updated) dispatchReady()
    })

    cleanup = () => {
      if (disposed) return
      disposed = true
      remaining.clear()
      disposeListener()
      this.downstreamWatchers.delete(watcher)
    }
    const watcher = {
      canvasId, nodeId, plan, first: { id: firstRun.id, createdAt: firstRun.createdAt },
      runs, active: activeRuns,
      stop: cleanup,
    }
    this.downstreamWatchers.add(watcher)

    // Handle synchronous settlement of the initial run if it already completed before listener registration.
    const initialState = flows.nodeState(canvasId, nodeId)
    if (initialState && initialState.runId === firstRun.id && initialState.status !== 'running' && initialState.status !== 'queued') {
      activeRuns.delete(nodeId)
      if (initialState.status === 'succeeded') {
        succeeded.set(nodeId, firstRun.id)
      } else {
        markBlocked(nodeId)
      }
      dispatchReady()
    }

    return { id: firstRun.id, createdAt: firstRun.createdAt }
  }

  /** Schedule a group or its selected members in one dependency plan. */
  @Remote('runGroup')
  runGroup(request: RunCanvasGroupRequest): CanvasFlowRunHandle {
    const canvasId = CanvasIdSchema.parse(request.canvasId)
    this.ctx.canvas.get(canvasId)
    const groupId = NodeIdSchema.parse(request.groupId)
    const flows = this.ctx.get('flows')
    if (!flows) throw new CanvasError('Canvas flows service is unavailable', 'HUA_CANVAS_OP_INVALID')
    const origin: CanvasOrigin = { author: 'person', clientId: this.ctx.invocation?.peer.id ?? 'local' }
    const memberIds = z.array(NodeIdSchema).min(1).optional().parse(request.memberIds)
    const { nodes } = this.ctx.canvas.read(canvasId)
    const group = new Set(collectGroupMemberIds(nodes, groupId))
    const generators = nodes.filter(node => group.has(node.id) && 'mediaView' in node.data)
    const members = new Set(memberIds ?? generators.map(node => node.id))
    if (memberIds && (members.size !== memberIds.length || generators.filter(node => members.has(node.id)).length !== members.size)) {
      throw new FlowError('HUA_FLOW_TARGET_INVALID')
    }
    const active = activePersonRun(flows, canvasId, { groupId, members })
    if (active) return active
    const run = flows.run(canvasId, memberIds ? { groupId, memberIds } : { groupId }, origin)
    return { id: run.id, createdAt: run.createdAt }
  }

  /** Resume downloading the persisted provider result for a download-failed node without re-submitting generation. */
  @Remote('retryDownload')
  retryDownload(request: RetryCanvasNodeDownloadRequest): CanvasFlowRunHandle {
    const canvasId = CanvasIdSchema.parse(request.canvasId)
    this.ctx.canvas.get(canvasId)
    const nodeId = NodeIdSchema.parse(request.nodeId)
    const flows = this.ctx.get('flows')
    if (!flows) throw new CanvasError('Canvas flows service is unavailable', 'HUA_CANVAS_OP_INVALID')
    const state = flows.nodeState(canvasId, nodeId)
    if (!state || state.status !== 'failed' || !state.genTaskId) {
      throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
    }
    if (request.runId !== undefined && state.runId !== request.runId) {
      throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
    }
    if (state.errorCode && state.errorCode !== 'HUA_FLOW_TASK_FAILED') {
      throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
    }
    const task = this.ctx.genTasks.get(state.genTaskId)
    if (!task || task.origin.canvasId !== canvasId || task.origin.nodeId !== nodeId) {
      throw new GenTaskError('HUA_TASK_NOT_FOUND')
    }
    if (task.errorCode === 'HUA_TASK_RESULT_EXPIRED') {
      throw new GenTaskError('HUA_TASK_RESULT_EXPIRED')
    }
    if (task.status !== 'failed' || task.errorCode !== 'HUA_TASK_DOWNLOAD_FAILED') {
      throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
    }
    if (typeof this.ctx.genTasks.retry !== 'function') {
      throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
    }
    this.recoveryErrors.delete(task.id)
    this.settledFlowTasks.delete(task.id)
    this.downloadRecoveries.set(task.id, { canvasId, nodeId, runId: state.runId })
    try {
      this.ctx.genTasks.retry(task.id, { downloadOnly: true })
    } catch (error) {
      this.downloadRecoveries.delete(task.id)
      throw error
    }
    return { id: state.runId, createdAt: state.createdAt }
  }

  /** Retry persisting an already-succeeded task output onto its canvas node without re-submitting generation. */
  @Remote('retrySave')
  retrySave(request: RetryCanvasNodeSaveRequest): CanvasNodeRunStateUpdate {
    const canvasId = CanvasIdSchema.parse(request.canvasId)
    this.ctx.canvas.get(canvasId)
    const nodeId = NodeIdSchema.parse(request.nodeId)
    const flows = this.ctx.get('flows')
    if (!flows) throw new CanvasError('Canvas flows service is unavailable', 'HUA_CANVAS_OP_INVALID')
    const state = flows.nodeState(canvasId, nodeId)
    if (!state || state.status !== 'failed' || !state.genTaskId) {
      throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
    }
    if (request.runId !== undefined && state.runId !== request.runId) {
      throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
    }
    if (state.errorCode !== 'HUA_FLOW_TASK_FAILED' && state.errorCode !== 'HUA_FLOW_STORAGE_FAILED') {
      throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
    }
    const task = this.ctx.genTasks.get(state.genTaskId)
    if (!task || task.origin.canvasId !== canvasId || task.origin.nodeId !== nodeId) {
      throw new GenTaskError('HUA_TASK_NOT_FOUND')
    }
    if (task.status !== 'succeeded') {
      throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
    }
    const recoveryError = this.reconcileRecoveredTaskOutput(canvasId, nodeId, state.runId, task)
    const update = projectNodeRunState(state, task, recoveryError, recoveryError === undefined)
    this.emitRecoveryUpdate(canvasId, update)
    if (recoveryError) {
      throw new FlowError(
        recoveryError.code,
        ...(recoveryError.detail ? [{ cause: new Error(recoveryError.detail) }] : []),
      )
    }
    return update
  }

  /** Request cancellation of an active flow run or download recovery via ctx.flows.cancel / ctx.genTasks.cancel. */
  @Remote('cancelRun')
  async cancelRun(request: CancelCanvasRunRequest): Promise<void> {
    const runId = brandString<FlowRunId>(z.string().min(1).parse(request.runId))
    for (const [taskId, recovery] of this.downloadRecoveries) {
      if (recovery.runId === runId) {
        await this.ctx.genTasks.cancel(taskId)
        return
      }
    }
    const flows = this.ctx.get('flows')
    if (!flows) throw new CanvasError('Canvas flows service is unavailable', 'HUA_CANVAS_OP_INVALID')
    if (typeof flows.status === 'function') {
      try {
        const run = flows.status(runId)
        for (const member of run.nodes) {
          const task = this.readTask(member)
          if (task && isRecoverableFlowTaskFailure(member, task) && task.status === 'downloading') {
            this.downloadRecoveries.set(task.id, { canvasId: run.canvasId, nodeId: member.nodeId, runId })
            await this.ctx.genTasks.cancel(task.id)
            return
          }
        }
      } catch (error) {
        if (!(error instanceof FlowError) || error.code !== 'HUA_FLOW_RUN_NOT_FOUND') throw error
      }
    }
    await flows.cancel(runId)
  }

  /** Select a specific output version or pass null to follow the latest successful version. */
  @Remote('selectOutput')
  selectOutput(request: SelectCanvasOutputRequest): void {
    const canvasId = CanvasIdSchema.parse(request.canvasId)
    this.ctx.canvas.get(canvasId)
    const nodeId = NodeIdSchema.parse(request.nodeId)
    const selected = SelectedOutputSchema.nullable().parse(request.selected)
    const flows = this.ctx.get('flows')
    if (!flows) throw new CanvasError('Canvas flows service is unavailable', 'HUA_CANVAS_OP_INVALID')
    const origin: CanvasOrigin = { author: 'person', clientId: this.ctx.invocation?.peer.id ?? 'local' }
    flows.selectOutput(canvasId, nodeId, selected, origin)
  }

  private appendTaskOutput(canvasId: CanvasId, nodeId: NodeId, runId: FlowRunId, task: GenTask): void {
    const node = this.ctx.canvas.read(canvasId).nodes.find(item => item.id === nodeId)
    if (!node || !('mediaView' in node.data)) {
      throw new FlowError('HUA_FLOW_TARGET_INVALID')
    }
    const { mediaView } = node.data
    if (mediaView.versions.some(version => version.taskId === task.id)) return
    const mediaIds = task.resources
      .filter(item => item.role === 'output')
      .toSorted((a, b) => a.ordinal - b.ordinal)
      .map(item => item.mediaId)
    if (!mediaIds.length) {
      throw new FlowError('HUA_FLOW_NO_OUTPUT')
    }
    const canvasYjs = this.ctx.get('canvasYjs')
    if (!canvasYjs) {
      throw new FlowError('HUA_FLOW_STORAGE_FAILED')
    }
    const versions = [...mediaView.versions, { taskId: task.id, mediaIds }]
    canvasYjs.transact(canvasId, { author: 'plan', planRunId: runId }, [{
      kind: 'write_node',
      node: { ...node, data: { ...node.data, mediaView: { ...mediaView, versions } } },
    }])
  }

  private canBackfillTaskOutput(node: { readonly data?: unknown } | undefined, task: GenTask): boolean {
    if (!node || !node.data || typeof node.data !== 'object' || !('mediaView' in node.data)) return false
    return task.resources.some(item => item.role === 'output')
  }

  private reconcileRecoveredTaskOutput(
    canvasId: CanvasId,
    nodeId: NodeId,
    runId: FlowRunId,
    task: GenTask,
  ): DownloadRecoveryError | undefined {
    const node = this.ctx.canvas.read(canvasId).nodes.find(item => item.id === nodeId)
    if (hasPersistedTaskOutput(node, task.id)) {
      this.recoveryErrors.delete(task.id)
      return undefined
    }
    try {
      this.appendTaskOutput(canvasId, nodeId, runId, task)
      this.recoveryErrors.delete(task.id)
      return undefined
    } catch (error) {
      const recorded: DownloadRecoveryError = {
        code: error instanceof FlowError ? error.code : 'HUA_FLOW_STORAGE_FAILED',
        ...(error instanceof Error && error.message ? { detail: error.message } : {}),
      }
      this.recoveryErrors.set(task.id, recorded)
      return recorded
    }
  }

  private emitRecoveryUpdate(canvasId: CanvasId, update: CanvasNodeRunStateUpdate): void {
    const listeners = this.recoverySubscribers.get(canvasId)
    if (!listeners) return
    for (const listener of listeners) listener(update)
  }

  private handleSettledDownloadRecovery(task: GenTask): void {
    const tracked = this.downloadRecoveries.get(task.id)
    const flows = this.ctx.get('flows')
    const latest = flows?.nodeState(task.origin.canvasId, task.origin.nodeId)
    if (!tracked) {
      if (!latest || !isRecoverableFlowTaskFailure(latest, task) || this.settledFlowTasks.has(task.id)) {
        return
      }
    }
    this.downloadRecoveries.delete(task.id)
    this.settledFlowTasks.delete(task.id)
    const canvasId = tracked?.canvasId ?? task.origin.canvasId
    const nodeId = tracked?.nodeId ?? task.origin.nodeId
    const runId = tracked?.runId ?? latest?.runId
    let recoveryError: DownloadRecoveryError | undefined
    if (task.status === 'succeeded' && runId) {
      recoveryError = this.reconcileRecoveredTaskOutput(canvasId, nodeId, runId, task)
    } else {
      this.recoveryErrors.delete(task.id)
    }
    if (latest && latest.genTaskId === task.id) {
      this.emitRecoveryUpdate(canvasId, projectNodeRunState(latest, task, recoveryError, recoveryError === undefined))
    }
  }

  private readTask(state: NodeRunState): GenTask | undefined {
    if (!state.genTaskId) return undefined
    const genTasks = this.ctx.get('genTasks')
    if (!genTasks || typeof genTasks.get !== 'function') return undefined
    return genTasks.get(state.genTaskId)
  }

  /** Return the latest flow run state for each node and group currently in the canvas. */
  @Remote('nodeRunStates')
  nodeRunStates(target: CanvasRunTarget): CanvasNodeRunStateUpdate[] {
    return this.currentRunStates(CanvasIdSchema.parse(target.canvasId), 'snapshot')
  }

  private currentRunStates(canvasId: CanvasId, source: 'snapshot' | 'subscription'): CanvasNodeRunStateUpdate[] {
    const flows = this.ctx.get('flows')
    if (!flows) return []
    const updates: CanvasNodeRunStateUpdate[] = []
    const nodes = this.ctx.canvas.read(canvasId).nodes
    const runGroupIds = new Set(nodes.filter(node => node.data.nodeType === 'flow_group' || node.data.nodeType === 'node_group').map(node => node.id))
    const parentOf = new Map(nodes.map(node => [node.id, node.frame.parentId]))
    const latestGroupRuns = new Map<string, FlowRunView>()
    for (const node of nodes) {
      const state = flows.nodeState(canvasId, node.id)
      if (!state) continue
      const task = this.readTask(state)
      let recoveryError = task ? this.recoveryErrors.get(task.id) : undefined
      let recoveredOutputPersisted = false
      // Opening the stream must not repeat a failed save from the snapshot request.
      const canRetrySave = source === 'snapshot' || !recoveryError
      if (task && isRecoverableFlowTaskFailure(state, task)) {
        if (task.status === 'downloading') {
          this.downloadRecoveries.set(task.id, { canvasId, nodeId: node.id, runId: state.runId })
        } else if (task.status === 'succeeded' && canRetrySave) {
          recoveryError = this.reconcileRecoveredTaskOutput(canvasId, node.id, state.runId, task)
          recoveredOutputPersisted = recoveryError === undefined
        }
      } else if (task && isRecoverableStorageFailure(state, task)) {
        if (hasPersistedTaskOutput(node, task.id)) {
          this.recoveryErrors.delete(task.id)
          recoveryError = undefined
          recoveredOutputPersisted = true
        } else if (canRetrySave && this.canBackfillTaskOutput(node, task)) {
          recoveryError = this.reconcileRecoveredTaskOutput(canvasId, node.id, state.runId, task)
          recoveredOutputPersisted = recoveryError === undefined
        }
      }
      updates.push(projectNodeRunState(state, task, recoveryError, recoveredOutputPersisted))
      let view: FlowRunView | undefined
      for (let parentId = node.frame.parentId; parentId; parentId = parentOf.get(parentId)) {
        if (!runGroupIds.has(parentId)) continue
        try {
          view ??= flows.status(state.runId)
        } catch (_missingRun) {
          // Skip historical run IDs that are no longer indexed in flows.status.
        }
        if (view && 'groupId' in view.target && view.target.groupId === parentId) {
          const existing = latestGroupRuns.get(parentId)
          if (
            !existing
            || view.createdAt > existing.createdAt
            || (view.createdAt === existing.createdAt && view.updatedAt >= existing.updatedAt)
          ) {
            latestGroupRuns.set(parentId, view)
          }
        }
      }
    }
    for (const view of latestGroupRuns.values()) {
      const projected = projectGroupRunState(view)
      if (projected) updates.push(projected)
    }
    return updates
  }

  /** Emit current node and group states, then committed updates until aborted. */
  @Remote({ mode: 'stream' })
  async *followRuns(target: CanvasRunTarget, signal: AbortSignal): RemoteStream<CanvasNodeRunStateUpdate> {
    const canvasId = CanvasIdSchema.parse(target.canvasId)
    const flows = this.ctx.get('flows')
    if (typeof flows?.observe === 'function') flows.observe(canvasId)
    const queue: CanvasNodeRunStateUpdate[] = []
    let wake: (() => void) | undefined
    const notify = (): void => {
      const resolve = wake
      wake = undefined
      resolve?.()
    }
    const disposeFlow = this.ctx.on('hua/canvas/run-state', (view: FlowRunView) => {
      if (view.canvasId !== canvasId) return
      const flows = this.ctx.get('flows')
      let pushed = false
      const groupUpdate = projectGroupRunState(view)
      if (groupUpdate) {
        queue.push(groupUpdate)
        pushed = true
      }
      for (const member of view.nodes) {
        const latest = flows?.nodeState(canvasId, member.nodeId)
        if (latest && latest.runId !== member.runId) continue
        const task = this.readTask(member)
        let recoveryError = task ? this.recoveryErrors.get(task.id) : undefined
        let recoveredOutputPersisted = false
        if (task && isRecoverableFlowTaskFailure(member, task) && task.status === 'succeeded') {
          recoveryError = this.reconcileRecoveredTaskOutput(canvasId, member.nodeId, member.runId, task)
          recoveredOutputPersisted = recoveryError === undefined
        } else if (task && isRecoverableStorageFailure(member, task)) {
          const node = this.ctx.canvas.read(canvasId).nodes.find(item => item.id === member.nodeId)
          if (hasPersistedTaskOutput(node, task.id)) {
            this.recoveryErrors.delete(task.id)
            recoveryError = undefined
            recoveredOutputPersisted = true
          } else if (this.canBackfillTaskOutput(node, task)) {
            recoveryError = this.reconcileRecoveredTaskOutput(canvasId, member.nodeId, member.runId, task)
            recoveredOutputPersisted = recoveryError === undefined
          }
        }
        queue.push(projectNodeRunState(member, task, recoveryError, recoveredOutputPersisted))
        pushed = true
      }
      if (pushed) notify()
    })
    const disposeTask = this.ctx.on('hua/task/updated', (task: GenTask) => {
      const pausedResult = task.cloudDisplay && (task.status === 'failed' || task.status === 'unknown')
      if (!isActiveTaskStage(task.status) && !pausedResult) return
      if (task.origin.canvasId !== canvasId) return
      const flows = this.ctx.get('flows')
      const latest = flows?.nodeState(canvasId, task.origin.nodeId)
      if (!latest || latest.genTaskId !== task.id) return
      const activeRun = latest.status === 'running'
      const activeDownloadRecovery = task.status === 'downloading' && isRecoverableFlowTaskFailure(latest, task)
      if (!activeRun && !activeDownloadRecovery && !(pausedResult && latest.status === task.status)) return
      if (activeDownloadRecovery) {
        this.downloadRecoveries.set(task.id, { canvasId, nodeId: latest.nodeId, runId: latest.runId })
      }
      queue.push(projectNodeRunState(latest, task))
      notify()
    })
    const onRecoverySettled = (update: CanvasNodeRunStateUpdate): void => {
      queue.push(update)
      notify()
    }
    let listeners = this.recoverySubscribers.get(canvasId)
    if (!listeners) {
      listeners = new Set()
      this.recoverySubscribers.set(canvasId, listeners)
    }
    listeners.add(onRecoverySettled)
    const onAbort = (): void => { notify() }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      // A recovered run can settle after nodeRunStates but before this subscription.
      // Register first so commits during delivery of the initial states stay queued.
      const initial = signal.aborted ? [] : this.currentRunStates(canvasId, 'subscription')
      for (const state of initial) {
        if (signal.aborted) return
        yield state
      }
      while (!signal.aborted) {
        const item = queue.shift()
        if (item) {
          yield item
          continue
        }
        await new Promise<void>(resolve => { wake = resolve })
      }
    } finally {
      disposeFlow()
      disposeTask()
      listeners.delete(onRecoverySettled)
      if (!listeners.size) this.recoverySubscribers.delete(canvasId)
      signal.removeEventListener('abort', onAbort)
    }
  }

  /** Submit once per gesture. TSK validates and persists the model draft before dispatch. */
  @Remote('run')
  run(request: RunImage): ImageTask {
    const canvasId = CanvasIdSchema.parse(request.canvasId)
    this.ctx.canvas.get(canvasId)
    const nodeId = NodeIdSchema.parse(request.nodeId)
    const model = ModelKeySchema.parse(request.model)
    const spec = this.ctx.generation.models.get(model)
    if (spec.kind !== 'image') throw new CanvasError('Expected image model', 'HUA_CANVAS_OP_INVALID')
    const { prompt, params, size, quality } = request
    const rawParams: Record<string, unknown> = {
      ...(params ?? {}),
      ...(size !== undefined ? { size } : {}),
      ...(quality !== undefined ? { quality } : {}),
      prompt,
    }
    const parsed = spec.paramsSchema.safeParse(rawParams)
    if (!parsed.success) {
      throw new CanvasError(parsed.error.issues[0]?.message ?? 'Invalid model parameters', 'HUA_CANVAS_OP_INVALID')
    }
    return this.project(this.ctx.genTasks.create({
      draft: { model, params: { ...parsed.data } },
      origin: { kind: 'canvas_node', canvasId, nodeId, initiator: { author: 'person' } },
      source: this.ctx.connections.resolveSource('image', String(model)),
      idempotencyKey: request.key,
    }))
  }

  /** Refresh a task without exposing provider payloads or unrelated canvas results. */
  @Remote('read')
  read(target: ImageTarget): ImageTask {
    const task = this.ctx.genTasks.get(target.taskId)
    if (!task || task.origin.canvasId !== target.canvasId || task.origin.nodeId !== target.nodeId
      || task.origin.initiator.author !== 'person') throw new CanvasError('Task not found for node', 'HUA_CANVAS_NODE_NOT_FOUND')
    return this.project(task)
  }

  private project(task: GenTask): ImageTask {
    const mediaIds = task.resources.filter(item => item.role === 'output').map(item => item.mediaId)
    if (task.status === 'succeeded' && (!mediaIds.length || mediaIds.some(id => !this.ctx.mediaStore.get(id)?.mime.startsWith('image/')))) {
      throw new CanvasError('Image output unavailable', 'HUA_CANVAS_STORAGE_FAILED')
    }
    return { id: task.id, status: task.status, mediaIds }
  }
}

/** Install the desktop image operations when their Host services are ready. */
export function apply(ctx: Context): void {
  ctx.plugin(CanvasImages)
  ctx.inject(['connection', 'mediaStore'], scope => {
    scope.effect(() => scope.connection.fetch.register({
      path: CANVAS_UPLOAD_PATH, methods: ['POST'], requestBody: 'streaming',
      async fetch(request) {
        if (!request.body) return new Response(null, { status: 400 })
        try {
          const media = await scope.mediaStore.importStream(ReadableStream.from(request.body), {
            purpose: 'upload', signal: request.signal,
          })
          const kind = media.mime.split('/')[0]
          if (kind !== 'image' && kind !== 'video' && kind !== 'audio') return new Response(null, { status: 415 })
          return Response.json({ mediaObjectId: media.id, kind, mimeType: media.mime,
            ...(media.width !== null && { width: media.width }), ...(media.height !== null && { height: media.height }),
            ...(media.durationMs !== null && { durationMs: media.durationMs }),
          })
        } catch (error) {
          if (!(error instanceof MediaError)) throw error
          return Response.json({ code: error.code }, { status: 400 })
        }
      },
    }), 'hua canvas media upload')
  })
}
