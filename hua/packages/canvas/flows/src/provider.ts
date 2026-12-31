/** Host execution for individual generators and flow groups. */
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type { CanvasOrigin, CanvasSnapshot } from '@hua/canvas'
import type {} from '@hua/canvas-yjs'
import type {} from '@hua/connections'
import { TaskOriginSchema } from '@hua/contracts'
import { GenTaskError, type GenTask } from '@hua/gen-tasks'
import { withCanvasDefaults, quoteStillValid, taskQuote, validateLocalReferenceVideo, type CostEstimate, type MediaInput } from '@hua/generation'
import type { CanvasId, GenTaskId, NodeId } from '@hua/ids'
import {
  FlowError,
  type FlowApproval,
  type FlowErrorCode,
  type FlowRunId,
  type FlowRunView,
  type Flows,
  type NodeApproval,
  type NodeRunState,
  type NodeTaskInput,
} from './contract.ts'
import { checkSelection, effectiveOutput, plannedInputs, planNodeMediaInputs } from './media.ts'
import { dependencyLookup } from './dependencies.ts'
import { trackFreshness } from './freshness.ts'
import { planGroup } from './graph.ts'
import { FlowStore, type ReservedEstimate } from './store.ts'

function taskOrigin(canvasId: CanvasId, nodeId: NodeId, origin: CanvasOrigin) {
  // TSK accepts only identifiable people and Agent calls as billing initiators.
  if (origin.author === 'plan') throw new FlowError('HUA_FLOW_TARGET_INVALID')
  return TaskOriginSchema.parse({
    kind: 'canvas_node', canvasId, nodeId,
    initiator: origin.author === 'person' ? { author: 'person' } : origin,
  })
}

function matches(run: FlowRunView, nodeId: NodeId, task: GenTask): boolean {
  return run.canvasId === task.origin.canvasId && nodeId === task.origin.nodeId &&
    task.idempotencyKey === `${run.id}:${nodeId}`
}

function appendOutput(ctx: Context, snapshot: CanvasSnapshot, runId: FlowRunId, task: GenTask): void {
  const node = snapshot.nodes.find(item => item.id === task.origin.nodeId)
  if (!node || !('mediaView' in node.data)) throw new FlowError('HUA_FLOW_TARGET_INVALID')
  const { mediaView } = node.data
  // A restart can replay settlement after the canvas commit but before the run commit.
  if (mediaView.versions.some(version => version.taskId === task.id)) return
  const mediaIds = task.resources.filter(item => item.role === 'output').toSorted((a, b) => a.ordinal - b.ordinal)
    .map(item => item.mediaId)
  if (!mediaIds.length) throw new FlowError('HUA_FLOW_NO_OUTPUT')
  const versions = [...mediaView.versions, { taskId: task.id, mediaIds }]
  ctx.canvasYjs.transact(snapshot.id, { author: 'plan', planRunId: runId }, [{
    kind: 'write_node', node: { ...node, data: { ...node.data, mediaView: { ...mediaView, versions } } },
  }])
}

/**
 * Reject unsupported references before any upstream node can incur a charge.
 * @param snapshot - Canvas state used to plan the run.
 * @param nodeIds - Only members scheduled for this run.
 * @param ctx - Host used for checking available relay connections.
 */
export function validatePlanReferences(snapshot: CanvasSnapshot, nodeIds: readonly NodeId[], ctx: Context): void {
  const members = new Set(nodeIds)
  for (const { id, data } of snapshot.nodes) {
    if (members.has(id) && data.nodeType === 'video_generation' && data.model && data.mediaSlots.referenceVideos?.length) {
      validateLocalReferenceVideo(data.model, ctx.generation.spec(data.model).capabilities, ctx)
    }
  }
}

type PlannedInput = NodeTaskInput | ((signal: AbortSignal) => Promise<NodeTaskInput>)

/**
 * @param ctx - Host model, connection, and media services (callers invoking the deferred continuation function must inject mediaDerive and mediaStore).
 * @param snapshot - Canvas state used for pricing or submission.
 * @param nodeId - Generation target.
 * @returns The draft and billing source, deferred for video continuation.
 */
