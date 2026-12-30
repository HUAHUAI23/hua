import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { CanvasError } from '@hua/canvas'
import { ModelKeySchema } from '@hua/contracts'
import { DocumentError, newDocumentId } from '@hua/documents'
import { FlowError, newFlowRunId, type FlowRunView } from '@hua/flows'
import { newCanvasId, newGenTaskId, newMediaObjectId, newNodeId, newProjectId } from '@hua/ids'
import { GenTaskError, type GenTask } from '@hua/gen-tasks'
import { AssetError, newAssetId, newAssetImageId, newVariantId, type AssetDetail, type AssetScope } from '@hua/story-assets'
import { CardTasksRemote } from '../src/index.ts'

function createTask(overrides: Partial<GenTask> = {}): GenTask {
  const id = overrides.id ?? newGenTaskId()
  const canvasId = overrides.origin?.canvasId ?? newCanvasId()
  const nodeId = overrides.origin?.nodeId ?? newNodeId()
  return {
    id,
    origin: { kind: 'canvas_node', canvasId, nodeId, initiator: { author: 'person' } },
    idempotencyKey: 'session:call-1',
    model: 'openai/gpt-image-1',
    draft: { model: ModelKeySchema.parse('openai/gpt-image-1'), params: { prompt: 'secret prompt' } },
    config: {},
    source: 'byok',
    status: 'queued',
    statusVersion: 1,
    attempt: 1,
    deadlineAt: 2_000,
    estimate: { currency: 'USD', amount: 0.25, metrics: {} },
    createdAt: 1_000,
    updatedAt: 1_000,
    resources: [],
    ...overrides,
  }
}

function setup(initial?: GenTask) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  let current = initial
  const get = vi.fn((id: string) => (current?.id === id ? current : undefined))
  const retry = vi.fn((id: string, options?: { confirmUnknown?: boolean }) => {
    if (!current || current.id !== id) throw new GenTaskError('HUA_TASK_NOT_FOUND')
    if (current.status === 'unknown' && options?.confirmUnknown !== true) {
      throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
    }
    const { errorCode: _cleared, ...rest } = current
    current = { ...rest, status: 'queued', statusVersion: current.statusVersion + 1 }
    return current
  })
  const cancel = vi.fn(async (id: string) => {
    if (!current || current.id !== id) throw new GenTaskError('HUA_TASK_NOT_FOUND')
    current = { ...current, status: 'cancelled', statusVersion: current.statusVersion + 1 }
  })
  const urlFor = vi.fn((id: string, variant?: string) => (
    variant === 'thumb' ? `/hua/media/${id}?v=thumb&rev=1` : `/hua/media/${id}`
  ))
  ctx.provide('genTasks', { get, retry, cancel })
  ctx.provide('mediaStore', { urlFor, get: () => ({ mime: 'video/mp4' }) })
  ctx.provide('remoteAccess', {})
  ctx.provide('typert', {})
  ctx.provide('typertGateway', { register: vi.fn(() => () => {}) })
  const remote = new CardTasksRemote(ctx)
  return {
    ctx,
    remote,
    get,
    retry,
    cancel,
    urlFor,
    setTask(task: GenTask) { current = task },
  }
}

