import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { ModelKeySchema } from '@hua/contracts'
import { newCanvasId, newGenTaskId, newMediaObjectId, newNodeId } from '@hua/ids'
import { GenTaskError, type GenTask } from '@hua/gen-tasks'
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
})