export function resolveNodeTaskInput(ctx: Context, snapshot: CanvasSnapshot, nodeId: NodeId): PlannedInput {
  return planTaskInput(ctx, snapshot, nodeId)
}

/**
 * @param ctx - Host model and connection services.
 * @param snapshot - Saved canvas used for pricing.
 * @param nodeId - Generation target.
 * @param predecessors - Generators scheduled before this node in the same run.
 * @returns The billing source, available task inputs and any video awaiting tail-frame extraction.
 */
export function resolveNodeQuoteInput(ctx: Context, snapshot: CanvasSnapshot, nodeId: NodeId, predecessors: readonly NodeId[]) {
  const scheduled = new Set(predecessors)
  const pending = new Set(snapshot.edges.filter(edge => edge.target === nodeId && edge.kind !== 'reference'
    && scheduled.has(edge.source)).map(edge => edge.source))
  for (const node of snapshot.nodes) {
    if (!('mediaView' in node.data)) pending.delete(node.id)
  }
  const { source, draft, inputs } = nodeInputs(ctx, snapshot, nodeId, pending)
  return Array.isArray(inputs)
    ? { source, draft: { ...draft, media: inputs } }
    : { source, draft, continuation: inputs.continuation }
}

function nodeInputs(ctx: Context, snapshot: CanvasSnapshot, nodeId: NodeId, pending?: ReadonlySet<NodeId>) {
  const data = snapshot.nodes.find(node => node.id === nodeId)?.data
  if (!data || !('mediaView' in data) || !data.model) throw new FlowError('HUA_FLOW_TARGET_INVALID')
  if (data.mediaSlots.referenceVideos?.length) validateLocalReferenceVideo(data.model, ctx.generation.spec(data.model).capabilities, ctx)
  const kind = data.nodeType === 'image_generation' ? 'image' : 'video'
  const source = ctx.connections.resolveSource(kind, data.model)
  const draft = {
    model: data.model, params: { ...data.params, prompt: data.prompt },
    ...(kind === 'video' && snapshot.realPersonMode && { realPersonMode: true }),
  }
  const inputs = planNodeMediaInputs(ctx, snapshot, nodeId, pending)
  return { source, draft, inputs }
}

function planTaskInput(ctx: Context, snapshot: CanvasSnapshot, nodeId: NodeId, frame?: MediaInput): PlannedInput {
  const { source, draft, inputs } = nodeInputs(ctx, snapshot, nodeId)
  const dependencies = dependencyLookup(snapshot)(nodeId)
  const ready = (media: MediaInput[]): NodeTaskInput => ({
    request: { source, draft: { ...draft, media } }, dependencies,
  })
  if (Array.isArray(inputs)) return ready(inputs)
  const withFrame = (image: MediaInput) => ({ ...ready(inputs.withFrame(image)), continuation: inputs.continuation })
  return frame ? withFrame(frame) : async signal => withFrame(await inputs.derive(signal))
}

// No await between checking the live inputs and binding the task. The frame is
// reusable only for the same upstream node and selected video.
function approvedInput(ctx: Context, snapshot: CanvasSnapshot, nodeId: NodeId, approval: NodeApproval): NodeTaskInput {
  const { input, config, estimate } = approval
  const frame = input.continuation ? input.request.draft.media?.[0] : undefined
  try {
    const current = planTaskInput(ctx, snapshot, nodeId, frame)
    if (typeof current === 'function' || !isDeepStrictEqual(current, input)) throw new FlowError('HUA_FLOW_INPUT_CHANGED')
    const validated = ctx.generation.validate(current.request.draft)
    const cloud = current.request.source === 'cloud'
    const priced = cloud ? estimate.cloud : estimate.direct || isDeepStrictEqual(ctx.generation.estimate(validated), estimate)
    if (!isDeepStrictEqual(validated.config, config) || !priced) throw new FlowError('HUA_FLOW_INPUT_CHANGED')
    return cloud || estimate.direct ? { ...current, request: { ...current.request, quote: estimate } } : current
  } catch (cause) {
    if (cause instanceof FlowError && cause.code === 'HUA_FLOW_INPUT_CHANGED') throw cause
    throw new FlowError('HUA_FLOW_INPUT_CHANGED', { cause })
  }
}

