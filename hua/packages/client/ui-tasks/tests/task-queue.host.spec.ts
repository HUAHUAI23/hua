import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { ModelKeySchema } from '@hua/contracts'
import { GenTaskError, type GenTask } from '@hua/gen-tasks'
import { newCanvasId, newGenTaskId, newMediaObjectId, newNodeId } from '@hua/ids'
import { apply, TaskQueueRemote } from '../src/index.ts'

function createTask(overrides: Partial<GenTask> = {}): GenTask {
  const id = overrides.id ?? newGenTaskId()
  const canvasId = overrides.origin?.canvasId ?? newCanvasId()
  const nodeId = overrides.origin?.nodeId ?? newNodeId()
  return {
    id,
    origin: { kind: 'canvas_node', canvasId, nodeId, initiator: { author: 'person' } },
    idempotencyKey: `idem:${id}`,
    model: 'openai/gpt-image-1',
    draft: { model: ModelKeySchema.parse('openai/gpt-image-1'), params: { prompt: 'private prompt text' } },
    config: { apiKey: 'must-not-leak' },
    source: 'byok',
    connectionId: 'conn-secret-id',
    providerTaskId: 'provider-123',
    status: 'queued',
    statusVersion: 1,
    attempt: 1,
    deadlineAt: 99_000,
    estimate: { currency: 'USD', amount: 0.1, metrics: {} },
    createdAt: 1_000,
    updatedAt: 1_000,
    resources: [],
    ...overrides,
  }
}

function setup(initial: readonly GenTask[] = []) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const store = new Map<string, GenTask>(initial.map(task => [task.id, task]))

  const list = vi.fn((filter?: { statuses?: readonly GenTask['status'][]; limit?: number }) => {
    let items = [...store.values()]
    if (filter?.statuses && filter.statuses.length > 0) {
      const allowed = new Set(filter.statuses)
      items = items.filter(item => allowed.has(item.status))
    }
    return filter?.limit !== undefined ? items.slice(0, filter.limit) : items
  })
  const get = vi.fn((id: string) => store.get(id))
  const cancel = vi.fn(async (id: string) => {
    const existing = store.get(id)
    if (!existing) throw new GenTaskError('HUA_TASK_NOT_FOUND')
    const updated: GenTask = {
      ...existing,
      status: 'cancelled',
      statusVersion: existing.statusVersion + 1,
      updatedAt: existing.updatedAt + 10,
      settledAt: existing.updatedAt + 10,
    }
    store.set(id, updated)
  })
  const retry = vi.fn((id: string, options?: { confirmUnknown?: boolean }) => {
    const existing = store.get(id)
    if (!existing) throw new GenTaskError('HUA_TASK_NOT_FOUND')
    if (existing.status === 'unknown' && options?.confirmUnknown !== true) {
      throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
    }
    const { errorCode: _c, errorDetail: _d, ...rest } = existing
    const updated: GenTask = {
      ...rest,
      status: 'queued',
      statusVersion: existing.statusVersion + 1,
      attempt: existing.attempt + 1,
      updatedAt: existing.updatedAt + 20,
    }
    store.set(id, updated)
    return updated
  })
  const urlFor = vi.fn((id: string, variant?: string) => (
    variant === 'thumb' ? `/hua/media/${id}?v=thumb` : `/hua/media/${id}`
  ))

  const names = new Map([
    ['video/volcengine/doubao-seedance-2-0-260128', 'Seedance 2.0'],
    ['openai/gpt-image-1', 'GPT Image 1'],
    ['image/plugin/raw', 'raw'],
  ])
  ctx.provide('generation', { models: { has: (key: string) => names.has(key), get: (key: string) => ({ displayName: names.get(key) }) } })
  ctx.provide('genTasks', { list, get, cancel, retry })
  ctx.provide('mediaStore', { urlFor })
  ctx.provide('remoteAccess', {})
  ctx.provide('typert', {})
  ctx.provide('typertGateway', { register: vi.fn(() => () => {}) })

  const remote = new TaskQueueRemote(ctx)
  return { ctx, remote, store, list, get, cancel, retry, urlFor }
}