describe('CardTasksRemote', () => {
  it('keeps pending cloud cancellation visible and refuses stale retries after expiry', async () => {
    const task = createTask({ source: 'cloud', status: 'running', cloudDisplay: { phase: 'running', revision: 1 } })
    const target = { canvasId: task.origin.canvasId, nodeId: task.origin.nodeId, taskId: task.id }
    const fixture = setup(task)
    const { remote, cancel, retry } = fixture
    cancel.mockImplementationOnce(async () => {
      fixture.setTask({ ...task, cloudDisplay: { phase: 'cancel_pending', revision: 2 } })
      throw new GenTaskError('HUA_TASK_CANCEL_UNCONFIRMED')
    })
    expect((await remote.cancel(target)).cloudDisplay?.phase).toBe('cancel_pending')
    fixture.setTask({ ...task, status: 'failed', cloudDisplay: { phase: 'expired', revision: 3 } })
    expect(() => remote.retry(target)).toThrow('HUA_TASK_RESULT_EXPIRED')
    expect(retry).not.toHaveBeenCalled()
  })

  it('projects persistent task state with same-origin thumbnail URLs from mediaStore.urlFor', () => {
    const mediaA = newMediaObjectId()
    const mediaB = newMediaObjectId()
    const reference = newMediaObjectId()
    const task = createTask({
      draft: { model: ModelKeySchema.parse('openai/gpt-image-1'), params: { prompt: 'Blue lake' },
        media: [{ kind: 'image', mediaObjectId: reference }] },
      config: { size: '1024x1536', privateOption: 'do not expose' },
      status: 'succeeded',
      statusVersion: 4,
      resources: [
        { role: 'input', slot: 'ref', mediaId: newMediaObjectId(), ordinal: 0 },
        { role: 'output', slot: 'primary', mediaId: mediaB, ordinal: 1 },
        { role: 'output', slot: 'primary', mediaId: mediaA, ordinal: 0 },
      ],
    })
    const { ctx, remote, urlFor } = setup(task)
    ctx.provide('canvas', { read: () => ({ nodes: [{ id: task.origin.nodeId, data: { title: '长街/雨夜' } }] }) })
    const snapshot = remote.get({
      canvasId: task.origin.canvasId,
      nodeId: task.origin.nodeId,
      taskId: task.id,
    })
    expect(snapshot).toEqual({
      submission: { model: task.model, prompt: 'Blue lake', resolution: '1024x1536',
        references: [{ kind: 'image', role: 'reference', url: '/hua/media/' + reference }] },
      taskId: task.id,
      status: 'succeeded',
      statusVersion: 4,
      source: 'byok',
      media: [
        { id: mediaA, fileName: '长街-雨夜.mp4', thumbUrl: `/hua/media/${mediaA}?v=thumb&rev=1`, fullUrl: `/hua/media/${mediaA}` },
        { id: mediaB, fileName: '长街-雨夜 (1).mp4', thumbUrl: `/hua/media/${mediaB}?v=thumb&rev=1`, fullUrl: `/hua/media/${mediaB}` },
      ],
    })
    expect(urlFor).toHaveBeenCalledWith(mediaA, 'thumb')
    expect(urlFor).toHaveBeenCalledWith(mediaA, 'original')
    expect(urlFor).toHaveBeenCalledWith(mediaB, 'thumb')
    expect(remote.get({
      canvasId: newCanvasId(),
      nodeId: task.origin.nodeId,
      taskId: task.id,
    })).toBeNull()
  })

  it('forwards retry confirmation for unknown tasks and rejects mismatched targets', () => {
    const task = createTask({ status: 'unknown', statusVersion: 2 })
    const { remote, retry } = setup(task)
    const target = { canvasId: task.origin.canvasId, nodeId: task.origin.nodeId, taskId: task.id }
    expect(() => remote.retry(target)).toThrow(GenTaskError)
    expect(retry).toHaveBeenCalledWith(task.id, undefined)
    expect(remote.retry({ ...target, confirmUnknown: true })).toMatchObject({
      taskId: task.id,
      status: 'queued',
      statusVersion: 3,
    })
    expect(retry).toHaveBeenLastCalledWith(task.id, { confirmUnknown: true })
    expect(() => remote.retry({ ...target, nodeId: newNodeId() })).toThrow(GenTaskError)
  })

  it('streams initial snapshot and matching task events until aborted', async () => {
    const task = createTask({ status: 'queued', statusVersion: 1 })
    const { ctx, remote } = setup(task)
    const controller = new AbortController()
    const stream = remote.watch({
      canvasId: task.origin.canvasId,
      nodeId: task.origin.nodeId,
      taskId: task.id,
    }, controller.signal)[Symbol.asyncIterator]()
    const first = await stream.next()
    expect(first.value).toMatchObject({ taskId: task.id, status: 'queued', statusVersion: 1 })

    const unrelated = createTask({ status: 'running', statusVersion: 9 })
    ctx.emit('hua/task/updated', unrelated)
    const running = { ...task, status: 'running' as const, statusVersion: 2 }
    ctx.emit('hua/task/updated', running)
    const second = await stream.next()
    expect(second.value).toMatchObject({ taskId: task.id, status: 'running', statusVersion: 2 })

    const mediaId = newMediaObjectId()
    const settled = {
      ...task,
      status: 'succeeded' as const,
      statusVersion: 3,
      resources: [{ role: 'output', slot: 'primary', mediaId, ordinal: 0 }],
    }
    ctx.emit('hua/task/settled', settled)
    const third = await stream.next()
    expect(third.value).toMatchObject({
      taskId: task.id,
      status: 'succeeded',
      statusVersion: 3,
      media: [{ id: mediaId, thumbUrl: `/hua/media/${mediaId}?v=thumb&rev=1`, fullUrl: `/hua/media/${mediaId}` }],
    })

    controller.abort()
    const end = await stream.next()
    expect(end.done).toBe(true)
  })

  it('keeps same-key lookups in the run scope and rejects replacement assets', () => {
    const { ctx, remote } = setup()
    const first = { kind: 'project', id: newProjectId() } as const
    const second = { kind: 'canvas', id: newCanvasId() } as const
    const firstId = newAssetId()
    const secondId = newAssetId()
    const ref = 'char_lin'
    let missing = false
    ctx.provide('canvas', { projectForSession: () => first.id })
    ctx.provide('storyAssets', {
      resolveRef: (scope: AssetScope) => {
        if (scope.id === second.id && missing) return undefined
        return { kind: 'asset', assetId: scope.id === first.id ? firstId : secondId, refKey: ref }
      },
      get: (id: string) => ({
        id, scope: id === firstId ? first : second, refKey: ref, type: 'character', name: 'Lin', images: [],
      }),
    })
    const sessionId = SessionId('writing-' + first.id)
    expect(remote.getAsset({ sessionId, ref })?.assetId).toBe(firstId)
    expect(remote.getAsset({ sessionId, scope: second, ref })).toBeNull()
    expect(remote.getAsset({ scope: second, ref })?.assetId).toBe(secondId)
    expect(remote.getAsset({ scope: second, ref, assetId: firstId })).toBeNull()
    missing = true
    expect(remote.getAsset({ scope: second, ref })).toBeNull()
    expect(remote.getAsset({ scope: first, ref })?.assetId).toBe(firstId)
  })

  it('resolves live story assets across canvas and project scopes and returns null when deleted', () => {
    const { ctx, remote, urlFor } = setup()
    const projectId = newProjectId()
    const canvasId = newCanvasId()
    const assetId = newAssetId()
    const variantId = newVariantId()
    const primaryMediaId = newMediaObjectId()
    const attachedMediaId = newMediaObjectId()
    const scope: AssetScope = { kind: 'project', id: projectId }
    const detail: AssetDetail = {
      id: assetId,
      scope,
      type: 'character',
      refKey: '@char_lin',
      name: 'Lin',
      description: null,
      voiceMediaId: null, voices: [], videos: [], videoCount: 0,
      defaultVariantId: variantId,
      origin: { author: 'person' },
      variants: [{ id: variantId, assetId, stateKey: 'base', title: 'Base', refKey: '@var_lin_base' }],
      images: [{
        id: newAssetImageId(),
        assetId,
        variantId,
        mediaId: primaryMediaId,
        refKey: '@img_lin_1',
        caption: null,
        isPrimary: true,
      }],
    }
    let deleted = false
    ctx.provide('canvas', {
      list: () => [
        { id: canvasId, projectId, title: 'Main', updatedAt: 1 },
        { id: newCanvasId(), projectId, title: 'Sibling', updatedAt: 2 },
      ],
    })
    ctx.provide('storyAssets', {
      resolveRef: (s: AssetScope, ref: string) => (
        !deleted && s.kind === 'project' && s.id === projectId && ref === '@char_lin'
          ? { kind: 'asset', assetId, refKey: '@char_lin' }
          : undefined
      ),
      get: (id: string) => {
        if (deleted || id !== assetId) throw new AssetError('HUA_ASSET_NOT_FOUND')
        return detail
      },
    })

    expect(remote.getAsset({ ref: '@char_lin' })).toBeNull()
    expect(remote.getAsset({ scope, ref: '@char_lin' })).toEqual({
      assetId,
      scope,
      ref: '@char_lin',
      name: 'Lin',
      type: 'character',
      media: {
        id: primaryMediaId,
        thumbUrl: `/hua/media/${primaryMediaId}?v=thumb&rev=1`,
        fullUrl: `/hua/media/${primaryMediaId}`,
      },
    })
    expect(remote.getAsset({ scope, ref: '@char_lin', mediaId: attachedMediaId })).toMatchObject({
      assetId,
      media: {
        id: attachedMediaId,
        thumbUrl: `/hua/media/${attachedMediaId}?v=thumb&rev=1`,
        fullUrl: `/hua/media/${attachedMediaId}`,
      },
    })
    expect(urlFor).toHaveBeenCalledWith(primaryMediaId, 'thumb')
    expect(urlFor).toHaveBeenCalledWith(attachedMediaId, 'thumb')

    deleted = true
    expect(remote.getAsset({ scope, ref: '@char_lin' })).toBeNull()
    expect(remote.getAsset({ ref: '   ' })).toBeNull()
  })

  it('reads live document metadata without transferring body text and returns null when deleted', () => {
    const { ctx, remote } = setup()
    const documentId = newDocumentId()
    const canvasId = newCanvasId()
    const scope = { kind: 'canvas' as const, id: canvasId }
    let deleted = false
    const read = vi.fn((id: string, options?: { range?: { from: number; to: number } }) => {
      if (deleted || id !== documentId) throw new DocumentError('HUA_DOC_NOT_FOUND')
      expect(options).toEqual({ range: { from: 0, to: 0 } })
      return {
        document: {
          id: documentId,
          scope,
          kind: 'script' as const,
          title: 'Episode 1',
          currentVersion: 3,
          createdAt: 1,
          updatedAt: 2,
        },
      }
    })
    ctx.provide('documents', { read })

    expect(remote.getDocument(documentId)).toEqual({
      documentId,
      scope,
      kind: 'script',
      title: 'Episode 1',
      currentVersion: 3,
    })

    deleted = true
    expect(remote.getDocument(documentId)).toBeNull()
    expect(remote.getDocument('not-a-uuid' as typeof documentId)).toBeNull()
  })

  it('projects only the billing warning when local polling stops', () => {
    const task = createTask({ status: 'cancelled', errorCode: 'HUA_TASK_CANCELLED', errorDetail: 'private' })
    const fixture = setup(task)
    const { remote } = fixture
    const target = { canvasId: task.origin.canvasId, nodeId: task.origin.nodeId, taskId: task.id }
    const snapshot = remote.get(target)
    expect(snapshot?.localCancellation).toBe(true)
    expect(JSON.stringify(snapshot)).not.toContain('private')
    fixture.setTask({ ...task, source: 'cloud' })
    expect(remote.get(target)?.localCancellation).toBeUndefined()
  })

  it('cancels an owned generation task and rejects mismatched targets', async () => {
    const task = createTask({ status: 'running', statusVersion: 2 })
    const { remote, cancel } = setup(task)
    const target = { canvasId: task.origin.canvasId, nodeId: task.origin.nodeId, taskId: task.id }
    await expect(remote.cancel(target)).resolves.toMatchObject({
      taskId: task.id,
      status: 'cancelled',
      statusVersion: 3,
    })
    expect(cancel).toHaveBeenCalledWith(task.id)
    await expect(remote.cancel({ ...target, nodeId: newNodeId() })).rejects.toThrow(GenTaskError)
  })

  it('totals settled receipts and identifies a failed node with insufficient credits', () => {
    const canvasId = newCanvasId()
    const runId = newFlowRunId()
    const tasks = [0, 12].map(actualAmount => createTask({ actualAmount, status: 'succeeded' }))
    const { ctx, remote, get } = setup()
    get.mockImplementation(id => tasks.find(task => task.id === id))
    const nodes = tasks.map(task => ({
      runId, nodeId: task.origin.nodeId, genTaskId: task.id, status: 'succeeded' as const, createdAt: 1, updatedAt: 2,
    }))
    let view: FlowRunView = {
      id: runId, canvasId, nodes, status: 'succeeded', target: { groupId: newNodeId() },
      origin: { author: 'person', clientId: 'test-client' }, createdAt: 1, updatedAt: 2,
    }
    ctx.provide('canvas', { read: () => ({ nodes: [] }) })
    ctx.provide('flows', { status: () => view })
    const projected = remote.getFlowRun({ canvasId, runId })
    expect(projected?.actualAmount).toBe(12)
    expect(projected?.nodes[0]?.submission).toMatchObject({ prompt: 'secret prompt', model: tasks[0]!.model })
    const nodeId = nodes[0]!.nodeId
    view = { ...view, target: { nodeId }, nodes: [{
      runId, nodeId, status: 'failed', createdAt: 1, updatedAt: 2,
      plannedInput: { model: ModelKeySchema.parse('video'), params: { prompt: 'Night', durationSeconds: 8 },
        media: [{ kind: 'image', role: 'first_frame' }] },
    }] }
    expect(remote.getFlowRun({ canvasId, runId })?.nodes[0]?.submission).toEqual({
      planned: true, model: 'video', prompt: 'Night', durationSeconds: 8, references: [{ kind: 'image', role: 'first_frame' }],
    })
    tasks[0] = { ...tasks[0]!, status: 'failed', errorCode: 'HUA_GEN_INSUFFICIENT_BALANCE' }
    view = { ...view, status: 'failed', nodes: [{ ...nodes[0]!, status: 'failed', errorCode: 'HUA_FLOW_TASK_FAILED' }] }
    expect(remote.getFlowRun({ canvasId, runId })?.nodes[0]?.errorCode).toBe('HUA_GEN_INSUFFICIENT_BALANCE')
  })

  it('reads, cancels, and watches flow runs with optional canvas node titles', async () => {
    const { ctx, remote } = setup()
    const canvasId = newCanvasId()
    const runId = newFlowRunId()
    const nodeA = newNodeId()
    const nodeB = newNodeId()
    const nodeAState = { runId, nodeId: nodeA, status: 'succeeded' as const, createdAt: 100, updatedAt: 150, settledAt: 150 }
    const nodeBState = { runId, nodeId: nodeB, status: 'running' as const, createdAt: 100, updatedAt: 200 }
    let view: FlowRunView = {
      id: runId,
      canvasId,
      target: { groupId: newNodeId() },
      origin: { author: 'person', clientId: 'test-client' },
      status: 'running',
      createdAt: 100,
      updatedAt: 200,
      nodes: [nodeAState, nodeBState],
    }
    let canvasDeleted = false
    ctx.provide('canvas', {
      read: (id: string) => {
        if (canvasDeleted || id !== canvasId) throw new CanvasError('Canvas not found', 'HUA_CANVAS_NOT_FOUND')
        return {
          nodes: [
            { id: nodeA, data: { title: 'Shot 1' } },
            { id: nodeB, data: { title: 'Shot 2' } },
          ],
        }
      },
    })
    const cancelFlow = vi.fn(async (id: string) => {
      if (id !== runId) throw new FlowError('HUA_FLOW_RUN_NOT_FOUND')
      view = {
        ...view,
        status: 'cancelled',
        updatedAt: 300,
        settledAt: 300,
        nodes: [
          nodeAState,
          { ...nodeBState, status: 'cancelled', updatedAt: 300, settledAt: 300 },
        ],
      }
    })
    ctx.provide('flows', {
      status: (id: string) => {
        if (id !== runId) throw new FlowError('HUA_FLOW_RUN_NOT_FOUND')
        return view
      },
      cancel: cancelFlow,
    })

    expect(remote.getFlowRun({ canvasId, runId })).toEqual({
      runId,
      canvasId,
      status: 'running',
      updatedAt: 200,
      nodes: [
        { nodeId: nodeA, title: 'Shot 1', status: 'succeeded', updatedAt: 150 },
        { nodeId: nodeB, title: 'Shot 2', status: 'running', updatedAt: 200 },
      ],
    })
    expect(remote.getFlowRun({ canvasId: newCanvasId(), runId })).toBeNull()
    expect(remote.getFlowRun({ canvasId, runId: newFlowRunId() })).toBeNull()
    expect(() => remote.getFlowRun({ canvasId, runId: 'not-a-uuid' as typeof runId })).toThrow(FlowError)

    const controller = new AbortController()
    const stream = remote.watchFlowRun({ canvasId, runId }, controller.signal)[Symbol.asyncIterator]()
    const first = await stream.next()
    expect(first.value).toMatchObject({ runId, status: 'running', updatedAt: 200 })

    // Unrelated run is ignored
    ctx.emit('hua/canvas/run-state', { ...view, id: newFlowRunId(), status: 'failed', updatedAt: 250 })
    const failedView: FlowRunView = {
      ...view,
      status: 'failed',
      updatedAt: 260,
      settledAt: 260,
      nodes: [
        nodeAState,
        { ...nodeBState, status: 'failed', errorCode: 'HUA_FLOW_TASK_FAILED', updatedAt: 260, settledAt: 260 },
      ],
    }
    ctx.emit('hua/canvas/run-state', failedView)
    const second = await stream.next()
    expect(second.value).toMatchObject({
      runId,
      status: 'failed',
      updatedAt: 260,
      nodes: [
        { nodeId: nodeA, title: 'Shot 1', status: 'succeeded' },
        { nodeId: nodeB, title: 'Shot 2', status: 'failed', errorCode: 'HUA_FLOW_TASK_FAILED' },
      ],
    })
    controller.abort()
    expect((await stream.next()).done).toBe(true)

    // Graceful title fallback when canvas was deleted
    canvasDeleted = true
    const cancelled = await remote.cancelFlowRun({ canvasId, runId })
    expect(cancelFlow).toHaveBeenCalledWith(runId)
    expect(cancelled).toEqual({
      runId,
      canvasId,
      status: 'cancelled',
      updatedAt: 300,
      settledAt: 300,
      nodes: [
        { nodeId: nodeA, status: 'succeeded', updatedAt: 150 },
        { nodeId: nodeB, status: 'cancelled', updatedAt: 300 },
      ],
    })
    await expect(remote.cancelFlowRun({ canvasId: newCanvasId(), runId })).rejects.toThrow(FlowError)
  })
})