const APPROVAL_CHANGED_DETAIL = '节点输入、账号或计价条件已变化，或费用上涨，请重新估价并确认。'

function stripUndefinedValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripUndefinedValue)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, entry]) => entry !== undefined)
        .map(([key, entry]) => [key, stripUndefinedValue(entry)]),
    )
  }
  return value
}

function stripUndefinedRecord(params: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(params)
      .filter(([, entry]) => entry !== undefined)
      .map(([key, entry]) => [key, stripUndefinedValue(entry)]),
  )
}

function currentPriceSpec(ctx: Context, validated: ReturnType<Context['generation']['validate']>) {
  return typeof ctx.generation.priceSpec === 'function' ? ctx.generation.priceSpec(validated) : undefined
}

// 组内媒体由本次运行生成，审批时只能绑定来源。组外输入同时绑定具体媒体。
function approvedDependencies(inputs: NodeTaskInput['dependencies'], generating: ReadonlySet<NodeId>) {
  return inputs.map(item => generating.has(item.source) ? { ...item, mediaIds: [] } : item)
}

function reserveFlowApproval(
  ctx: Context,
  snapshot: CanvasSnapshot,
  members: readonly { readonly nodeId: NodeId; readonly predecessors: readonly NodeId[] }[],
  flow: FlowApproval,
  singleInput?: PlannedInput,
): ReadonlyMap<NodeId, ReservedEstimate> {
  const reservations = new Map<NodeId, ReservedEstimate>()
  const dependencies = dependencyLookup(snapshot)
  const generating = new Set(members.map(member => member.nodeId))
  for (const { nodeId, predecessors } of members) {
    const approved = flow.estimates.get(nodeId)
    const data = snapshot.nodes.find(node => node.id === nodeId)?.data
    if (!approved || !data || !('mediaView' in data) || !data.model) {
      throw new FlowError('HUA_FLOW_TARGET_INVALID')
    }
    const kind = data.nodeType === 'image_generation' ? 'image' : 'video'
    const source = ctx.connections.resolveSource(kind, data.model)
    if (Boolean(approved.cloud) !== (source === 'cloud')
      || (approved.model !== undefined && approved.model !== data.model)) {
      throw new FlowError('HUA_FLOW_INPUT_CHANGED')
    }
    const currency = approved.currency.trim()
    const draftParams = stripUndefinedRecord({ ...data.params, prompt: data.prompt })
    const planned = predecessors.length === 0 ? (singleInput ?? resolveNodeTaskInput(ctx, snapshot, nodeId)) : undefined
    const draft = planned && typeof planned !== 'function'
      ? planned.request.draft
      : { model: data.model, params: draftParams }
    const validated = ctx.generation.validate(draft)
    const params = stripUndefinedRecord(validated.params)
    if (approved.params !== undefined && !isDeepStrictEqual(stripUndefinedRecord(approved.params), params)) {
      throw new FlowError('HUA_FLOW_INPUT_CHANGED')
    }
    const input = {
      model: data.model,
      mediaSlots: data.mediaSlots,
      dependencies: approvedDependencies(dependencies(nodeId), generating),
      draftParams,
      ...(data.nodeType === 'video_generation' && snapshot.realPersonMode && { realPersonMode: true }),
      params,
    }
    const budget = {
      ...(approved.direct && { direct: true as const }),
      amount: approved.amount,
      currency,
      ...(approved.spec && { spec: approved.spec }),
    }
    if (!approved.cloud) {
      reservations.set(nodeId, { ...budget, byok: input })
      continue
    }
    const modelSpec = currentPriceSpec(ctx, validated)
    if (approved.spec && modelSpec && Object.entries(approved.spec).some(([key, value]) => modelSpec[key] !== value)) {
      throw new FlowError('HUA_FLOW_INPUT_CHANGED')
    }
    reservations.set(nodeId, {
      ...budget,
      cloud: {
        ...input,
        ...approved.cloud,
        ...(modelSpec && { priceSpec: modelSpec }),
        metrics: approved.metrics,
      },
    })
  }
  return reservations
}