describe('TaskQueueRemote (Host)', () => {
  it.each([
    ['video/volcengine/doubao-seedance-2-0-260128', 'Seedance 2.0'],
    ['openai/gpt-image-1', 'GPT Image 1'],
    ['image/plugin/raw', null], ['removed/model-123', null], ['', null],
  ])('projects the registered name without exposing the key %s', (model, expected) => {
    const { remote } = setup([createTask({ model })])
    const [item] = remote.list()
    expect(item?.modelName).toBe(expected)
    expect(item).not.toHaveProperty('model')
  })

  it('lists tasks newest-first, projects output media URLs, and omits sensitive fields', () => {
    const mediaSecond = newMediaObjectId()
    const mediaFirst = newMediaObjectId()
    const older = createTask({
      model: 'openai/gpt-image-1',
      status: 'succeeded',
      createdAt: 1_000,
      updatedAt: 2_000,
      settledAt: 2_000,
      resources: [
        { role: 'input', slot: 'ref', mediaId: newMediaObjectId(), ordinal: 0 },
        { role: 'output', slot: 'image', mediaId: mediaSecond, ordinal: 1 },
        { role: 'output', slot: 'image', mediaId: mediaFirst, ordinal: 0 },
      ],
    })
    const newer = createTask({
      model: 'volcengine/seedance-1.0-pro',
      source: 'cloud',
      cloudDisplay: { phase: 'reconciling', revision: 2 },
      errorDetail: 'https://cdn.example.test/?signature=must-not-leak',
      status: 'running',
      createdAt: 3_000,
      updatedAt: 5_000,
    })
    const { remote } = setup([older, newer])

    const result = remote.list({ limit: 500 })
    expect(result.map(item => item.taskId)).toEqual([newer.id, older.id])
    expect(result[0]?.cloudDisplay).toEqual(newer.cloudDisplay)
    expect(result[0]).not.toHaveProperty('errorDetail')
    expect(result[1]?.media).toEqual([
      { id: mediaFirst, thumbUrl: `/hua/media/${mediaFirst}?v=thumb`, fullUrl: `/hua/media/${mediaFirst}` },
      { id: mediaSecond, thumbUrl: `/hua/media/${mediaSecond}?v=thumb`, fullUrl: `/hua/media/${mediaSecond}` },
    ])
    expect(JSON.stringify(result)).not.toContain('private prompt text')
    expect(JSON.stringify(result)).not.toContain('must-not-leak')
    expect(JSON.stringify(result)).not.toContain('conn-secret-id')
  })

  it('cancels active tasks and rejects unknown task IDs', async () => {
    const running = createTask({ status: 'running' })
    const { remote, cancel } = setup([running])

    const updated = await remote.cancel({ taskId: running.id })
    expect(cancel).toHaveBeenCalledWith(running.id)
    expect(updated?.status).toBe('cancelled')

    await expect(remote.cancel({ taskId: newGenTaskId() })).rejects.toThrow(GenTaskError)
  })

  it('retries failed tasks and requires explicit confirmation for unknown tasks', () => {
    const failed = createTask({ status: 'failed', errorCode: 'HUA_TASK_DOWNLOAD_FAILED' })
    const unknown = createTask({ status: 'unknown', errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN' })
    const { remote, retry } = setup([failed, unknown])

    const retriedFailed = remote.retry({ taskId: failed.id })
    expect(retriedFailed.status).toBe('queued')
    expect(retry).toHaveBeenCalledWith(failed.id, undefined)

    expect(() => remote.retry({ taskId: unknown.id })).toThrow(GenTaskError)

    const retriedUnknown = remote.retry({ taskId: unknown.id, confirmUnknown: true })
    expect(retriedUnknown.status).toBe('queued')
    expect(retry).toHaveBeenCalledWith(unknown.id, { confirmUnknown: true })
  })

  it('streams hua/task/updated and hua/task/settled events and unsubscribes on abort', async () => {
    const task = createTask({ status: 'running', statusVersion: 2 })
    const { ctx, remote } = setup([task])
    const controller = new AbortController()
    const stream = remote.watch(controller.signal)[Symbol.asyncIterator]()

    const firstPromise = stream.next()
    ctx.emit('hua/task/updated', task, 'submitting')
    const first = await firstPromise
    expect(first.done).toBe(false)
    expect(first.value).toMatchObject({
      kind: 'updated',
      previousStatus: 'submitting',
      task: { taskId: task.id, status: 'running', statusVersion: 2 },
    })

    const settledTask: GenTask = { ...task, status: 'succeeded', statusVersion: 3, settledAt: 9_000 }
    const secondPromise = stream.next()
    ctx.emit('hua/task/settled', settledTask)
    const second = await secondPromise
    expect(second.value).toMatchObject({
      kind: 'settled',
      task: { taskId: task.id, modelName: 'GPT Image 1', status: 'succeeded', statusVersion: 3 },
    })

    controller.abort()
    const done = await stream.next()
    expect(done.done).toBe(true)
  })

  it('installs TaskQueueRemote via apply()', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    ctx.provide('generation', {})
    ctx.provide('genTasks', { list: () => [], get: () => undefined, cancel: async () => {}, retry: () => createTask() })
    ctx.provide('mediaStore', { urlFor: (id: string) => `/hua/media/${id}` })
    ctx.provide('remoteAccess', {})
    ctx.provide('typert', {})
    const register = vi.fn(() => () => {})
    ctx.provide('typertGateway', { register })

    await ctx.plugin({ apply })
    expect(ctx.get('taskQueueRemote')).toBeInstanceOf(TaskQueueRemote)
  })
})
