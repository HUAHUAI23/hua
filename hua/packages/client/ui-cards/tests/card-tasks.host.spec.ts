import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { ModelKeySchema } from '@hua/contracts'
import { DocumentError, newDocumentId } from '@hua/documents'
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
  const urlFor = vi.fn((id: string, variant?: string) => (
    variant === 'thumb' ? `/hua/media/${id}?v=thumb&rev=1` : `/hua/media/${id}`
  ))
  ctx.provide('genTasks', { get, retry })
  ctx.provide('mediaStore', { urlFor })
  ctx.provide('remoteAccess', {})
  ctx.provide('typert', {})
  ctx.provide('typertGateway', { register: vi.fn(() => () => {}) })
  const remote = new CardTasksRemote(ctx)
  return {
    ctx,
    remote,
    get,
    retry,
    urlFor,
    setTask(task: GenTask) { current = task },
  }
}

describe('CardTasksRemote', () => {
  it('projects persistent task state with same-origin thumbnail URLs from mediaStore.urlFor', () => {
    const mediaA = newMediaObjectId()
    const mediaB = newMediaObjectId()
    const task = createTask({
      status: 'succeeded',
      statusVersion: 4,
      resources: [
        { role: 'input', slot: 'ref', mediaId: newMediaObjectId(), ordinal: 0 },
        { role: 'output', slot: 'primary', mediaId: mediaB, ordinal: 1 },
        { role: 'output', slot: 'primary', mediaId: mediaA, ordinal: 0 },
      ],
    })
    const { remote, urlFor } = setup(task)
    const snapshot = remote.get({
      canvasId: task.origin.canvasId,
      nodeId: task.origin.nodeId,
      taskId: task.id,
    })
    expect(snapshot).toEqual({
      taskId: task.id,
      status: 'succeeded',
      statusVersion: 4,
      source: 'byok',
      media: [
        { id: mediaA, thumbUrl: `/hua/media/${mediaA}?v=thumb&rev=1`, fullUrl: `/hua/media/${mediaA}` },
        { id: mediaB, thumbUrl: `/hua/media/${mediaB}?v=thumb&rev=1`, fullUrl: `/hua/media/${mediaB}` },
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
      voiceMediaId: null,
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

    expect(remote.getAsset({ ref: '@char_lin' })).toEqual({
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
    expect(remote.getAsset({ ref: '@char_lin', mediaId: attachedMediaId })).toMatchObject({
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
    expect(remote.getAsset({ ref: '@char_lin' })).toBeNull()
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

  it('grants session-scoped spend approval on Host policy and rejects missing session or services', () => {
    const { ctx, remote } = setup()
    expect(remote.grantSessionApproval({ sessionId: 'sess-1', toolName: 'generate_image' })).toBe(false)

    const session = { id: 'sess-1' }
    const grant = vi.fn()
    ctx.provide('huaPolicy', { evaluate: vi.fn(), grant, revoke: vi.fn() } as never)
    ctx.provide('agents', { get: vi.fn((id: string) => (id === 'sess-1' ? { session } : undefined)) } as never)

    expect(remote.grantSessionApproval({ sessionId: '   ', toolName: 'generate_image' })).toBe(false)
    expect(remote.grantSessionApproval({ sessionId: 'sess-1', toolName: '' })).toBe(false)
    expect(remote.grantSessionApproval({ sessionId: 'missing', toolName: 'generate_image' })).toBe(false)
    expect(remote.grantSessionApproval({ sessionId: 'sess-1', toolName: 'generate_image' })).toBe(true)
    expect(grant).toHaveBeenCalledTimes(1)
    expect(grant).toHaveBeenCalledWith(session, 'generate_image')
  })
})