// Quote the resolved inputs for manual runs and recheck approved group prices.
function withCloudQuote(ctx: Context, input: PlannedInput, direct: () => boolean): PlannedInput {
  const quoted = async (ready: NodeTaskInput, signal: AbortSignal): Promise<NodeTaskInput> => {
    if (ready.request.source !== 'cloud') return ready
    try {
      const quote = await ctx.generation.quote(ctx.generation.validate(ready.request.draft), 'cloud', signal, direct())
      return { ...ready, request: { ...ready.request, quote } }
    } catch (cause) {
      throw new FlowError('HUA_FLOW_TASK_FAILED', { cause })
    }
  }
  if (typeof input === 'function') return async signal => quoted(await input(signal), signal)
  return input.request.source === 'cloud' && !input.request.quote ? signal => quoted(input, signal) : input
}

function runSnapshot(ctx: Context, run: FlowRunView, nodeId: NodeId) {
  const saved = ctx.canvas.read(run.canvasId)
  return run.origin.author === 'agent' ? withCanvasDefaults(saved, ctx.generation.models, new Set([nodeId])) : saved
}

function reservedRequest(
  ctx: Context,
  reserved: ReservedEstimate,
  input: NodeTaskInput,
  run: FlowRunView,
  nodeId: NodeId,
): NodeTaskInput['request'] | undefined {
  const validated = ctx.generation.validate(input.request.draft)
  const expected = reserved.cloud ?? reserved.byok
  if (!expected) return undefined
  const snapshot = runSnapshot(ctx, run, nodeId)
  const data = snapshot.nodes.find(node => node.id === nodeId)?.data
  if (!data || !('mediaSlots' in data) || data.model !== expected.model
    || !isDeepStrictEqual(data.mediaSlots, expected.mediaSlots)
    || !isDeepStrictEqual(stripUndefinedRecord({ ...data.params, prompt: data.prompt }), expected.draftParams)
    || !isDeepStrictEqual(dependencyLookup(snapshot)(nodeId), input.dependencies)) return undefined
  const generating = new Set(run.nodes.map(node => node.nodeId))
  const dependencies = approvedDependencies(input.dependencies, generating)
  if (!isDeepStrictEqual(dependencies, expected.dependencies)) return undefined
  if (input.request.draft.realPersonMode !== expected.realPersonMode
    || (data.nodeType === 'video_generation' && !!snapshot.realPersonMode !== !!expected.realPersonMode)) return undefined
  if (input.request.draft.model !== expected.model || validated.model !== expected.model) return undefined
  const draftParams = stripUndefinedRecord(input.request.draft.params ?? {})
  const resolvedParams = stripUndefinedRecord(validated.params)
  if (!isDeepStrictEqual(draftParams, expected.draftParams)
    || !isDeepStrictEqual(resolvedParams, expected.params)) return undefined
  if (reserved.direct && !reserved.cloud) {
    if (input.request.source !== 'byok') return undefined
    return { ...input.request, quote: { direct: true, currency: reserved.currency, amount: reserved.amount, metrics: {} } }
  }
  const estimate = input.request.quote ?? ctx.generation.estimate(validated)
  if (estimate.currency.trim() !== reserved.currency) return undefined
  if (!reserved.cloud) {
    return input.request.source !== 'cloud' && !estimate.cloud && estimate.amount <= reserved.amount ? input.request : undefined
  }
  const { cloud } = estimate
  if (input.request.source !== 'cloud' || !cloud) return undefined
  if (!isDeepStrictEqual(currentPriceSpec(ctx, validated), reserved.cloud.priceSpec)) return undefined
  if (reserved.direct) {
    return estimate.direct && cloud.accountId === reserved.cloud.accountId && cloud.environment === reserved.cloud.environment
      ? { ...input.request, quote: { ...estimate, amount: reserved.amount, metrics: reserved.cloud.metrics ?? estimate.metrics } }
      : undefined
  }
  const { accountId, environment, priceVersion, expiresAt } = reserved.cloud
  const approved: CostEstimate = {
    amount: reserved.amount, currency: reserved.currency, metrics: reserved.cloud.metrics ?? estimate.metrics,
    cloud: { accountId, environment, priceVersion, expiresAt }, ...(reserved.spec && { spec: reserved.spec }),
  }
  if (!quoteStillValid(approved, estimate)) return undefined
  return { ...input.request, quote: taskQuote(approved, estimate) }
}

