import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { Remote, TypertRemoteService, type RemoteStream } from '@deepseek-ai/dsh-typert-protocol'
import { CanvasError, type CanvasOrigin } from '@hua/canvas'
import type {} from '@hua/connections'
import {
  CanvasIdSchema,
  ModelKeySchema,
  NodeIdSchema,
  NodePatchSchema,
  SelectedOutputSchema,
  type NodePatch,
} from '@hua/contracts'
import type { FlowRunId, FlowRunView, NodeRunState } from '@hua/flows'
import type { GenTask } from '@hua/gen-tasks'
import { GenerationError } from '@hua/generation'
import type {} from '@hua/media-store'
import { z } from 'zod'
import { reconcileModelParams, validateModelParams } from './model-params.ts'
import type {
  CancelCanvasRunRequest,
  CanvasFlowRunHandle,
  CanvasNodeRunStateUpdate,
  CanvasNodeRunStatus,
  CanvasRunTarget,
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
  ReconcileModelParamsRequest,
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
    ...(request.model !== undefined ? { model: request.model } : {}),
    ...(request.params !== undefined ? { params: request.params } : {}),
    ...(request.selectedOutput !== undefined ? { selectedOutput: request.selectedOutput } : {}),
  })
}

function isActiveTaskStage(status: GenTask['status']): status is 'queued' | 'submitting' | 'running' | 'downloading' {
  return status === 'queued' || status === 'submitting' || status === 'running' || status === 'downloading'
}

function projectNodeRunState(state: NodeRunState, task?: GenTask): CanvasNodeRunStateUpdate {
  const status: CanvasNodeRunStatus = state.status === 'running' && task && isActiveTaskStage(task.status)
    ? task.status
    : state.status
  const errorCode = state.errorCode ?? task?.errorCode
  const error = state.errorDetail ?? task?.errorDetail
  const updatedAt = task && task.updatedAt > state.updatedAt ? task.updatedAt : state.updatedAt
  return {
    nodeId: state.nodeId,
    runId: state.runId,
    status,
    createdAt: state.createdAt,
    updatedAt,
    ...(error !== undefined ? { error } : {}),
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

const GroupKindSchema = z.enum(['flow_group', 'node_group'])

/** The Client cannot choose the initiator, connection source or result URLs. */
export class CanvasImages extends TypertRemoteService {
  static inject = ['remoteAccess', 'typert', 'typertGateway', 'canvas', 'generation', 'connections', 'genTasks', 'mediaStore']

  constructor(ctx: Context) {
    super(ctx, 'canvasImagesRemote', { namespace: 'canvasImages' })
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
        hasConnection,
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
    const origin: CanvasOrigin = { author: 'person', clientId: this.ctx.invocation?.peer.id ?? 'local' }
    const run = flows.run(canvasId, { nodeId }, origin)
    return { id: run.id, createdAt: run.createdAt }
  }

  /** Start a flow_group DAG run under the authenticated person origin. */
  @Remote('runGroup')
  runGroup(request: RunCanvasGroupRequest): CanvasFlowRunHandle {
    const canvasId = CanvasIdSchema.parse(request.canvasId)
    this.ctx.canvas.get(canvasId)
    const groupId = NodeIdSchema.parse(request.groupId)
    const flows = this.ctx.get('flows')
    if (!flows) throw new CanvasError('Canvas flows service is unavailable', 'HUA_CANVAS_OP_INVALID')
    const origin: CanvasOrigin = { author: 'person', clientId: this.ctx.invocation?.peer.id ?? 'local' }
    const run = flows.run(canvasId, { groupId }, origin)
    return { id: run.id, createdAt: run.createdAt }
  }

  /** Request cancellation of an active flow run via ctx.flows.cancel. */
  @Remote('cancelRun')
  async cancelRun(request: CancelCanvasRunRequest): Promise<void> {
    const runId = brandString<FlowRunId>(z.string().min(1).parse(request.runId))
    const flows = this.ctx.get('flows')
    if (!flows) throw new CanvasError('Canvas flows service is unavailable', 'HUA_CANVAS_OP_INVALID')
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

  private readTask(state: NodeRunState): GenTask | undefined {
    if (!state.genTaskId) return undefined
    const genTasks = this.ctx.get('genTasks')
    if (!genTasks || typeof genTasks.get !== 'function') return undefined
    return genTasks.get(state.genTaskId)
  }

  /** Return the latest flow run state for each node and flow_group currently in the canvas. */
  @Remote('nodeRunStates')
  nodeRunStates(target: CanvasRunTarget): CanvasNodeRunStateUpdate[] {
    const canvasId = CanvasIdSchema.parse(target.canvasId)
    const flows = this.ctx.get('flows')
    if (!flows) return []
    const updates: CanvasNodeRunStateUpdate[] = []
    const nodes = this.ctx.canvas.read(canvasId).nodes
    const flowGroupIds = new Set(nodes.filter(node => node.data.nodeType === 'flow_group').map(node => node.id))
    const latestGroupRuns = new Map<string, FlowRunView>()
    for (const node of nodes) {
      const state = flows.nodeState(canvasId, node.id)
      if (!state) continue
      updates.push(projectNodeRunState(state, this.readTask(state)))
      const parentId = node.frame.parentId
      if (parentId && flowGroupIds.has(parentId)) {
        let view: FlowRunView | undefined
        try {
          view = flows.status(state.runId)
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

  /** Stream committed per-node and flow_group run-state updates for one canvas until aborted. */
  @Remote({ mode: 'stream' })
  async *followRuns(target: CanvasRunTarget, signal: AbortSignal): RemoteStream<CanvasNodeRunStateUpdate> {
    const canvasId = CanvasIdSchema.parse(target.canvasId)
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
        queue.push(projectNodeRunState(member, this.readTask(member)))
        pushed = true
      }
      if (pushed) notify()
    })
    const disposeTask = this.ctx.on('hua/task/updated', (task: GenTask) => {
      if (!isActiveTaskStage(task.status)) return
      if (task.origin.kind !== 'canvas_node' || task.origin.canvasId !== canvasId) return
      const flows = this.ctx.get('flows')
      const latest = flows?.nodeState(canvasId, task.origin.nodeId)
      if (!latest || latest.status !== 'running' || latest.genTaskId !== task.id) return
      queue.push(projectNodeRunState(latest, task))
      notify()
    })
    const onAbort = (): void => { notify() }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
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
}
