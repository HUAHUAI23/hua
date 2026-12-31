import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import { CanvasError } from '@hua/canvas'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { ModelKeySchema, TaskOriginSchema } from '@hua/contracts'
import { GenTaskError, type GenTask } from '@hua/gen-tasks'
import { newCanvasId, newGenTaskId, newMediaObjectId, newNodeId, type CanvasId, type NodeId } from '@hua/ids'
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

interface Vendors {
  readonly registered?: Readonly<Record<string, { readonly modelKeys: ReadonlySet<string>; readonly keys: ReadonlySet<string> }>>
  readonly connections?: readonly { readonly id: string; readonly vendor?: string }[]
}

function setup(initial: readonly GenTask[] = [], vendors: Vendors = {}) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const store = new Map<string, GenTask>(initial.map(task => [task.id, task]))

  const list = vi.fn((filter?: { statuses?: readonly GenTask['status'][]; errorCode?: string; before?: { id: string; createdAt: number }; limit?: number }) => {
    let items = [...store.values()].toSorted((left, right) => right.createdAt - left.createdAt)
    const { before } = filter ?? {}
    if (before) items = items.filter(item => item.createdAt < before.createdAt)
    if (filter?.statuses && filter.statuses.length > 0) {
      const allowed = new Set(filter.statuses)
      items = items.filter(item => allowed.has(item.status))
    }
    if (filter?.errorCode) items = items.filter(item => item.errorCode === filter.errorCode)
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
  ctx.provide('generation', { models: { has: (key: string) => names.has(key), get: (key: string) => ({ displayName: names.get(key), kind: key.includes('video/') ? 'video' : 'image' }) } })
  ctx.provide('genTasks', { list, get, cancel, retry })
  const canvases = new Map<CanvasId, { title: string; nodes: { id: NodeId; data: { title?: string } }[] }>()
  const canvas = (id: CanvasId) => {
    const found = canvases.get(id)
    if (!found) throw new CanvasError('Canvas was not found', 'HUA_CANVAS_NOT_FOUND')
    return found
  }
  const read = vi.fn(canvas)
  ctx.provide('canvas', { get: canvas, read })
  ctx.provide('mediaStore', { urlFor })
  ctx.provide('remoteAccess', {})
  ctx.provide('typert', {})
  ctx.provide('typertGateway', { register: vi.fn(() => () => {}) })
  ctx.provide('connections', { selector: {
    vendors: { get: (id: string) => vendors.registered?.[id], resolve: () => undefined },
    list: () => vendors.connections ?? [],
  } })

  const remote = new TaskQueueRemote(ctx)
  return { ctx, remote, store, canvases, read, list, get, cancel, retry, urlFor }
}

describe('TaskQueueRemote (Host)', () => {
  it.each([
    ['video/volcengine/doubao-seedance-2-0-260128', 'Seedance 2.0'],
    ['openai/gpt-image-1', 'GPT Image 1'],
    ['image/plugin/raw', null], ['removed/model-123', null], ['', null],
  ])('projects the registered name without exposing the key %s', (model, expected) => {
    const { remote } = setup([createTask({ model })])
    const [item] = remote.list().items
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

    const result = remote.list({ limit: 500 }).items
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

  it('names tasks by their current node and canvas, reads each canvas once, and marks deleted places', () => {
    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const sessionId = SessionId('session-1')
    const agent = TaskOriginSchema.parse({ kind: 'canvas_node', canvasId, nodeId, initiator: { author: 'agent', sessionId, callId: 'call' } })
    const placed = createTask({ origin: agent, createdAt: 4_000, updatedAt: 4_000 })
    const removedNode = createTask({ origin: { ...agent, nodeId: newNodeId() }, createdAt: 3_000, updatedAt: 3_000 })
    const removedCanvas = createTask({ createdAt: 2_000, updatedAt: 2_000 })
    const { remote, canvases, read } = setup([placed, removedNode, removedCanvas])
    canvases.set(canvasId, { title: '第 1 集', nodes: [{ id: nodeId, data: { title: ' 灯塔远景 ' } }] })

    expect(remote.list().items).toMatchObject([
      { taskId: placed.id, title: '灯塔远景', canvasTitle: '第 1 集', kind: 'image', sessionId },
      { taskId: removedNode.id, title: null, canvasTitle: null },
      { taskId: removedCanvas.id, title: null, canvasTitle: null },
    ])
    expect(read.mock.calls.filter(([id]) => id === canvasId)).toHaveLength(1)
  })

  it('separates charged amounts from estimates and drops estimates of failed tasks', () => {
    const { remote } = setup([
      createTask({ status: 'succeeded', actualAmount: 0.08, createdAt: 3_000, updatedAt: 3_000 }),
      createTask({ status: 'running', createdAt: 2_000, updatedAt: 2_000 }),
      createTask({ status: 'failed', createdAt: 1_000, updatedAt: 1_000 }),
    ])
    expect(remote.list().items.map(item => item.cost)).toEqual([
      { currency: 'USD', amount: 0.08, actual: true }, { currency: 'USD', amount: 0.1, actual: false }, undefined,
    ])
  })

  it('hides unquoted cloud estimates and shows the settled credits even without a quote', () => {
    const { remote } = setup([
      createTask({ source: 'cloud', status: 'running', createdAt: 3, updatedAt: 3 }),
      createTask({ source: 'cloud', status: 'succeeded', actualAmount: 5, createdAt: 2, updatedAt: 2 }),
      createTask({ estimate: { currency: 'CNY', amount: 2.5, metrics: {} }, createdAt: 1, updatedAt: 1 }),
    ])
    expect(remote.list().items.map(item => item.cost)).toEqual([
      undefined, { currency: 'HUA_CREDIT', amount: 5, actual: true }, { currency: 'CNY', amount: 2.5, actual: false },
    ])
  })

  it('pages through history and keeps older unfinished tasks on the first page', () => {
    const tasks = Array.from({ length: 5 }, (_, index) => createTask({
      status: index === 0 ? 'unknown' : 'succeeded', createdAt: index + 1, updatedAt: index + 1,
    }))
    const { remote } = setup(tasks)
    const first = remote.list({ limit: 2 })
    expect(first.items.map(item => item.taskId)).toEqual([tasks[4]!.id, tasks[3]!.id, tasks[0]!.id])
    expect(first.next).toBe(tasks[3]!.id)
    const second = remote.list({ limit: 2, before: first.next! })
    expect(second.items.map(item => item.taskId)).toEqual([tasks[2]!.id, tasks[1]!.id])
    const last = remote.list({ limit: 2, before: second.next! })
    expect(last.items.map(item => item.taskId)).toEqual([tasks[0]!.id])
    expect(last).not.toHaveProperty('next')
    expect(() => remote.list({ before: newGenTaskId() })).toThrow(GenTaskError)
  })

  it('puts every open task and unretrieved result on the first page, beyond one database page', () => {
    const recent = Array.from({ length: 100 }, (_, index) => createTask({ status: 'succeeded', createdAt: 10_000 + index }))
    const open = Array.from({ length: 1_001 }, (_, index) => createTask({ status: index % 2 ? 'running' : 'unknown', createdAt: 1_000 + index }))
    const lost = createTask({
      status: 'failed', errorCode: 'HUA_TASK_DOWNLOAD_FAILED', source: 'cloud', cloudDisplay: { revision: 1, phase: 'download_failed' }, createdAt: 2,
    })
    const viewed = createTask({ status: 'failed', createdAt: 1 })
    const { remote } = setup([...recent, ...open, lost, viewed])
    const page = remote.list()
    expect(new Set(page.items.map(item => item.taskId))).toEqual(new Set([...recent, ...open, lost].map(task => task.id)))
    expect(page.items).toHaveLength(1_102)
    expect(page.next).toBe(recent[0]!.id)
  })

  it('returns the tasks a caller already holds with their current state', () => {
    const recent = Array.from({ length: 100 }, (_, index) => createTask({ status: 'succeeded', createdAt: 10_000 + index }))
    const settled = (['succeeded', 'failed', 'cancelled'] as const).map((status, index) => createTask({ status, createdAt: index + 1 }))
    const { remote } = setup([...recent, ...settled])
    expect(remote.list().items).toHaveLength(100)
    const known = [...settled, recent[0]!].map(task => task.id)
    const { items, next } = remote.list({ known: [...known, newGenTaskId()] })
    expect(items).toHaveLength(103)
    expect(settled.map(task => items.find(item => item.taskId === task.id)?.status)).toEqual(['succeeded', 'failed', 'cancelled'])
    expect(next).toBe(recent[0]!.id)
  })

  it('reports the conversation that started the current generation', () => {
    const [first, second] = [SessionId('session-1'), SessionId('session-2')]
    const { initiator: retryInitiator } = TaskOriginSchema.parse({
      kind: 'canvas_node', canvasId: newCanvasId(), nodeId: newNodeId(), initiator: { author: 'agent', sessionId: second, callId: 'retry' },
    })
    if (retryInitiator.author !== 'agent') throw new Error('Expected an assistant')
    const person = createTask({ createdAt: 3_000, updatedAt: 3_000 })
    const agent = TaskOriginSchema.parse({ kind: 'canvas_node', canvasId: newCanvasId(), nodeId: newNodeId(), initiator: { author: 'agent', sessionId: first, callId: 'call' } })
    const { remote } = setup([
      person, createTask({ retryInitiator, createdAt: 2_000, updatedAt: 2_000 }),
      createTask({ origin: agent, retryInitiator, createdAt: 1_000, updatedAt: 1_000 }), createTask({ origin: agent, createdAt: 500, updatedAt: 500 }),
    ])
    expect(remote.list().items.map(({ initiatorAuthor, sessionId }) => [initiatorAuthor, sessionId]))
      .toEqual([['person', undefined], ['agent', second], ['agent', second], ['agent', first]])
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
    ctx.provide('connections', {})

    await ctx.plugin({ apply })
    expect(ctx.get('taskQueueRemote')).toBeInstanceOf(TaskQueueRemote)
  })

  it('counts each task that disabling a vendor plugin pauses once', () => {
    const owned = 'image/plugin/own'
    const shared = 'image/openai/gpt-image-1'
    const tasks = [
      createTask({ model: owned, status: 'queued' }),
      createTask({ model: owned, status: 'running' }),
      createTask({ model: owned, status: 'submitting' }),
      createTask({ model: owned, status: 'downloading', source: 'cloud' }),
      // 自备密钥的下载、已结束和已暂停的任务不受影响。
      createTask({ model: owned, status: 'downloading' }),
      createTask({ model: owned, status: 'succeeded' }),
      createTask({ model: owned, status: 'running', modelDisplay: { revision: 1, unavailable: true } }),
      // 渠道只影响指向本厂商连接的任务。
      createTask({ model: shared, status: 'running', connectionId: 'relay' }),
      createTask({ model: shared, status: 'running', connectionId: 'other' }),
    ]
    const keys = new Set([owned, shared])
    const { remote } = setup(tasks, {
      registered: { plugin: { modelKeys: new Set([owned]), keys }, second: { modelKeys: new Set([owned]), keys } },
      connections: [{ id: 'relay', vendor: 'plugin' }, { id: 'other', vendor: 'openai' }],
    })
    expect(remote.pausedByVendors(['plugin', 'second'])).toBe(5)
    expect(remote.pausedByVendors(['missing'])).toBe(0)
  })
})