/**
 * @param ctx - Host providers used to execute and persist runs.
 * @param groupConcurrency - Maximum in-flight members per group run.
 * @param recoverOnStartup - Resume existing reservations only on a Host that can submit them.
 */
export function installFlows(ctx: Context, groupConcurrency: number, recoverOnStartup: boolean): void {
  const store = new FlowStore(ctx.huaDb)
  const restored = store.settleRestoredReservations()
  const pumping = new Set<FlowRunId>()
  const cancelling = new Map<FlowRunId, Promise<void>>()

  const deriving = new Map<string, AbortController>()
  ctx.effect(() => () => {
    for (const controller of deriving.values()) controller.abort()
    deriving.clear()
  }, 'flows tail frames')

  const { status, nodeState, publish, refresh, observe } = trackFreshness(ctx, store)

  function finish(...args: Parameters<FlowStore['finish']>): void {
    if (!store.finish(...args)) return
    const [run, , outcome] = args
    if (outcome === 'succeeded') refresh(ctx.canvas.read(run.canvasId), run.id)
    else publish(run.id)
  }

  function settle(run: FlowRunView, member: NodeRunState, task: GenTask): void {
    const { nodeId } = member
    if (member.status !== 'running' || member.genTaskId !== task.id ||
        !matches(run, nodeId, task)) return
    switch (task.status) {
      case 'queued':
      case 'submitting':
      case 'running':
      case 'downloading':
        return
      case 'succeeded':
        try {
          const snapshot = ctx.canvas.read(run.canvasId)
          observe(snapshot)
          appendOutput(ctx, snapshot, run.id, task)
        } catch (error) {
          finish(run, nodeId, 'failed', error instanceof FlowError ? error.code : 'HUA_FLOW_STORAGE_FAILED')
          return
        }
        finish(run, nodeId, 'succeeded')
        break
      case 'failed':
        finish(run, nodeId, 'failed', 'HUA_FLOW_TASK_FAILED')
        break
      case 'cancelled':
      case 'unknown':
        finish(run, nodeId, task.status)
        break
    }
  }

  function submit(run: FlowRunView, nodeId: NodeId, initial?: PlannedInput): void {
    let input: PlannedInput
    try {
      if (initial) input = initial
      else {
        const snapshot = runSnapshot(ctx, run, nodeId)
        const planned = plannedInputs(snapshot, [{ nodeId, predecessors: [] }]).get(nodeId)
        if (planned) store.updatePlannedInput(run.id, nodeId, planned)
        input = withCloudQuote(ctx, resolveNodeTaskInput(ctx, snapshot, nodeId), () => store.direct(run.id, nodeId))
      }
    } catch (error) {
      finish(run, nodeId, 'failed', error instanceof FlowError ? error.code : 'HUA_FLOW_TASK_FAILED')
      return
    }
    if (cancelling.has(run.id)) {
      finish(run, nodeId, 'cancelled')
      return
    }
    if (typeof input !== 'function') {
      createTask(run, nodeId, input, !!initial)
      return
    }
    const key = `${run.id}:${nodeId}`
    const controller = new AbortController()
    deriving.set(key, controller)
    if (!initial) publish(run.id)
    void input(controller.signal).then(complete, (error: unknown) => {
      complete(undefined, error instanceof FlowError && error.code === 'HUA_FLOW_TASK_FAILED' ? error.code : 'HUA_FLOW_TAIL_FRAME_FAILED')
    }).catch((error: unknown) => {
      ctx.logger.error('Failed to commit prepared input', run.id, nodeId, error)
    })

    function complete(ready: NodeTaskInput | undefined, failure: FlowErrorCode = 'HUA_FLOW_TAIL_FRAME_FAILED'): void {
      if (controller.signal.aborted || cancelling.has(run.id)) return
      deriving.delete(key)
      if (ready) createTask(run, nodeId, ready, false)
      else finish(run, nodeId, 'failed', failure)
      pump(run.id)
    }
  }

  function createTask(run: FlowRunView, nodeId: NodeId, input: NodeTaskInput, immediate: boolean): void {
    const firstFrame = input.continuation ? input.request.draft.media?.[0]?.mediaObjectId : undefined
    const reserved = store.recordInputs(run.id, nodeId, input.dependencies, firstFrame)
    let task: GenTask
    try {
      const request = reserved ? reservedRequest(ctx, reserved, input, run, nodeId) : input.request
      if (!request) {
        finish(run, nodeId, 'failed', 'HUA_FLOW_INPUT_CHANGED', APPROVAL_CHANGED_DETAIL)
        return
      }
      const owner = taskOrigin(run.canvasId, nodeId, run.origin)
      const upstreamTaskIds = store.upstreamTasks(run, nodeId)
      const selectedServiceId = run.nodes.find(node => node.nodeId === nodeId)?.plannedInput?.selectedServiceId
      task = ctx.genTasks.create({
        ...(selectedServiceId && { selectedServiceId }),
        ...request, origin: owner, idempotencyKey: `${run.id}:${nodeId}`,
        ...(upstreamTaskIds.length && { upstreamTaskIds }),
      })
    } catch (cause) {
      if (cause instanceof GenTaskError && cause.code === 'HUA_TASK_CANCELLED') {
        finish(run, nodeId, 'cancelled')
        return
      }
      finish(run, nodeId, 'failed', 'HUA_FLOW_TASK_FAILED')
      if (immediate && cause instanceof GenTaskError && cause.code === 'HUA_TASK_APPROVAL_REQUIRED') {
        throw new FlowError('HUA_FLOW_TARGET_INVALID', { cause })
      }
      if (immediate) throw new FlowError('HUA_FLOW_TASK_FAILED', { cause })
      return
    }
    store.bind(run.id, nodeId, task.id)
    publish(run.id)
    // A synchronous task listener can settle before the task ID is bound.
    const current = ctx.genTasks.get(task.id) ?? task
    const latest = store.status(run.id)
    const member = latest.nodes.find(node => node.nodeId === nodeId)
    if (member) settle(latest, member, current)
  }

  function pump(id: FlowRunId): void {
    if (pumping.has(id)) return
    const initial = store.status(id)
    if (initial.status !== 'running' || !('groupId' in initial.target)) return
    pumping.add(id)
    try {
      const plan = store.plan(initial)
      while (true) {
        const run = store.status(id)
        if (run.status !== 'running' || run.nodes.filter(node => node.status === 'running').length >= groupConcurrency) return
        const states = new Map(run.nodes.map(node => [node.nodeId, node.status]))
        const next = plan.find(member => states.get(member.nodeId) === 'queued' &&
          member.predecessors.every(source => states.get(source) === 'succeeded'))
        if (!next) return
        const { nodeId } = next
        if (!store.activate(id, nodeId)) return
        submit(run, nodeId)
      }
    } finally {
      pumping.delete(id)
    }
  }

  // Once a submission has been sent, TSK needs its receipt before it can cancel.
  const awaitingReceipt = new Set<GenTaskId>()

  async function cancelTask(id: GenTaskId): Promise<void> {
    const before = ctx.genTasks.get(id)
    // A successful receipt already owns the download. A flow stop must not discard it.
    if (before?.status === 'downloading') return
    try {
      await ctx.genTasks.cancel(id)
    } catch (error) {
      if (!(error instanceof GenTaskError && error.code === 'HUA_TASK_STATE_CONFLICT')) throw error
      const current = ctx.genTasks.get(id)
      if (!current) throw error
      if (current.status === 'submitting') {
        awaitingReceipt.add(id)
        return
      }
      if (current.status === 'running' || current.status === 'queued') {
        if (current.status === before?.status) throw error
        await ctx.genTasks.cancel(id)
      }
    }
  }

  function reportCancellationFailure(id: GenTaskId | FlowRunId): void {
    ctx.logger('hua-flows').warn('流程取消未确认，请检查任务状态并重试', { id })
  }

  ctx.on('hua/task/updated', task => {
    if (task.status === 'submitting' || !awaitingReceipt.delete(task.id)) return
    if (task.status === 'running') {
      void cancelTask(task.id).catch(() => { reportCancellationFailure(task.id) })
    }
  })

  function cancelPreparation(run: FlowRunView, nodeId: NodeId) {
    const key = `${run.id}:${nodeId}`
    const controller = deriving.get(key)
    if (!controller) throw new FlowError('HUA_FLOW_STORAGE_FAILED')
    deriving.delete(key)
    controller.abort()
    finish(run, nodeId, 'cancelled')
  }

  function stopDownstream(current: FlowRunView) {
    const related = new Set<FlowRunId>()
    ctx.emit('hua/canvas/run-cancel-requested', current, related)
    related.delete(current.id)
    if (!related.size) return
    // 链上的其他运行只停止新提交，已发出的请求继续等待回执。
    const active = store.active({ canvasId: current.canvasId }).filter(run => related.has(run.id))
    ctx.huaDb.transaction(db => {
      for (const run of active) {
        for (const node of run.nodes) {
          if (node.status === 'running') ctx.genTasks.blockSubmission(db, `${run.id}:${node.nodeId}`)
        }
      }
    })
    for (const run of active) {
      for (const node of run.nodes) {
        if (deriving.has(`${run.id}:${node.nodeId}`)) cancelPreparation(run, node.nodeId)
      }
    }
  }

  ctx.on('hua/task/cancel-requested', task => {
    for (const run of store.active({ taskId: task.id })) {
      if (cancelling.has(run.id)) continue
      if ('groupId' in run.target) {
        if (store.cancelQueuedDescendants(run.id, task.origin.nodeId)) publish(run.id)
      } else stopDownstream(run)
    }
  })

  const flows: Flows = {
    run(canvasId, target, origin, approval) {
      const saved = ctx.canvas.read(canvasId)
      const members = 'nodeId' in target ? [target.nodeId] : target.memberIds ?? saved.nodes.map(node => node.id)
      const snapshot = origin.author === 'agent' ? withCanvasDefaults(saved, ctx.generation.models, new Set(members)) : saved
      if (origin.author === 'plan') throw new FlowError('HUA_FLOW_TARGET_INVALID')
      const flow = approval && typeof approval !== 'function' && 'estimates' in approval ? approval : undefined
      if ('nodeId' in target) {
        const { nodeId } = target
        const prepared = approval && typeof approval !== 'function' && 'input' in approval ? approval : undefined
        let input = prepared ? approvedInput(ctx, snapshot, nodeId, prepared) : resolveNodeTaskInput(ctx, snapshot, nodeId)
        if (typeof approval === 'function') {
          if (typeof input === 'function') throw new FlowError('HUA_FLOW_TARGET_INVALID')
          const authorization = approval(input.request)
          if (!authorization?.approvalDigest) throw new FlowError('HUA_FLOW_TARGET_INVALID')
          input = { ...input, request: { ...input.request, ...authorization } }
        }
        const reservations = flow ? reserveFlowApproval(ctx, snapshot, [{ nodeId, predecessors: [] }], flow, input) : undefined
        input = withCloudQuote(ctx, input, () => reservations?.get(nodeId)?.direct === true)
        const { selectedServiceId } = target
        prepared?.signal.throwIfAborted()
        const planned = plannedInputs(snapshot, [{ nodeId, predecessors: [] }])
        if (selectedServiceId) {
          const details = planned.get(nodeId)
          if (!details) throw new FlowError('HUA_FLOW_TARGET_INVALID')
          planned.set(nodeId, { ...details, selectedServiceId })
        }
        const id = store.start(canvasId, origin, target, reservations, planned)
        submit(store.status(id), nodeId, input)
        if (typeof input === 'function') publish(id)
        return status(id)
      }
      if (approval && !flow) throw new FlowError('HUA_FLOW_TARGET_INVALID')
      const plan = planGroup(snapshot, target.groupId, target.memberIds)
      validatePlanReferences(snapshot, plan.map(member => member.nodeId), ctx)
      const reservations = flow ? reserveFlowApproval(ctx, snapshot, plan, flow) : undefined
      const id = store.start(canvasId, origin, { groupId: target.groupId, plan }, reservations, plannedInputs(snapshot, plan))
      publish(id)
      pump(id)
      return status(id)
    },

    async cancel(id) {
      const current = store.status(id)
      const pending = cancelling.get(id)
      if (pending) return pending
      const cancelled = store.requestCancellation(id, ctx.genTasks)
      stopDownstream(current)
      if (current.status !== 'running') return
      // The microtask gives an in-progress synchronous submission time to bind its task ID.
      const cancellation = Promise.resolve().then(async () => {
        const run = store.status(id)
        const active = run.nodes.filter(node => node.status === 'running')
        await Promise.all(active.map(async node => {
          if (!node.genTaskId) {
            cancelPreparation(run, node.nodeId)
            return
          }
          await cancelTask(node.genTaskId)
        }))
      }).finally(() => { cancelling.delete(id) })
      cancelling.set(id, cancellation)
      if (cancelled) publish(id)
      return cancellation
    },

    status,
    activeRuns: canvasId => store.active({ canvasId }),
    nodeState,
    observe(canvasId) {
      observe(ctx.canvas.read(canvasId))
    },
    effectiveOutput(canvasId, nodeId) {
      const data = ctx.canvas.read(canvasId).nodes.find(node => node.id === nodeId)?.data
      return effectiveOutput(data && 'mediaView' in data ? data.mediaView : undefined)
    },
    selectOutput(canvasId, nodeId, selected, origin) {
      const snapshot = ctx.canvas.read(canvasId)
      const data = snapshot.nodes.find(node => node.id === nodeId)?.data
      if (!data || !('mediaView' in data)) throw new FlowError('HUA_FLOW_TARGET_INVALID')
      checkSelection(data.mediaView, selected)
      observe(snapshot)
      ctx.canvas.apply(canvasId, [{
        op: 'update_node', nodeId, patch: { nodeType: data.nodeType, selectedOutput: selected },
      }], origin)
      refresh(ctx.canvas.read(canvasId))
    },
  }
  ctx.provide('flows', flows)
  ctx.on('hua/task/settled', task => {
    for (const run of store.active({ taskId: task.id })) {
      const member = run.nodes.find(node => node.genTaskId === task.id)
      if (member?.status !== 'running') continue
      settle(run, member, task)
      pump(run.id)
    }
  })

  for (const id of restored) publish(id)
  if (!recoverOnStartup) return
  for (const run of store.active()) {
    for (const member of run.nodes) {
      if (member.status !== 'running') continue
      const { nodeId, genTaskId } = member
      // A crash can leave a reservation on either side of the genTasks.create commit.
      const task = genTaskId ? ctx.genTasks.get(genTaskId) : ctx.genTasks.list({
        origin: taskOrigin(run.canvasId, nodeId, run.origin),
      }).find(item => item.idempotencyKey === `${run.id}:${nodeId}`)
      if (!genTaskId && !task) {
        if (store.cancellationRequested(run.id)) {
          finish(run, nodeId, 'cancelled')
          continue
        }
        if (member.plannedInput?.selectedServiceId) {
          finish(run, nodeId, 'failed', 'HUA_FLOW_INPUT_CHANGED', APPROVAL_CHANGED_DETAIL)
          continue
        }
        // A single Agent call cannot renew its in-memory approval against a new canvas snapshot.
        if (run.origin.author === 'agent' && 'nodeId' in run.target) {
          finish(run, nodeId, 'unknown', 'HUA_FLOW_TASK_FAILED')
          continue
        }
        // The same key also protects against an existing task outside the list window.
        submit(run, nodeId)
        continue
      }
      if (!task || !matches(run, nodeId, task)) {
        finish(run, nodeId, 'unknown', 'HUA_FLOW_TASK_FAILED')
        continue
      }
      if (!genTaskId) {
        store.bind(run.id, nodeId, task.id)
        publish(run.id)
      }
      settle(run, { ...member, genTaskId: task.id }, task)
    }
    if (store.cancellationRequested(run.id)) {
      void flows.cancel(run.id).catch(() => { reportCancellationFailure(run.id) })
    } else {
      pump(run.id)
    }
  }
}
