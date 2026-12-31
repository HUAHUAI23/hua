import { readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { ReadableStream } from 'node:stream/web'
import sharp from 'sharp'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { Config as DbConfig, HuaDatabase, resolveConfig, restoreDatabase } from '@hua/db'
import { createTestEnvironment } from '@hua/test-support'
import { createFakeRestartGuard } from '@hua/restart-guard'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import type { JobHooks, JobId } from '@deepseek-ai/dsh-jobs'
import { AccountError, createFakeCloudAccess } from '@hua/account'
import { FakeConnectionsService } from '@hua/connections'
import { isUuidV7, uuidv7, newConnectionId, newEdgeId, newGenTaskId, newMediaObjectId, newNodeId, newProjectId, newSlotItemId } from '@hua/ids'
import { CanvasError, type CanvasSnapshot } from '@hua/canvas'
import { ConnectionIdSchema, ModelKeySchema, TaskOriginSchema } from '@hua/contracts'
import { MEDIA_REVIEW_MIGRATIONS, MediaReviewService, type Inspection, type MediaRelay, type ReviewAdapter } from '@hua/media-review'
import { MEDIA_MIGRATIONS, MediaError, Config as MediaConfig } from '@hua/media-store'
import { binding, connectionId, model, origin, reopen, validate } from './fixture.ts'
import { resolveNodeMediaInputs } from '../../../canvas/flows/src/media.ts'
import { Derivatives } from '../../../media/media-store/src/derive.ts'
import { Store } from '../../../media/media-store/src/store.ts'
import { GenTasksService, taskProjectScope, type GenTask, type GenTaskDependencies } from '../src/index.ts'
import * as generationRoute from '@hua/generation-route'
import { GenerationError, HuaGenerationService, RetryableSubmissionRejection, taskQuote } from '@hua/generation'
import { openAIImageSpec } from '@hua/generation-openai-images'
import { volcengineSeedance20Spec, volcengineSeedreamProSpec } from '@hua/generation-volcengine-ark'
import {
  ProviderCallerError,
  VOLCENGINE_ARK_FORMAT,
  createVolcengineArkSeedreamProCaller,
  type ModelCaller,
  type ProviderPoll,
  type ProviderStart,
} from '@hua/provider-callers'
import type { ConnectionRoute, CostEstimate, ValidatedGeneration } from '@hua/generation'
import { replaySeedreamResponse, seedreamRecordings } from '../../../provider-callers/provider-callers/tests/fixtures/volcengine-ark-seedream.ts'
import { createFakeCloudMediaSetup } from '../../generation-cloud/src/index.ts'
import { cloudInputPreparer, prepareMedia } from '../src/media.ts'
import { GEN_TASK_MIGRATIONS } from '../src/schema.ts'
import * as genTasksPlugin from '../src/index.ts'

describe('@hua/gen-tasks', () => {
  let cleanup: (() => Promise<void>) | undefined
  afterEach(async () => { vi.useRealTimers(); await cleanup?.(); cleanup = undefined })

  async function fixture(submit: GenTaskDependencies['submit'] = async () => ({ status: 'succeeded', outputs: [] }), registerTaskOwner = true) {
    const env = await createTestEnvironment()
    cleanup = () => env.cleanup()
    env.database.registerMigrations('media', MEDIA_MIGRATIONS)
    env.database.registerBackupTable({ table: 'media_objects', entityType: 'media_object' })
    env.database.registerBackupTable({ table: 'media_refs', entityType: 'media_ref' })
    const unregister = env.database.registerMigrations('gen_tasks', GEN_TASK_MIGRATIONS)
    if (!registerTaskOwner) unregister()
    const store = new Store(env.database, env.home, MediaConfig({}))
    if (registerTaskOwner) store.registerOwnerKind('task', 'local')
    const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).png().toBuffer()
    const media = await store.importStream(new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close() } }), { purpose: 'generation_output' })
    const routeCalls: AbortSignal[] = []
    const deps: GenTaskDependencies = {
      database: env.database,
      validate,
      estimate: () => ({ currency: 'USD', amount: 1, metrics: {} }),
      quoteCloud: vi.fn<GenTaskDependencies['quoteCloud']>(),
      selectConnection: request => {
        if (request.excludedConnectionIds?.includes(binding.id)) throw new GenerationError('No untried connection', 'HUA_GEN_CONNECTION_MISSING')
        return binding
      },
      reportConnectionSuccess: () => {},
      reportConnectionFailure: () => {},
      releaseConnection: () => {},
      listConnections: () => [binding],
      resolveRoute: async (connection, taskId, submissionToken, signal) => {
        routeCalls.push(signal)
        return { taskId, submissionToken, connectionId: connection.id, source: connection.source, format: connection.format, transport: { request: async () => new Response('{}') }, signal }
      },
      submit: async (task, route) => {
        expect(route.connectionId).toBe(connectionId)
        expect(route.transport).toBeDefined()
        return submit(task, route)
      },
      resolveCaller: () => ({ format: 'fake', key: model, start: async () => ({ status: 'running' }) }),
      startJob: () => 'job' as never,
      mediaStore: store,
      now: () => 1_000,
      createToken: () => 'submission-token',
    }
    const service = new GenTasksService(deps)
    return { env, store, media, service, deps, routeCalls }
  }

  it.each(['all', 'explicit', 'legacy'] as const)('resumes the example plugin video after restart with %s models and downloads from a different origin without resubmitting', async mode => {
    const { deps, store, service } = await fixture()
    service.dispose()
    const example = await import(new URL(
      '../../../agent/skills/model-plugin/template/index.js', import.meta.url).href) as { apply: (ctx: Context) => void }
    const key = ModelKeySchema.parse('video/river/motion')
    const cdn = 'https://results.example/river.mp4'
    const calls: string[] = []
    const connection = {
      ...binding, kind: 'video' as const, ...(mode !== 'legacy' && { pluginVendor: true as const }), vendor: 'river',
      models: mode === 'all' ? [] : [key], baseUrl: 'http://127.0.0.1:9234/v1', format: 'river-v1',
    }
    const fetchResult = vi.spyOn(store, 'importUrl').mockImplementation(async (url, options) => {
      expect(url).toBe(cdn)
      expect(options.headers).toBeUndefined()
      return store.importStream(new ReadableStream({
        start(controller) { controller.enqueue(Buffer.from('0000ftypmp42')); controller.close() },
      }), options)
    })
    store.ffmpeg = {
      async probe() {
        return { format: { format_name: 'mp4', duration: '4' },
          streams: [{ codec_type: 'video', duration: '4', width: 40, height: 30 }] }
      },
      async run() { return '' },
    }
    const callFinished = vi.fn<NonNullable<GenTaskDependencies['callFinished']>>()
    const open = () => {
      const ctx = new Context()
      const connections = new FakeConnectionsService()
      const generation = connections.generation
      ctx.provide('connections', connections)
      ctx.provide('generation', generation)
      connections.upsert(connection)
      const tasks = new GenTasksService({
        ...deps, now: Date.now, config: { pollBackoffMs: [200] }, callFinished,
        validate: draft => generation.validate(draft), estimate: task => generation.estimate(task),
        submit: (task, route) => generation.submit(task, route),
        modelKind: modelKey => generation.listModels().find(item => item.key === modelKey)?.kind,
        resolveCaller: (format, modelKey) => generation.callers.resolve(format, modelKey),
        selectConnection: request => connections.select(request), listConnections: kind => connections.list(kind),
        resolveRoute: async (record, taskId, submissionToken, signal) => ({
          taskId, submissionToken, signal, source: record.source, connectionId: record.id, format: record.format,
          baseUrl: record.baseUrl,
          transport: {
            async request(input, init) {
              const request = new Request(input, init)
              calls.push(request.method + ' ' + request.url)
              if (request.method === 'POST') return Response.json({ id: 'accepted' })
              return Response.json({ id: 'accepted', status: 'succeeded', url: cdn, seconds: 4 })
            },
          },
        }),
      })
      const close = async () => { tasks.dispose(); await ctx.fiber.dispose() }
      onTestFinished(close)
      return { ctx, tasks, close }
    }
    const first = open()
    example.apply(first.ctx)
    const { id } = first.tasks.create({ origin, draft: { model: key, params: { prompt: '清晨' } }, source: 'byok', idempotencyKey: 'video' })
    await vi.waitFor(() => { expect(first.tasks.get(id)?.providerTaskId).toBe('accepted') })
    await first.close()
    const restarted = open()
    await Promise.resolve()
    expect(restarted.tasks.get(id)?.status).toBe('running')
    example.apply(restarted.ctx)
    restarted.tasks.vendorChanged({ keys: [key], available: true })
    restarted.tasks.vendorChanged({ keys: [key], available: true })
    await vi.waitFor(() => { expect(restarted.tasks.get(id)?.status).toBe('succeeded') })
    expect(calls).toEqual([`POST ${connection.baseUrl}/videos`, `GET ${connection.baseUrl}/videos/accepted`])
    expect(fetchResult).toHaveBeenCalledOnce()
    expect(callFinished).toHaveBeenCalledWith(expect.objectContaining({ operation: 'poll', quantity: 4, metric: 'duration_second' }))
    expect(restarted.tasks.get(id)?.resources).toHaveLength(1)
  })

  it.each([
    ['image', 'image/png; name=still.png', undefined], ['image', 'application/octet-stream', undefined], ['image', undefined, undefined],
    ['video', 'video/mp4; codecs="avc1.42E01E, mp4a.40.2"', 4], ['video', undefined, '4'],
  ] as const)('stores and meters a local %s result served as %s with seconds %j', async (kind, contentType, seconds) => {
    const { deps, store, service } = await fixture()
    service.dispose()
    const example = await import(new URL(
      '../../../agent/skills/model-plugin/template/index.js', import.meta.url).href) as { apply: (ctx: Context) => void }
    const baseUrl = 'http://127.0.0.1:9234/v1'
    const key = ModelKeySchema.parse(kind === 'image' ? 'image/river/still' : 'video/river/motion')
    const file = kind === 'video' ? Buffer.from('0000ftypmp42')
      : await sharp({ create: { width: 3, height: 2, channels: 3, background: 'blue' } }).png().toBuffer()
    store.ffmpeg = {
      async probe() {
        return { format: { format_name: 'mp4', duration: '4' },
          streams: [{ codec_type: 'video', duration: '4', width: 40, height: 30 }] }
      },
      async run() { return '' },
    }
    const ctx = new Context()
    const connections = new FakeConnectionsService()
    const generation = connections.generation
    ctx.provide('connections', connections)
    ctx.provide('generation', generation)
    connections.upsert({ ...binding, kind, pluginVendor: true, vendor: 'river', models: [key], baseUrl, format: 'river-v1' })
    example.apply(ctx)
    const callFinished = vi.fn<NonNullable<GenTaskDependencies['callFinished']>>()
    const tasks = new GenTasksService({
      ...deps, now: Date.now, config: { pollBackoffMs: [10] }, callFinished,
      validate: draft => generation.validate(draft), estimate: task => generation.estimate(task),
      submit: (task, route) => generation.submit(task, route),
      modelKind: modelKey => generation.listModels().find(item => item.key === modelKey)?.kind,
      resolveCaller: (format, modelKey) => generation.callers.resolve(format, modelKey),
      selectConnection: request => connections.select(request), listConnections: use => connections.list(use),
      resolveRoute: async (record, taskId, submissionToken, signal) => ({
        taskId, submissionToken, signal, source: record.source, connectionId: record.id, format: record.format, baseUrl,
        transport: {
          async request(input, init) {
            const { method, url } = new Request(input, init)
            if (url === baseUrl + '/files/result') return new Response(file, { headers: contentType ? { 'content-type': contentType } : {} })
            const result = { url: baseUrl + '/files/result' }
            if (kind === 'image') return Response.json(result)
            return Response.json(method === 'POST' ? { id: 'accepted' } : { ...result, id: 'accepted', status: 'succeeded', seconds })
          },
        },
      }),
    })
    onTestFinished(async () => { tasks.dispose(); await ctx.fiber.dispose() })
    const { id } = tasks.create({ origin, draft: { model: key, params: { prompt: '清晨' } }, source: 'byok', idempotencyKey: 'local' })
    await vi.waitFor(() => { expect(tasks.get(id)?.status).toBe('succeeded') })
    const resources = tasks.get(id)!.resources
    expect(resources).toHaveLength(1)
    expect(store.get(resources[0]!.mediaId)).toMatchObject({ mime: kind === 'image' ? 'image/png' : 'video/mp4', bytes: file.length })
    expect(callFinished).toHaveBeenCalledWith(expect.objectContaining(
      kind === 'image' ? { operation: 'start', quantity: 1, metric: 'image' } : { operation: 'poll', quantity: 4, metric: 'duration_second' }))
  })

  function agentInput(sessionId: string) {
    const initiator = TaskOriginSchema.parse({ ...origin, initiator: { author: 'agent', sessionId, callId: 'call' } }).initiator
    if (initiator.author !== 'agent') throw new Error('Expected an agent')
    return { draft: { model }, origin: { ...origin, initiator }, source: 'byok' as const, idempotencyKey: 'agent' }
  }

  describe.each(['confirmed', 'direct'] as const)('review before %s video generation', mode => {
    async function reviewHost(scenario: 'normal' | 'timeout' | 'retry' | 'async' = 'normal', relay?: MediaRelay, uploadTimeoutMs = 600_000) {
      const { service, env, deps, store, media } = await fixture()
      service.dispose()
      env.database.registerMigrations('media_review', MEDIA_REVIEW_MIGRATIONS)
      const key = relay ? volcengineSeedance20Spec.key : ModelKeySchema.parse('video/demo/frames')
      const first = { ...binding, kind: 'video' as const, models: [key], secretRef: 'TEST_KEY', vendor: 'relay', pluginVendor: true as const }
      const second = { ...first, id: newConnectionId() }
      const foreign = { ...first, id: newConnectionId() }
      const connections = [first, foreign, second]
      const keys = new Map([['TEST_KEY', 'token']])
      const review = new MediaReviewService({
        database: env.database, mediaStore: store, connections: { list: () => connections },
        credentials: {
          resolve: async ref => ({ value: keys.get(ref)!, source: 'keychain' }),
          set: async (ref, value) => { keys.set(ref, value) }, unset: async ref => { keys.delete(ref) },
        },
        transport: { request: vi.fn() },
      }, { pollMs: 5, uploadTimeoutMs })
      const gate = Promise.withResolvers<Inspection>()
      const inspect = vi.fn(() => gate.promise)
      const upload = vi.fn(async () => 'remote')
      const adapter: ReviewAdapter = {
        id: 'demo', apiVersion: 1, name: 'Demo', helpUrl: 'https://demo.invalid', settings: [],
        credential: 'connection', source: 'file', supports: [key], reviews: ['image'],
        limits: { image: { formats: ['image/png'], maxBytes: 10_000 } },
        appliesTo: () => true, setup: async ({ connection }) => connection.id === foreign.id ? 'other' : 'same',
        submit: upload, inspect, find: async () => undefined,
      }
      const enable = () => review.register(relay ? {
        ...adapter, source: 'url',
        limits: { ...adapter.limits, video: { formats: ['video/mp4'], maxBytes: 50 } },
      } : adapter, relay)
      const disable = enable()
      const ctx = new Context()
      const generation = new HuaGenerationService(undefined, undefined, undefined, ctx)
      generation.models.register(volcengineSeedance20Spec)
      const preflight = vi.fn((modelKey: typeof key) => connections.some(item => review.videoRelay(item, modelKey)) ? true as const : undefined)
      ctx.on('hua/generation/can-relay-video', preflight)
      for (const item of connections) if (!relay || item !== foreign) await review.configure(item.id, adapter.id, {})
      vi.spyOn(store, 'projectAccess').mockReturnValue(true)
      const projectId = newProjectId()
      const payloads: string[][] = []
      const submit = vi.fn<GenTaskDependencies['submit']>(async (task, route) => {
        route.beforeStart?.()
        const urls: string[] = []
        for (const item of task.media) urls.push(String(await route.resolveMedia?.(item)))
        payloads.push(urls)
        if (scenario === 'retry' && payloads.length === 1) throw new RetryableSubmissionRejection('rejected')
        if (scenario === 'async') return { status: 'running', providerTaskId: 'accepted' }
        return { status: 'succeeded', outputs: [{ mediaObjectId: media.id }] }
      })
      const poll = vi.fn<NonNullable<ModelCaller['poll']>>().mockResolvedValue({
        status: 'succeeded', providerTaskId: 'accepted', outputs: [{ mediaObjectId: media.id }],
      })
      const select = vi.fn<GenTaskDependencies['selectConnection']>(request => {
        const choice = connections.find(item => request.allowedConnectionIds?.includes(item.id)
          && !request.excludedConnectionIds?.includes(item.id))
        if (!choice) throw new GenerationError('Unavailable', 'HUA_GEN_CONNECTION_MISSING')
        return choice
      })
      const queryByToken = vi.fn<NonNullable<genTasksPlugin.TaskCaller['queryByToken']>>()
      const open = (candidates = () => connections) => new GenTasksService({
        ...deps, mediaReview: review, candidates, now: () => Date.now(),
        config: { ...(relay ? { pollBackoffMs: [500] } : { defaultDeadlineMs: 60_000 }), ...(scenario === 'timeout' && { preparationDeadlineMs: 150 }) },
        resolveCaller: (...args) => ({ ...deps.resolveCaller(...args), poll, queryByToken }),
        validate: (draft, phase) => relay ? generation.validate(draft, phase) : { ...validate(draft), kind: 'video', media: draft.media ?? [] },
        listConnections: () => connections, selectConnection: select, submit, createToken: () => uuidv7(),
        canvas: () => ({
          get: () => ({ id: origin.canvasId, title: 'c', projectId, createdAt: 1, updatedAt: 1 }),
          read: (): never => { throw new Error('Unexpected standalone canvas') },
        }),
      })
      const tasks = open()
      const original = agentInput('mrv')
      const input = {
        ...original, draft: {
          model: key, realPersonMode: true,
          media: (['first_frame', 'last_frame', 'reference'] as const).map(role => ({ mediaObjectId: media.id, role, kind: 'image' as const })),
        },
        ...(mode === 'direct' && { quote: { direct: true as const, currency: 'USD', amount: 1, metrics: {} } }),
      }
      const holds = () => env.database.read(db => genTasksPlugin.readTaskReservations(db, original.origin.initiator.sessionId))
      const close = cleanup
      cleanup = async () => { tasks.dispose(); await review.dispose(); await ctx.fiber.dispose(); await close?.() }
      return { tasks, open, input, inspect, gate, upload, review, connections, submit, poll, payloads, select, holds, foreign, disable, enable, adapter, store, preflight, queryByToken }
    }

    async function withVideo(scenario: 'retry' | 'async' | 'normal', uploadTimeoutMs?: number) {
      vi.stubEnv('HUA_MODEL_MODE', 'real')
      onTestFinished(() => { vi.unstubAllEnvs() })
      const put = vi.fn<MediaRelay['put']>(async (_context, key) => 'https://private.invalid/' + key + '?signature=private')
      const remove = vi.fn<MediaRelay['remove']>(async () => {})
      const host = await reviewHost(scenario, { put, remove, setup: async () => {} }, uploadTimeoutMs)
      host.store.ffmpeg = {
        async probe() {
          return { format: { format_name: 'mp4', duration: '4' },
            streams: [{ codec_type: 'video', duration: '4', width: 640, height: 480 }] }
        },
        async run() { return '' },
      }
      const importVideo = (tag: string) => host.store.importStream(new ReadableStream({
        start(controller) { controller.enqueue(Buffer.from('0000ftypmp42' + tag)); controller.close() },
      }), { purpose: 'generation_output' })
      const video = await importVideo('')
      const item = { kind: 'video', role: 'reference', mediaObjectId: video.id } as const
      const input = { ...host.input, draft: { model: host.input.draft.model, params: { prompt: '海浪' }, media: [item, item] } }
      return { ...host, put, remove, input, importVideo, image: host.input.draft.media.find(media => media.role === 'reference')! }
    }

    it.each(['single', 'review', 'multiple', 'switch', 'late relay'] as const)('gives paid generation the full deadline after slow video preparation (%s)', async scenario => {
      const { tasks, input, put, submit, poll, open, disable, enable, review, importVideo } = await withVideo('async')
      const draft = { ...input.draft, realPersonMode: scenario === 'review' }
      if (scenario === 'multiple') {
        const second = await importVideo('second')
        draft.media[1] = { ...draft.media[0]!, mediaObjectId: second.id }
      }
      vi.useFakeTimers({ now: 1_000, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      const minute = 60_000
      put.mockImplementation((_context, key) => new Promise(resolve => {
        setTimeout(() => { resolve('https://private.invalid/' + key) }, 9 * minute)
      }))
      const { id, deadlineAt } = tasks.create({ ...input, draft })
      let current = tasks
      let dispatchedAt = 0
      let savedDeadline = 0
      const start = submit.getMockImplementation()!
      if (scenario === 'switch') submit.mockRejectedValueOnce(new RetryableSubmissionRejection('not accepted'))
      submit.mockImplementation(async (task, route) => {
        dispatchedAt = Date.now()
        savedDeadline = current.requireTask(id).deadlineAt
        return { ...await start(task, route), retryAfterMs: 7 * minute }
      })
      try {
        if (scenario === 'late relay') {
          tasks.dispose()
          disable()
          const waiting = vi.spyOn(review, 'waitForVideoRelay')
          current = open()
          await vi.waitFor(() => { expect(waiting).toHaveBeenCalledOnce() })
          await vi.advanceTimersByTimeAsync(deadlineAt - Date.now() - 1_000)
          expect(submit).not.toHaveBeenCalled()
          enable()
        }
        const uploads = scenario === 'multiple' || scenario === 'switch' ? 2 : 1
        let uploadDeadline = 0
        for (let n = 1; n <= uploads; n++) {
          await vi.waitFor(() => { expect(put).toHaveBeenCalledTimes(n) })
          if (n === 1) uploadDeadline = current.requireTask(id).deadlineAt
          else expect(current.requireTask(id).deadlineAt).toBe(uploadDeadline)
          await vi.advanceTimersByTimeAsync(9 * minute)
        }
        await vi.waitFor(() => { expect(current.requireTask(id).status).toBe('running') })
        if (scenario === 'review') {
          current.dispose()
          await vi.advanceTimersByTimeAsync(minute)
          current = open()
          expect(current.requireTask(id).deadlineAt).toBe(savedDeadline)
        }
        await vi.advanceTimersByTimeAsync(dispatchedAt + 7 * minute - Date.now())
        expect(current.requireTask(id)).toMatchObject({ status: 'succeeded', deadlineAt: dispatchedAt + 15 * minute })
        expect(savedDeadline).toBe(dispatchedAt + 15 * minute)
        expect(put).toHaveBeenCalledTimes(uploads)
        expect(submit).toHaveBeenCalledTimes(scenario === 'switch' ? 2 : 1)
        expect(poll).toHaveBeenCalledOnce()
      } finally {
        current.dispose()
      }
    })

    it('does not dispatch or switch connections when saving the generation deadline fails', async () => {
      const { tasks, input, submit, put, select, holds } = await withVideo('normal')
      tasks.dependencies.database.transaction(db => {
        db.exec(`CREATE TRIGGER fail_generation_deadline BEFORE UPDATE OF deadline_at ON gen_tasks
          WHEN OLD.status='submitting' BEGIN SELECT RAISE(ABORT,'write failed'); END`)
      })
      const { id } = tasks.create(input)
      await vi.waitFor(() => { expect(tasks.get(id)).toMatchObject({ status: 'failed', errorCode: 'HUA_TASK_PERSISTENCE_FAILED' }) })
      expect(put).toHaveBeenCalledOnce()
      expect(submit).not.toHaveBeenCalled()
      expect(select).toHaveBeenCalledOnce()
      expect(holds()).toEqual([])
    })

    it('submits once and removes the relay object when the same credentials are rechecked during upload', async () => {
      const { tasks, input, submit, put, remove, connections, adapter, review, disable, foreign } = await withVideo('normal')
      disable()
      review.register({
        ...adapter, source: 'url', credential: 'own',
        limits: { ...adapter.limits, video: { formats: ['video/mp4'], maxBytes: 50 } },
        settings: [{ type: 'secret', key: 'key', label: { en: 'Key', zh: '密钥' } }],
      }, { setup: async () => {}, put, remove })
      for (const connection of connections) {
        if (connection !== foreign) await review.configure(connection.id, adapter.id, { key: 'relay-token' })
      }
      put.mockImplementationOnce(async ({ connection }, key) => {
        await review.configure(connection.id, adapter.id)
        return 'https://private.invalid/' + key
      })
      const { id } = tasks.create(input)
      await vi.waitFor(() => { expect(tasks.get(id)?.status).toBe('succeeded') })
      await vi.waitFor(() => { expect(remove).toHaveBeenCalledOnce() })
      expect(put).toHaveBeenCalledOnce()
      expect(submit).toHaveBeenCalledOnce()
      expect(remove.mock.calls[0]![1]).toBe(put.mock.calls[0]![1])
    })

    it('leaves a superseding submission untouched when a video upload finishes late', async () => {
      const { tasks, input, submit, put, remove } = await withVideo('normal')
      const release = vi.spyOn(tasks.dependencies, 'releaseConnection')
      const { id } = tasks.create(input)
      const nextDeadline = Date.now() + 60_000
      put.mockImplementationOnce(async () => {
        tasks.dependencies.database.transaction(db => {
          db.run('UPDATE gen_tasks SET submission_token=?,deadline_at=? WHERE id=?', [uuidv7(), nextDeadline, id])
        })
        return 'https://private.invalid/video'
      })
      await vi.waitFor(() => { expect(release).toHaveBeenCalledOnce() })
      expect(tasks.get(id)).toMatchObject({ status: 'submitting', deadlineAt: nextDeadline })
      expect(submit).not.toHaveBeenCalled()
      expect(remove).not.toHaveBeenCalled()
    })

    it('times out a missing paid receipt on the generation timer without resubmitting', async () => {
      const { tasks, input, submit, poll } = await withVideo('async')
      const receipt = Promise.withResolvers<ProviderStart>()
      submit.mockReturnValueOnce(receipt.promise)
      vi.useFakeTimers({ now: 1_000, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      const { id } = tasks.create(input)
      await vi.waitFor(() => { expect(submit).toHaveBeenCalledOnce() })
      await vi.advanceTimersByTimeAsync(tasks.requireTask(id).deadlineAt - Date.now() - 1)
      expect(tasks.requireTask(id).status).toBe('submitting')
      await vi.advanceTimersByTimeAsync(1)
      receipt.resolve({ status: 'running', providerTaskId: 'late' })
      await vi.advanceTimersByTimeAsync(0)
      expect(tasks.get(id)).toMatchObject({ status: 'unknown', errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN' })
      expect(submit).toHaveBeenCalledOnce()
      expect(poll).not.toHaveBeenCalled()
    })

    it('relays one video per authorized attempt and uses a new URL after explicit rejection', async () => {
      const { tasks, input, put, remove, submit, select, payloads, foreign } = await withVideo('retry')
      const { id } = tasks.create(input)
      await vi.waitFor(() => { expect(tasks.get(id)?.status).toBe('succeeded') })
      expect(put).toHaveBeenCalledTimes(2)
      expect(submit).toHaveBeenCalledTimes(2)
      await vi.waitFor(() => { expect(remove).toHaveBeenCalledTimes(2) })
      expect(remove.mock.calls.map(([, key]) => key)).toEqual(put.mock.calls.map(([, key]) => key))
      expect(payloads[0]?.[0]).not.toEqual(payloads[1]?.[0])
      for (const pair of payloads) {
        expect(pair[0]).toMatch(/^https:.*signature=private$/)
        expect(pair[0]).toBe(pair[1])
      }
      expect(JSON.stringify(tasks.get(id))).not.toContain('signature')
      for (const [request] of select.mock.calls) expect(request.allowedConnectionIds).not.toContain(foreign.id)
    })

    it('resumes polling with the same cleanup key, without uploading or paying twice', async () => {
      const { tasks, input, put, remove, submit, open } = await withVideo('async')
      const { id } = tasks.create(input)
      await vi.waitFor(() => { expect(tasks.get(id)?.status).toBe('running') })
      tasks.dispose()
      expect(remove).not.toHaveBeenCalled()
      const resumed = open()
      try {
        await vi.waitFor(() => { expect(resumed.get(id)?.status).toBe('succeeded') }, { timeout: 5000 })
        expect(submit).toHaveBeenCalledOnce()
        expect(put).toHaveBeenCalledOnce()
        await vi.waitFor(() => { expect(remove).toHaveBeenCalledOnce() })
        expect(remove.mock.calls[0]![1]).toBe(put.mock.calls[0]![1])
      } finally {
        resumed.dispose()
      }
    })

    it.each(['running', 'submitting'])('recovers a %s Seedance video without a relay or a second charge', async status => {
      const { tasks, input, put, submit, open, disable, preflight, poll, queryByToken, review, enable, remove } = await withVideo('async')
      const { id } = tasks.create(input)
      await vi.waitFor(() => { expect(tasks.get(id)?.status).toBe('running') })
      const token = submit.mock.calls[0]![1].submissionToken
      tasks.dispose()
      disable()
      expect(() => tasks.dependencies.validate(input.draft)).toThrow(/公网 HTTPS/)
      preflight.mockClear()
      if (status === 'submitting') {
        tasks.dependencies.database.transaction(db => {
          db.run("UPDATE gen_tasks SET status='submitting',provider_task_id=NULL,next_poll_at=NULL WHERE id=?", [id])
          db.run("UPDATE gen_task_attempts SET state='submitting' WHERE task_id=?", [id])
        })
        queryByToken.mockResolvedValue({ status: 'running', providerTaskId: 'accepted' })
      }
      const resumed = open()
      try {
        await vi.waitFor(() => { expect(resumed.get(id)?.status).toBe('succeeded') }, { timeout: 5000 })
        expect(preflight).not.toHaveBeenCalled()
        if (status === 'submitting') expect(queryByToken).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({ submissionToken: token }))
        else expect(queryByToken).not.toHaveBeenCalled()
        expect(poll).toHaveBeenCalledOnce()
        expect(remove).not.toHaveBeenCalled()
        enable()
        await review.cleanup()
        expect(remove).toHaveBeenCalledExactlyOnceWith(expect.anything(), put.mock.calls[0]![1])
        expect(put).toHaveBeenCalledOnce()
        expect(submit).toHaveBeenCalledOnce()
      } finally {
        resumed.dispose()
      }
    })

    it('keeps the hold and reviewed image while a separate channel loads before video preflight', async () => {
      const { tasks, input, image, upload, open, inspect, gate, review, connections, holds, submit, preflight } = await withVideo('normal')
      const draft = { ...input.draft, realPersonMode: true, media: [image, input.draft.media[0]!] }
      const { id, deadlineAt } = tasks.create({ ...input, draft })
      await vi.waitFor(() => { expect(inspect).toHaveBeenCalledOnce() })
      tasks.dispose()
      preflight.mockClear()
      let enabled = false
      const resumed = open(() => enabled ? connections : [])
      try {
        await vi.waitFor(() => { expect(resumed.get(id)?.modelDisplay?.unavailable).toBe(true) })
        expect(resumed.get(id)).toMatchObject({ status: 'queued', deadlineAt })
        expect(holds()).toHaveLength(1)
        expect(review.progress(id)).toEqual({ ready: 0, total: 1 })
        expect(preflight).not.toHaveBeenCalled()
        expect(submit).not.toHaveBeenCalled()
        gate.resolve({ state: 'ready', ref: 'asset://verified' })
        enabled = true
        review.recheckWaiting()
        await vi.waitFor(() => { expect(resumed.get(id)?.status).toBe('succeeded') })
        expect(upload).toHaveBeenCalledOnce()
        expect(submit).toHaveBeenCalledOnce()
        expect(holds()).toEqual([])
      } finally {
        resumed.dispose()
      }
    })

    it.each(['resume', 'cancel'])('waits for a late video relay before rechecking a queued Seedance task (%s)', async action => {
      const { tasks, input, put, submit, open, disable, enable, preflight, review } = await withVideo('normal')
      const { id, deadlineAt } = tasks.create(input)
      tasks.dispose()
      disable()
      preflight.mockClear()
      const waiting = vi.spyOn(review, 'waitForVideoRelay')
      const resumed = open()
      try {
        await vi.waitFor(() => { expect(waiting).toHaveBeenCalledOnce() })
        expect(resumed.get(id)).toMatchObject({ status: 'queued', deadlineAt })
        expect(preflight).not.toHaveBeenCalled()
        expect(put).not.toHaveBeenCalled()
        if (action === 'cancel') await resumed.cancel(id)
        enable()
        if (action === 'cancel') {
          expect(waiting.mock.calls[0]![0].signal.aborted).toBe(true)
          expect(resumed.get(id)?.status).toBe('cancelled')
          expect(submit).not.toHaveBeenCalled()
        } else {
          await vi.waitFor(() => { expect(resumed.get(id)?.status).toBe('succeeded') })
          expect(preflight).toHaveBeenCalledOnce()
          expect(put).toHaveBeenCalledOnce()
          expect(submit).toHaveBeenCalledOnce()
        }
      } finally {
        resumed.dispose()
      }
    })

    it('does not upload or dispatch after losing access to the original', async () => {
      const { tasks, input, put, remove, submit, store } = await withVideo('normal')
      vi.spyOn(store, 'projectAccess').mockReturnValue(false)
      const { id } = tasks.create(input)
      await vi.waitFor(() => { expect(tasks.get(id)?.status).toBe('failed') })
      expect(put).not.toHaveBeenCalled()
      expect(remove).not.toHaveBeenCalled()
      expect(submit).not.toHaveBeenCalled()
    })

    it.each(['timeout', 'deadline', 'cancel'] as const)('stops a video upload before dispatch on %s', async reason => {
      const { tasks, input, put, submit } = await withVideo('normal', reason === 'timeout' ? 5000 : 3_600_000)
      const transfer = Promise.withResolvers<string>()
      put.mockImplementationOnce(() => transfer.promise)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      const { id } = tasks.create(input)
      await vi.waitFor(() => { expect(put).toHaveBeenCalledOnce() })
      if (reason === 'cancel') await tasks.cancel(id)
      else await vi.advanceTimersByTimeAsync(reason === 'timeout' ? 5000 : tasks.requireTask(id).deadlineAt - Date.now())
      expect(put.mock.calls[0]![0].signal.aborted).toBe(true)
      const codes = { timeout: 'HUA_MEDIA_REVIEW_UPLOAD_TIMEOUT', deadline: 'HUA_TASK_DEADLINE_EXCEEDED', cancel: 'HUA_TASK_CANCELLED' }
      expect(tasks.get(id)?.errorCode).toBe(codes[reason])
      transfer.resolve('https://private.invalid/?signature=secret')
      await vi.advanceTimersByTimeAsync(0)
      expect(submit).not.toHaveBeenCalled()
      expect(JSON.stringify(tasks.get(id))).not.toContain('signature')
    })

    it('reports a reference image upload timeout before submitting for review or generation', async () => {
      const transfer = Promise.withResolvers<string>()
      const put = vi.fn<MediaRelay['put']>(() => transfer.promise)
      const { tasks, input, upload, submit, holds } = await reviewHost('normal', {
        setup: async () => {}, put, remove: async () => {},
      })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      const draft = { ...input.draft, params: { prompt: '海浪' }, media: input.draft.media.filter(item => item.role === 'reference') }
      const { id } = tasks.create({ ...input, draft })
      await vi.waitFor(() => { expect(put).toHaveBeenCalledOnce() })
      await vi.advanceTimersByTimeAsync(600_000)
      transfer.resolve('https://private.invalid/?signature=secret')
      await vi.advanceTimersByTimeAsync(0)
      expect(tasks.get(id)).toMatchObject({ status: 'failed', errorCode: 'HUA_MEDIA_REVIEW_UPLOAD_TIMEOUT' })
      expect(holds()).toEqual([])
      expect(upload).not.toHaveBeenCalled()
      expect(submit).not.toHaveBeenCalled()
    })

    it('blocks paid dispatch after a relay error without exposing the signed URL', async () => {
      const { tasks, input, put, submit } = await withVideo('normal')
      put.mockRejectedValueOnce(new Error('https://private.invalid/?signature=private'))
      const { id } = tasks.create(input)
      await vi.waitFor(() => { expect(tasks.get(id)?.status).toBe('failed') })
      expect(JSON.stringify(tasks.get(id))).not.toContain('signature')
      expect(submit).not.toHaveBeenCalled()
    })

    it.each([false, true])('never resends a confirmed rejection when the review adapter reloads (%s)', async reload => {
      const { tasks, input, gate, select, submit, foreign, review, disable, enable } = await reviewHost('retry')
      if (reload) {
        const send = submit.getMockImplementation()!
        submit.mockImplementationOnce(async (...args) => {
          try {
            return await send(...args)
          } finally {
            disable()
            enable()
          }
        })
      }
      const { id } = tasks.create({ ...input, selectedServiceId: foreign.id })
      gate.resolve({ state: 'ready', ref: 'asset://verified' })
      await vi.waitFor(() => { expect(tasks.get(id)?.status).toBe('failed') })
      expect(review.list()[0]?.space).toContain('other')
      expect(select).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        selectedServiceId: foreign.id, allowedConnectionIds: [foreign.id],
      }))
      expect(submit).toHaveBeenCalledOnce()
      expect(tasks.get(id)).toMatchObject({ connectionId: foreign.id, serviceName: foreign.upstream, selectedServiceId: foreign.id, attempt: 1 })
    })

    it('shares all frame uses, dispatches only reviewed references and limits retries to the same space', async () => {
      const host = await reviewHost('retry')
      const { tasks, input, gate, inspect, select, holds, upload, submit, payloads, review, foreign } = host
      const { id } = tasks.create(input)
      expect(tasks.create(input).id).toBe(id)
      await vi.waitFor(() => { expect(inspect).toHaveBeenCalledOnce() })
      expect(tasks.get(id)).toMatchObject({ status: 'queued', attempt: 0 })
      expect(holds()).toHaveLength(1)
      expect(submit).not.toHaveBeenCalled()
      gate.resolve({ state: 'ready', ref: 'asset://verified' })
      await vi.waitFor(() => { expect(tasks.get(id)?.status).toBe('succeeded') })
      expect(upload).toHaveBeenCalledOnce()
      expect(payloads).toEqual(Array.from({ length: 2 }, () => Array<string>(3).fill('asset://verified')))
      expect(select).toHaveBeenCalledTimes(2)
      for (const [request] of select.mock.calls) expect(request.allowedConnectionIds).not.toContain(foreign.id)
      expect(review.list()[0]?.tasks).toEqual([])
      expect(holds()).toEqual([])
    })

    it.each(['cancel', 'blocked', 'timeout', 'rejected'] as const)('releases the hold without dispatch on %s', async reason => {
      const { tasks, input, inspect, gate, holds, submit, review } = await reviewHost(reason === 'timeout' ? 'timeout' : 'normal')
      const { id } = tasks.create(input)
      await vi.waitFor(() => { expect(inspect).toHaveBeenCalledOnce() })
      if (reason === 'cancel') await tasks.cancel(id)
      if (reason === 'blocked') tasks.dependencies.database.transaction(db => { tasks.blockSubmission(db, input.idempotencyKey) })
      if (reason === 'timeout') await vi.waitFor(() => { expect(tasks.get(id)?.errorCode).toBe('HUA_TASK_DEADLINE_EXCEEDED') })
      gate.resolve(reason === 'rejected' ? { state: 'rejected' } : { state: 'ready', ref: 'asset://late' })
      await vi.waitFor(() => { expect(holds()).toEqual([]) })
      expect(tasks.get(id)?.status).toBe(reason === 'cancel' || reason === 'blocked' ? 'cancelled' : 'failed')
      expect(review.list()[0]?.tasks).toEqual([])
      expect(submit).not.toHaveBeenCalled()
    })

    it('gives a late preparation the full generation deadline and resumes the paid poll after restart', async () => {
      const { tasks, input, inspect, gate, submit, poll, open, holds, disable, enable } = await reviewHost('async')
      vi.useFakeTimers({ now: 1_000, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      disable()
      const { id, deadlineAt } = tasks.create(input)
      expect(deadlineAt).toBe(1_000 + 30 * 60_000)
      // 等待插件计入准备期限，单次查询仍须在普通请求时限内完成。
      await vi.advanceTimersByTimeAsync(deadlineAt - Date.now() - 10_000)
      expect(inspect).not.toHaveBeenCalled()
      expect(tasks.get(id)?.modelDisplay?.unavailable).toBe(true)
      enable()
      await vi.waitFor(() => { expect(inspect).toHaveBeenCalledOnce() })
      expect(tasks.get(id)?.modelDisplay).toMatchObject({ unavailable: false, review: { ready: 0, total: 1 } })
      await vi.advanceTimersByTimeAsync(deadlineAt - Date.now() - 100)
      gate.resolve({ state: 'ready', ref: 'asset://verified' })
      await vi.advanceTimersByTimeAsync(0)
      const generationDeadline = deadlineAt - 100 + 60_000
      expect(tasks.get(id)).toMatchObject({ status: 'running', providerTaskId: 'accepted', deadlineAt: generationDeadline })
      tasks.dispose()
      await vi.advanceTimersByTimeAsync(500)
      const restarted = open()
      try {
        expect(restarted.get(id)?.deadlineAt).toBe(generationDeadline)
        await vi.advanceTimersByTimeAsync(2_000)
        expect(restarted.get(id)?.status).toBe('succeeded')
        expect(submit).toHaveBeenCalledOnce()
        expect(poll).toHaveBeenCalledOnce()
        expect(poll.mock.calls[0]?.[1].providerTaskId).toBe('accepted')
        expect(holds()).toEqual([])
      } finally {
        restarted.dispose()
      }
    })

    it('rejects a preparation expiring during connection selection before claiming a paid attempt', async () => {
      const { tasks, input, gate, select, submit, holds } = await reviewHost()
      vi.useFakeTimers({ now: 1_000, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      const release = vi.spyOn(tasks.dependencies, 'releaseConnection')
      const choose = select.getMockImplementation()!
      const { id, deadlineAt } = tasks.create(input)
      select.mockImplementationOnce(request => {
        vi.setSystemTime(deadlineAt)
        return choose(request)
      })
      gate.resolve({ state: 'ready', ref: 'asset://verified' })
      await vi.waitFor(() => { expect(holds()).toEqual([]) })
      expect(tasks.get(id)).toMatchObject({ status: 'failed', attempt: 0, errorCode: 'HUA_TASK_DEADLINE_EXCEEDED' })
      expect(release).toHaveBeenCalledOnce()
      expect(submit).not.toHaveBeenCalled()
    })

    it('expires while disabled across restart and gives an explicit retry a fresh preparation deadline', async () => {
      const { tasks, input, inspect, disable, open, review, adapter, gate, holds, submit, upload } = await reviewHost()
      vi.useFakeTimers({ now: 1_000, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      const { id, deadlineAt } = tasks.create(input)
      await vi.waitFor(() => { expect(inspect).toHaveBeenCalledOnce() })
      disable()
      tasks.dispose()
      vi.setSystemTime(deadlineAt)
      const restarted = open()
      try {
        await vi.waitFor(() => { expect(restarted.get(id)?.errorCode).toBe('HUA_TASK_DEADLINE_EXCEEDED') })
        expect(submit).not.toHaveBeenCalled()
        expect(holds()).toEqual([])
        const now = Date.now()
        expect(restarted.retry(id).deadlineAt).toBe(now + 30 * 60_000)
        review.register(adapter)
        gate.resolve({ state: 'ready', ref: 'asset://verified' })
        await vi.waitFor(() => { expect(restarted.get(id)?.status).toBe('succeeded') })
        expect(upload).toHaveBeenCalledOnce()
        expect(submit).toHaveBeenCalledOnce()
      } finally {
        restarted.dispose()
      }
    })

    it.each([false, true])('pauses before dispatch on plugin removal (confirmed service %s)', async confirmed => {
      const { tasks, input, inspect, gate, review, disable, submit, upload, adapter, foreign } = await reviewHost()
      const resolve = tasks.dependencies.resolveRoute
      const route = vi.spyOn(tasks.dependencies, 'resolveRoute').mockImplementationOnce((...args) => {
        disable()
        return resolve(...args)
      })
      const { id, deadlineAt } = tasks.create(confirmed ? { ...input, selectedServiceId: foreign.id } : input)
      await vi.waitFor(() => { expect(inspect).toHaveBeenCalledOnce() })
      gate.resolve({ state: 'ready', ref: 'asset://ok' })
      await vi.waitFor(() => { expect(route).toHaveBeenCalledOnce() })
      expect(tasks.get(id)).toMatchObject({ status: 'queued', deadlineAt })
      expect(submit).not.toHaveBeenCalled()
      review.register(adapter)
      await vi.waitFor(() => { expect(tasks.get(id)?.status).toBe('succeeded') })
      if (confirmed) expect(tasks.get(id)?.connectionId).toBe(foreign.id)
      expect(upload).toHaveBeenCalledOnce()
      expect(submit).toHaveBeenCalledOnce()
    })

    it('fails closed when an image reference is missing', async () => {
      const { tasks, input, review, holds, submit } = await reviewHost()
      vi.spyOn(review, 'prepare').mockResolvedValue({
        references: new Map(), signal: new AbortController().signal, allows: () => true,
      })
      const { id } = tasks.create(input)
      await vi.waitFor(() => { expect(tasks.get(id)?.status).toBe('failed') })
      expect(submit).not.toHaveBeenCalled()
      expect(holds()).toEqual([])
    })

    it('keeps a review queued when the Host disposes registration before the task service', async () => {
      const { tasks, input, inspect, holds, review, submit } = await reviewHost()
      const { id } = tasks.create(input)
      await vi.waitFor(() => { expect(inspect).toHaveBeenCalledOnce() })
      await review.dispose()
      await new Promise(resolve => setImmediate(resolve))
      expect(tasks.get(id)?.status).toBe('queued')
      expect(holds()).toHaveLength(1)
      expect(submit).not.toHaveBeenCalled()
      tasks.dispose()
    })

    it('counts a task waiting on relay review as paused only while no other route can serve it', async () => {
      const { tasks, input, inspect, connections, gate, review, adapter } = await reviewHost()
      const { id } = tasks.create(input)
      await vi.waitFor(() => { expect(inspect).toHaveBeenCalledOnce() })
      const queued = tasks.get(id)!
      expect(queued).toMatchObject({ status: 'queued' })
      expect(queued.connectionId).toBeUndefined()
      const [first, foreign, second] = connections
      const relay = { id: 'relay', modelKeys: new Set<string>(), keys: new Set<string>([queued.model]) }
      const count = (task = queued) => tasks.pausedByRemoval(task, [relay])
      expect(count()).toBe(true)
      // 同一备案空间还有别的渠道时照常执行；别的空间不能接手已占用备案的任务。
      // 改厂商后重新绑定备案空间。
      const move = async (item: typeof second, vendor: string) => {
        Object.assign(item!, { vendor })
        await review.configure(item!.id, adapter.id, {})
      }
      await move(second, 'other')
      expect(count()).toBe(false)
      await move(second, 'relay')
      await move(foreign, 'other')
      expect(count()).toBe(true)
      expect(count({ ...queued, status: 'running', connectionId: first!.id })).toBe(true)
      expect(count({ ...queued, status: 'running', connectionId: foreign!.id })).toBe(false)
      expect(tasks.pausedByRemoval(queued, [{ ...relay, id: 'unrelated' }])).toBe(false)
      // 模型随插件移除时不看渠道；自备密钥的下载和已结束、已暂停的任务不受影响。
      const own = { id: 'owner', modelKeys: new Set<string>([queued.model]), keys: new Set<string>([queued.model]) }
      const owned = (patch: Partial<typeof queued>) => tasks.pausedByRemoval({ ...queued, ...patch }, [own])
      for (const status of ['queued', 'submitting', 'running'] as const) expect(owned({ status })).toBe(true)
      expect(owned({ status: 'downloading', source: 'cloud' })).toBe(true)
      expect(owned({ status: 'downloading' })).toBe(false)
      expect(owned({ status: 'succeeded' })).toBe(false)
      expect(owned({ modelDisplay: { revision: 1, unavailable: true } })).toBe(false)
      expect(owned({ status: 'downloading', source: 'cloud', cloudDisplay: { phase: 'downloading', revision: 1, pause: 'account_mismatch' } })).toBe(false)
      expect(count({ ...queued, source: 'cloud' })).toBe(false)
      gate.resolve({ state: 'ready', ref: 'asset://ok' })
      await vi.waitFor(() => { expect(tasks.get(id)?.status).toBe('succeeded') }, { timeout: 5000 })
    })

    it('restarts a queued preparation and waits for the plugin without uploading or paying twice', async () => {
      const { tasks, input, inspect, gate, holds, upload, review, open, disable, adapter, submit, store } = await reviewHost()
      const { id } = tasks.create(input)
      await vi.waitFor(() => { expect(inspect).toHaveBeenCalledOnce() })
      disable()
      tasks.dispose()
      const access = vi.spyOn(store, 'projectAccess').mockClear().mockImplementationOnce(() => { throw new MediaError('HUA_MEDIA_OWNER_SCOPE_MISSING') })
      const restarted = open()
      try {
        await new Promise(resolve => setImmediate(resolve))
        expect(restarted.get(id)?.status).toBe('queued')
        expect(holds()).toHaveLength(1)
        expect(submit).not.toHaveBeenCalled()
        expect(access).toHaveBeenCalledOnce()
        review.register(adapter)
        gate.resolve({ state: 'ready', ref: 'asset://ok' })
        await vi.waitFor(() => { expect(restarted.get(id)?.status).toBe('succeeded') }, { timeout: 5000 })
        expect(upload).toHaveBeenCalledOnce()
        expect(submit).toHaveBeenCalledOnce()
        expect(holds()).toEqual([])
      } finally {
        restarted.dispose()
      }
    })
  })

  describe.each(['image', 'video'] as const)('%s vendor lifecycle', kind => {
    const key = ModelKeySchema.parse(`${kind}/river/demo`)
    const connection = { ...binding, kind, pluginVendor: true as const, vendor: 'river', models: [key] }

    async function setup(channelAvailable?: () => boolean) {
      const { service, deps, media, store } = await fixture()
      service.dispose()
      vi.useFakeTimers({ now: 1000, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      let installed = true
      let token = 0
      const callFinished = vi.fn<NonNullable<GenTaskDependencies['callFinished']>>()
      const start = vi.fn<GenTaskDependencies['submit']>(async () => ({ status: 'running', providerTaskId: 'accepted' }))
      const poll = vi.fn<NonNullable<ModelCaller['poll']>>(async () => ({ status: 'running', providerTaskId: 'accepted' }))
      const queryByToken = vi.fn<NonNullable<genTasksPlugin.TaskCaller['queryByToken']>>()
      const resolveRoute = vi.fn(deps.resolveRoute)
      const estimate = vi.fn(deps.estimate)
      const releaseConnection = vi.fn()
      const projectId = newProjectId()
      const open = () => {
        const tasks = new GenTasksService({
          ...deps, now: Date.now, config: { defaultDeadlineMs: 100, pollBackoffMs: [10] },
          createToken: () => String(++token), callFinished, releaseConnection, resolveRoute, estimate,
          modelKind: () => installed ? kind : undefined,
          ...(channelAvailable && { channelAvailable }),
          validate(draft) {
            if (!installed) throw new GenerationError('Vendor disabled', 'HUA_GEN_MODEL_NOT_FOUND')
            return { ...validate(draft), kind, media: draft.media ?? [] }
          },
          canvas: () => ({
            get: () => ({ id: origin.canvasId, title: 'c', projectId, createdAt: 1, updatedAt: 1 }),
            read: (): never => { throw new Error('Unexpected standalone canvas') },
          }),
          selectConnection: () => connection, listConnections: () => [connection],
          resolveCaller: () => ({ ...deps.resolveCaller(connection.format, key), key, poll, queryByToken }),
          submit(task, route) {
            if (!installed) throw new GenerationError('Vendor disabled', 'HUA_GEN_MODEL_NOT_FOUND')
            route.beforeStart?.()
            return start(task, route)
          },
        })
        const close = cleanup
        cleanup = async () => { tasks.dispose(); await close?.() }
        return tasks
      }
      const tasks = open()
      const change = (available: boolean, current = tasks) => {
        installed = available
        current.vendorChanged({ keys: [key], available })
      }
      const create = (withMedia = false) => tasks.create({
        ...agentInput('owner'), draft: {
          model: key,
          ...(withMedia && { media: [{ mediaObjectId: media.id, kind: 'image' as const, metadata: { mimeType: 'image/png' } }] }),
        },
      })
      return { tasks, open, change, create, store, callFinished, start, poll, releaseConnection, resolveRoute, estimate, queryByToken, database: deps.database }
    }

    it.each(['route', 'approval', 'media'] as const)('requeues before dispatch during %s without logging a call', async stage => {
      const { tasks, open, change, create, store, callFinished, start, releaseConnection, resolveRoute, estimate } = await setup()
      const gate = Promise.withResolvers<undefined>()
      const openMedia = vi.spyOn(store, 'open')
      if (stage === 'route') {
        const resolve = resolveRoute.getMockImplementation()!
        resolveRoute.mockImplementationOnce(async (...args) => { await gate.promise; return resolve(...args) })
      }
      if (stage === 'media') {
        vi.stubEnv('HUA_MODEL_MODE', 'real')
        onTestFinished(() => { vi.unstubAllEnvs() })
        vi.spyOn(store, 'projectAccess').mockReturnValue(true)
        openMedia.mockImplementationOnce(async () => { await gate.promise; throw new Error('aborted') })
      }
      const { id } = create(stage === 'media')
      if (stage === 'approval') {
        estimate.mockImplementationOnce(() => {
          change(false)
          return { currency: 'USD', amount: 1, metrics: {} }
        })
      }
      await vi.advanceTimersByTimeAsync(0)
      if (stage === 'media') expect(openMedia).toHaveBeenCalledOnce()
      if (stage !== 'approval') change(false)
      gate.resolve(undefined)
      await vi.advanceTimersByTimeAsync(0)
      expect(tasks.get(id)?.status).toBe('queued')
      expect(releaseConnection).toHaveBeenCalledOnce()
      expect(start).not.toHaveBeenCalled()
      expect(callFinished).not.toHaveBeenCalled()
      if (stage === 'media') {
        await tasks.cancel(id)
        change(true)
        expect(tasks.get(id)?.status).toBe('cancelled')
        expect(start).not.toHaveBeenCalled()
        return
      }
      tasks.dispose()
      const restarted = open()
      await vi.advanceTimersByTimeAsync(0)
      change(true, restarted)
      change(true, restarted)
      await vi.advanceTimersByTimeAsync(0)
      expect(restarted.get(id)).toMatchObject({ status: 'running', providerTaskId: 'accepted' })
      expect(start).toHaveBeenCalledOnce()
      expect(callFinished).toHaveBeenCalledOnce()
    })

    it('only pauses the bound channel and resumes polling the accepted id after a restart', async () => {
      let enabled = true
      const { tasks, open, create, start, poll } = await setup(() => enabled)
      const { id } = create()
      await vi.advanceTimersByTimeAsync(0)
      tasks.vendorChanged({ keys: [key], channel: 'other', available: false })
      expect(tasks.get(id)?.modelDisplay?.unavailable).toBeFalsy()
      enabled = false
      tasks.vendorChanged({ keys: [key], channel: 'river', available: false })
      expect(tasks.get(id)?.modelDisplay?.unavailable).toBe(true)
      tasks.dispose()
      const restarted = open()
      await vi.advanceTimersByTimeAsync(0)
      restarted.vendorChanged({ keys: [key], available: true })
      await vi.advanceTimersByTimeAsync(10)
      expect(restarted.get(id)?.modelDisplay?.unavailable).toBe(true)
      expect(poll).not.toHaveBeenCalled()
      enabled = true
      restarted.vendorChanged({ keys: [key], channel: 'river', available: true })
      await vi.advanceTimersByTimeAsync(10)
      expect(poll.mock.calls[0]?.[1].providerTaskId).toBe('accepted')
      expect(start).toHaveBeenCalledOnce()
    })

    it('reports a pause and its end to subscribers in order without changing the saved status', async () => {
      const { tasks, create, change } = await setup()
      const { id } = create()
      await vi.advanceTimersByTimeAsync(0)
      const seen: GenTask[] = []
      tasks.subscribe(id, task => { seen.push(task) })
      change(false)
      change(true)
      expect(seen.map(task => [task.status, task.modelDisplay?.unavailable])).toEqual([['running', true], ['running', false]])
      expect(new Set(seen.map(task => task.statusVersion)).size).toBe(1)
      expect(seen[1]!.modelDisplay!.revision).toBeGreaterThan(seen[0]!.modelDisplay!.revision)
    })

    it.each(['expire', 'restart', 'price change'] as const)('keeps an unsent request safe through %s', async action => {
      const { tasks, open, create, change, resolveRoute, estimate, callFinished, start } = await setup()
      const route = Promise.withResolvers<ConnectionRoute>()
      resolveRoute.mockReturnValueOnce(route.promise)
      const { id } = create()
      await vi.advanceTimersByTimeAsync(0)
      if (action === 'restart') tasks.dispose()
      else change(false)
      route.reject(new Error('cancelled'))
      await vi.advanceTimersByTimeAsync(0)
      expect(tasks.get(id)?.status).toBe('queued')
      if (action === 'restart') {
        const restarted = open()
        await vi.advanceTimersByTimeAsync(0)
        expect(restarted.get(id)?.providerTaskId).toBe('accepted')
        expect(start).toHaveBeenCalledOnce()
        return
      }
      if (action === 'expire') await vi.advanceTimersByTimeAsync(100)
      else estimate.mockReturnValue({ currency: 'USD', amount: 2, metrics: {} })
      change(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(tasks.get(id)).toMatchObject({
        status: 'failed', errorCode: action === 'expire' ? 'HUA_TASK_DEADLINE_EXCEEDED' : 'HUA_TASK_APPROVAL_REQUIRED',
      })
      expect(start).not.toHaveBeenCalled()
      expect(callFinished).not.toHaveBeenCalled()
    })

    it.each(['missing', 'accepted'] as const)('checks the original submission token after restarting with a disabled vendor and a %s receipt', async receipt => {
      const { tasks, open, create, change, database, start, poll, queryByToken } = await setup()
      const { id } = create()
      await vi.advanceTimersByTimeAsync(0)
      const token = start.mock.calls[0]![1].submissionToken
      tasks.dispose()
      // 模拟发出请求后、写入厂商回执前进程退出。
      database.transaction(db => {
        db.run("UPDATE gen_tasks SET status='submitting',provider_task_id=NULL,next_poll_at=NULL WHERE id=?", [id])
        db.run("UPDATE gen_task_attempts SET state='submitting' WHERE task_id=?", [id])
      })
      change(false)
      const restarted = open()
      await vi.advanceTimersByTimeAsync(0)
      expect(restarted.get(id)).toMatchObject({ status: 'submitting', modelDisplay: { unavailable: true } })
      await expect(restarted.cancel(id)).rejects.toMatchObject({ code: 'HUA_TASK_STATE_CONFLICT' })
      expect(queryByToken).not.toHaveBeenCalled()
      if (receipt === 'accepted') queryByToken.mockResolvedValue({ status: 'running', providerTaskId: 'original' })
      change(true, restarted)
      change(true, restarted)
      await vi.advanceTimersByTimeAsync(10)
      expect(queryByToken).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({ submissionToken: token }))
      expect(start).toHaveBeenCalledOnce()
      if (receipt === 'accepted') {
        expect(poll).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({ providerTaskId: 'original' }))
      } else {
        expect(restarted.get(id)).toMatchObject({ status: 'unknown', errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN' })
        expect(poll).not.toHaveBeenCalled()
      }
    })

    it.each(['lost', 'accepted'] as const)('does not resubmit after a pending response is %s', async receipt => {
      const { tasks, create, change, start, poll } = await setup()
      const pending = Promise.withResolvers<ProviderStart>()
      start.mockReturnValueOnce(pending.promise)
      const { id } = create()
      await vi.advanceTimersByTimeAsync(0)
      change(false)
      if (receipt === 'lost') pending.reject(new Error('lost'))
      else pending.resolve({ status: 'running', providerTaskId: 'accepted' })
      await vi.advanceTimersByTimeAsync(20)
      expect(poll).not.toHaveBeenCalled()
      change(true)
      change(true)
      await vi.advanceTimersByTimeAsync(1)
      expect(start).toHaveBeenCalledOnce()
      if (receipt === 'lost') {
        expect(tasks.get(id)).toMatchObject({ status: 'unknown', errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN' })
        expect(poll).not.toHaveBeenCalled()
      } else {
        expect(poll).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({ providerTaskId: 'accepted' }))
      }
    })

    it.each(['resume', 'cancel', 'expire', 'restart'] as const)('suspends an active poll until %s', async action => {
      const { tasks, open, create, change, start, poll } = await setup()
      const pending = Promise.withResolvers<ProviderPoll>()
      poll.mockReturnValueOnce(pending.promise)
      const { id, deadlineAt } = create()
      await vi.advanceTimersByTimeAsync(10)
      expect(poll).toHaveBeenCalledOnce()
      change(false)
      expect(poll.mock.calls[0]?.[1].signal?.aborted).toBe(true)
      pending.resolve({ status: 'running', providerTaskId: 'accepted' })
      if (action === 'restart') tasks.dispose()
      const current = action === 'restart' ? open() : tasks
      await vi.advanceTimersByTimeAsync(20)
      expect(current.get(id)).toMatchObject({
        status: 'running', providerTaskId: 'accepted', deadlineAt, modelDisplay: { unavailable: true },
      })
      if (action === 'cancel') await current.cancel(id)
      if (action === 'resume') change(true)
      await vi.advanceTimersByTimeAsync(action === 'resume' ? 1 : 70)
      change(true, current)
      expect(current.get(id)?.modelDisplay?.unavailable).toBe(action === 'resume' ? false : undefined)
      if (action === 'cancel') {
        expect(current.get(id)?.status).toBe('cancelled')
        expect(current.get(id)?.errorDetail).toContain('计费')
      } else if (action === 'resume') expect(poll.mock.calls[1]?.[1].providerTaskId).toBe('accepted')
      else expect(current.get(id)).toMatchObject({ status: 'failed', errorCode: 'HUA_TASK_DEADLINE_EXCEEDED', providerTaskId: 'accepted' })
      expect(start).toHaveBeenCalledOnce()
      expect(poll).toHaveBeenCalledTimes(action === 'resume' ? 2 : 1)
    })
  })

  it.each([openAIImageSpec.key, volcengineSeedreamProSpec.key, volcengineSeedance20Spec.key])(
    'leaves all four pending phases of %s untouched when startup recovery is disabled', async key => {
      const { env, deps, service } = await fixture()
      const phases = ['queued', 'submitting', 'running', 'downloading']
      for (const status of phases) {
        const task = service.create({ draft: { model: key }, origin, source: 'byok', idempotencyKey: status })
        env.database.transaction(db => db.run(
          'UPDATE gen_tasks SET status=?,attempt=?,submission_token=?,connection_id=?,provider_task_id=?,provider_result_json=? WHERE id=?',
          [status, status === 'queued' ? 0 : 1, status === 'queued' ? null : status, connectionId,
            ['running', 'downloading'].includes(status) ? 'paid' : null, status === 'downloading' ? '{"outputs":[]}' : null, task.id],
        ))
      }
      service.dispose()
      const snapshot = () => env.database.read(db => db.all('SELECT * FROM gen_tasks ORDER BY id'))
      const before = snapshot()
      const recovered = vi.fn()
      const resolveRoute = vi.fn<GenTaskDependencies['resolveRoute']>(async () => {
        throw new GenerationError('No desktop credentials', 'HUA_GEN_CONNECTION_MISSING')
      })
      const cli = new GenTasksService({ ...deps, config: { recoverOnStartup: false }, recovered, resolveRoute })
      const fresh = cli.create({ draft: { model: key }, origin, source: 'byok', idempotencyKey: 'fresh' })
      await vi.waitFor(() => { expect(cli.get(fresh.id)?.errorCode).toBe('HUA_GEN_CONNECTION_MISSING') })
      cli.dispose()
      expect(recovered).not.toHaveBeenCalled()
      expect(resolveRoute).toHaveBeenCalledTimes(1)
      expect(snapshot().filter(row => row.id !== fresh.id)).toEqual(before)
    },
  )

  it('按发起会话恢复提交中的任务，重复查看不重复对账，也不替其他会话提交', async () => {
    const submit = vi.fn<GenTaskDependencies['submit']>()
    const { env, deps, service } = await fixture(submit)
    const input = agentInput('owner')
    const { id } = service.create(input)
    const other = service.create({ ...agentInput('other'), idempotencyKey: 'other' })
    service.dispose()
    env.database.transaction(db => db.run(
      "UPDATE gen_tasks SET status='submitting',attempt=1,submission_token='paid',connection_id=? WHERE id=?", [connectionId, id],
    ))
    const recovered = vi.fn()
    const cli = new GenTasksService({ ...deps, config: { recoverOnStartup: false }, recovered })
    const sessions = [input.origin.initiator.sessionId]
    expect(cli.resumeSessions([], 'recover')).toEqual([])
    expect(cli.resumeSessions(sessions, 'observe')).toMatchObject([{ id, status: 'submitting' }])
    await Promise.resolve()
    expect(recovered).not.toHaveBeenCalled()
    expect(cli.resumeSessions(sessions, 'recover')).toMatchObject([{ id, status: 'submitting' }])
    cli.resumeSessions(sessions, 'recover')
    await vi.waitFor(() => { expect(cli.get(id)?.status).toBe('unknown') })
    expect(cli.resumeSessions(sessions, 'recover')).toMatchObject([{ id, status: 'unknown', attempt: 1 }])
    expect(cli.get(other.id)?.status).toBe('queued')
    expect(recovered).toHaveBeenCalledExactlyOnceWith(id, 'submitting')
    expect(submit).not.toHaveBeenCalled()
    cli.dispose()
  })

  it('commits the restore marker, task attempts and Agent deliveries together before any submission', async () => {
    const sent = Promise.withResolvers<ProviderStart>()
    const before = vi.fn<GenTaskDependencies['submit']>().mockReturnValue(sent.promise)
    const { env, service, deps } = await fixture(before)
    const input = agentInput('owner')
    const cancelled = service.create({ ...input, origin, idempotencyKey: 'cancelled' })
    await service.cancel(cancelled.id)
    const submitting = service.create(input)
    await vi.waitFor(() => { expect(before).toHaveBeenCalledOnce() })
    const queued = service.create({ ...input, idempotencyKey: 'queued' })
    const backup = env.database.backup()
    service.dispose()
    sent.resolve({ status: 'cancelled' })
    await new Promise(resolve => setImmediate(resolve))
    env.database.close()

    const config = resolveConfig(DbConfig({ path: env.databasePath, backupDirectory: dirname(backup) }))
    restoreDatabase(config, backup)
    const database = HuaDatabase.open(config)
    const mediaStore = new Store(database, env.home, MediaConfig({}))
    mediaStore.registerOwnerKind('task', 'local')
    const submit = vi.fn<GenTaskDependencies['submit']>().mockResolvedValue({ status: 'cancelled' })
    const recovered = vi.fn()
    const emit = vi.fn()
    const restored = { ...deps, database, mediaStore, submit, recovered, emit, createToken: () => 'new-token' }
    let current: GenTasksService | undefined
    try {
      database.transaction(db => { db.exec(`CREATE TRIGGER block_delivery BEFORE INSERT ON gen_task_deliveries
        BEGIN SELECT RAISE(ABORT, 'delivery failed'); END`) })
      expect(() => new GenTasksService(restored)).toThrow('delivery failed')
      expect(database.read(db => db.get("SELECT count(*) AS n FROM gen_tasks WHERE status='unknown'")?.n)).toBe(0)
      database.transaction(db => { db.exec('DROP TRIGGER block_delivery') })
      current = new GenTasksService(restored)
      await new Promise(resolve => setImmediate(resolve))
      expect(current.get(cancelled.id)?.status).toBe('cancelled')
      expect(current.get(queued.id)).toMatchObject({ status: 'unknown', statusVersion: 2, attempt: 0 })
      expect(current.get(submitting.id)).toMatchObject({
        status: 'unknown', statusVersion: 3, attempt: 1, connectionId, errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN',
      })
      expect(database.read(db => db.all('SELECT state, submission_token FROM gen_task_attempts'))).toEqual([
        { state: 'unknown', submission_token: 'submission-token' },
      ])
      expect(database.read(db => db.all('SELECT task_id, status_version, state FROM gen_task_deliveries ORDER BY status_version'))).toEqual([
        { task_id: queued.id, status_version: 2, state: 'pending' },
        { task_id: submitting.id, status_version: 3, state: 'pending' },
      ])
      expect(emit).toHaveBeenCalledWith('hua/task/settled', expect.objectContaining({ id: queued.id }), 'queued')
      expect(emit).toHaveBeenCalledWith('hua/task/settled', expect.objectContaining({ id: submitting.id }), 'submitting')
      current.dispose()
      current = new GenTasksService(restored)
      await new Promise(resolve => setImmediate(resolve))
      expect(current.create(input).status).toBe('unknown')
      expect(() => current!.retry(queued.id)).toThrow()
      expect(submit).not.toHaveBeenCalled()
      expect(recovered).not.toHaveBeenCalled()
      current.retry(queued.id, { confirmUnknown: true })
      await vi.waitFor(() => { expect(submit).toHaveBeenCalledOnce() })
    } finally {
      current?.dispose()
      database.close()
    }
  })

  it.each(['unchanged', 'default quality', 'price', 'source', 'missing digest'])(
    'checks queued Agent approval after restart with %s', async change => {
      const { deps, service: base } = await fixture()
      base.dispose()
      const generation = new HuaGenerationService()
      const unregister = generation.models.register(openAIImageSpec)
      const draft = { model: openAIImageSpec.key, params: { prompt: 'sky' } }
      const validated = generation.validate(draft)
      const estimate = generation.estimate(validated)
      expect(validated.parsedConfig.quality).toBe('medium')
      expect(estimate).toMatchObject({ amount: 0.042, currency: 'USD' })
      const approvalDigest = genTasksPlugin.taskApprovalDigest(draft, validated, estimate, 'byok')
      const submit = vi.fn<GenTaskDependencies['submit']>().mockResolvedValue({ status: 'running', providerTaskId: 'accepted' })
      const dependencies: GenTaskDependencies = {
        ...deps, submit,
        validate: input => generation.validate(input),
        estimate: task => generation.estimate(task),
        selectConnection: ({ source }) => ({ ...binding, source }),
      }
      const before = new GenTasksService(dependencies)
      const { id } = before.create({ ...agentInput('owner'), draft, approvalDigest })
      before.dispose()
      expect(submit).not.toHaveBeenCalled()
      expect(before.get(id)).toMatchObject({ status: 'queued', estimate })
      unregister()
      generation.models.register({
        ...openAIImageSpec,
        ...(change === 'default quality' && {
          paramsSchema: openAIImageSpec.paramsSchema.transform(params => ({ ...params, quality: 'high' })),
        }),
        ...(change === 'price' && {
          pricingProfile: { currency: 'USD', estimate: () => ({ ...estimate, amount: 0.2 }) },
        }),
      })
      if (change === 'default quality') expect(generation.estimate(generation.validate(draft)).amount).toBe(0.167)
      if (change === 'source') deps.database.transaction(db => {
        db.run("UPDATE gen_tasks SET connection_source='cloud' WHERE id=?", [id])
      })
      if (change === 'missing digest') deps.database.transaction(db => {
        db.run('UPDATE gen_tasks SET approval_digest=NULL WHERE id=?', [id])
      })
      const recovered = new GenTasksService(dependencies)
      try {
        if (change === 'unchanged') {
          await vi.waitFor(() => { expect(recovered.get(id)?.status).toBe('running') })
          expect(submit).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ parsedConfig: validated.parsedConfig }), expect.objectContaining({ source: 'byok' }),
          )
        } else {
          await vi.waitFor(() => {
            expect(recovered.get(id)).toMatchObject({ status: 'failed', errorCode: 'HUA_TASK_APPROVAL_REQUIRED' })
          })
          expect(() => recovered.retry(id)).toThrow('HUA_TASK_APPROVAL_REQUIRED')
          expect(submit).not.toHaveBeenCalled()
        }
      } finally { recovered.dispose() }
    },
  )

  it.each(['permanent error', 'failure with output'])('blocks approved retry without a task ID after a %s', async reason => {
    const submit = vi.fn<GenTaskDependencies['submit']>()
    if (reason === 'permanent error') submit.mockRejectedValue(new GenerationError('Invalid response', 'HUA_GEN_PROVIDER_FAILED'))
    else submit.mockResolvedValue({ status: 'failed', outputs: [{ url: 'https://media.example.test/video.mp4' }] })
    const { service } = await fixture(submit)
    const { draft, origin: { initiator } } = agentInput('retry-session')
    const { id } = service.create({ draft, origin, source: 'byok', idempotencyKey: 'manual' })
    await vi.waitFor(() => { expect(service.get(id)).toMatchObject({ status: 'unknown', attempt: 1 }) })
    expect(service.get(id)?.providerFailureConfirmed).toBeUndefined()
    expect(() => service.retry(id)).toThrow('HUA_TASK_STATE_CONFLICT')
    const estimate = { amount: 2, currency: 'USD', metrics: {} }
    const digest = genTasksPlugin.taskApprovalDigest(draft, validate(draft), estimate, 'byok')
    expect(() => service.retry(id, { approval: { initiator, estimate, digest } })).toThrow('HUA_TASK_STATE_CONFLICT')
    expect(submit).toHaveBeenCalledOnce()
    service.dispose()
  })

  it('restores the retry quote and rechecks its price before resubmitting a manual task', async () => {
    const submit = vi.fn<GenTaskDependencies['submit']>().mockRejectedValueOnce(
      new GenerationError('rejected', 'HUA_GEN_PROVIDER_FAILED', { submissionRejected: true }),
    )
    const { service, deps, env } = await fixture(submit)
    const { draft, origin: { initiator } } = agentInput('retry-session')
    const { id } = service.create({ draft, origin, source: 'byok', idempotencyKey: 'manual' })
    await vi.waitFor(() => { expect(service.get(id)?.status).toBe('failed') })
    expect(service.get(id)?.providerFailureConfirmed).toBe(true)
    const estimate = { amount: 2, currency: 'USD', metrics: {} }
    const digest = genTasksPlugin.taskApprovalDigest(draft, validate(draft), estimate, 'byok')
    expect(service.retry(id, { approval: { initiator, estimate, digest } }).providerFailureConfirmed).toBeUndefined()
    service.dispose()
    expect(env.database.read(db => genTasksPlugin.readTaskReservations(db, initiator.sessionId))).toEqual([
      { callId: initiator.callId, amount: 2, currency: 'USD', chargeRef: `generation:${id}:2:charge` },
    ])
    const recovered = new GenTasksService({ ...deps, createToken: () => 'retry-token', estimate: () => ({ ...estimate, amount: 3 }) })
    try {
      expect(recovered.get(id)).toMatchObject({ origin, retryInitiator: initiator, estimate })
      await vi.waitFor(() => { expect(recovered.get(id)?.errorCode).toBe('HUA_TASK_APPROVAL_REQUIRED') })
      expect(submit).toHaveBeenCalledOnce()
    } finally { recovered.dispose() }
  })

  it('rejects a different approval at creation and stops a price change during route resolution', async () => {
    const { deps, service: base } = await fixture()
    base.dispose()
    const submit = vi.fn(deps.submit)
    const estimate = vi.fn(deps.estimate)
    const service = new GenTasksService({
      ...deps, submit, estimate,
      resolveRoute: (...args) => {
        estimate.mockReturnValue({ amount: 2, currency: 'USD', metrics: {} })
        return deps.resolveRoute(...args)
      },
    })
    try {
      const input = agentInput('owner')
      const task = deps.validate(input.draft)
      const wrongSource = genTasksPlugin.taskApprovalDigest(input.draft, task, estimate(task), 'cloud')
      expect(() => service.create({ ...input, approvalDigest: wrongSource })).toThrow('HUA_TASK_APPROVAL_REQUIRED')
      expect(service.list()).toHaveLength(0)
      const { id } = service.create(input)
      await vi.waitFor(() => { expect(service.get(id)?.errorCode).toBe('HUA_TASK_APPROVAL_REQUIRED') })
      expect(submit).not.toHaveBeenCalled()
    } finally { service.dispose() }
  })

  describe('cloud media gateway', () => {
    async function gatewayFixture(afterUpload?: () => void) {
      const { deps, service, env, store, media } = await fixture()
      service.dispose()
      const { account, connections, caller, gateway, routeResolver } = createFakeCloudMediaSetup()
      if (afterUpload) {
        const upload = gateway.uploadTransport.request.bind(gateway.uploadTransport)
        vi.spyOn(gateway.uploadTransport, 'request').mockImplementation(async (...args) => {
          const response = await upload(...args)
          if (response.ok) afterUpload()
          return response
        })
      }
      const binding = account.bind({ userId: 'user', accountId: 'original', environment: 'https://api.example.test' })
      const generation = new HuaGenerationService()
      generation.models.register(openAIImageSpec)
      generation.registerCaller(caller.format, caller.key, caller)
      const projectId = newProjectId()
      const canvas = {
        get: () => ({ id: origin.canvasId, title: 'c', projectId, createdAt: 1, updatedAt: 1 }),
        read: (): never => { throw new Error('unexpected standalone canvas') },
      }
      store.registerOwnerScope('task', taskProjectScope(env.database, canvas))
      store.registerOwnerKind('canvas_node', 'backup')
      store.registerOwnerScope('canvas_node', () => projectId)
      store.ref(media.id, { kind: 'canvas_node', id: origin.nodeId, role: 'source' })
      const request = vi.spyOn(account, 'request')
      const submit = vi.spyOn(generation, 'submit')
      const instances: GenTasksService[] = []
      cleanup = async () => {
        for (const tasks of instances) tasks.dispose()
        await env.cleanup()
      }
      const open = (overrides: Partial<GenTaskDependencies> = {}) => {
        const tasks = new GenTasksService({
          ...deps, canvas: () => canvas, createToken: () => uuidv7(),
          validate: input => generation.validate(input), submit: (task, route) => generation.submit(task, route),
          resolveCaller: (format, model) => generation.callers.resolve(format, model),
          currentCloudBinding: () => binding, selectConnection: choice => connections.select(choice),
          listConnections: kind => connections.list(kind), resolveRoute: (...args) => routeResolver.resolve(...args), ...overrides,
        })
        instances.push(tasks)
        return tasks
      }
      const input = { origin, source: 'cloud' as const, idempotencyKey: 'create',
        draft: { model: openAIImageSpec.key, params: { prompt: 'sky' } } }
      const stored = () => env.database.read(db => db.get('SELECT * FROM gen_tasks'))
      return { open, input, stored, media, store, gateway, request, submit, routeResolver, generation, database: env.database }
    }

    it('streams each approved original and commits only ordered gateway IDs before a single paid POST', async () => {
      const { open, input, stored, media, gateway, request } = await gatewayFixture()
      const upload = vi.spyOn(gateway.uploadTransport, 'request')
      const respond = gateway.respond.bind(gateway)
      let beforeSubmit: ReturnType<typeof stored>
      vi.spyOn(gateway, 'respond').mockImplementation((binding, operation, signal) => {
        if (operation.name === 'submitMediaTask') beforeSubmit = stored()
        return respond(binding, operation, signal)
      })
      const tasks = open()
      const item = { mediaObjectId: media.id, kind: 'image' as const, role: 'reference' as const }
      const { id } = tasks.create({ ...input, draft: { ...input.draft, media: [item, item] } })
      await vi.waitFor(() => { expect(tasks.get(id)?.status).toBe('running') })
      const token = String(stored()?.submission_token)
      const ids = JSON.parse(String(stored()?.cloud_inputs_json)) as string[]
      expect(new Set(ids).size).toBe(2)
      expect(ids.every(isUuidV7)).toBe(true)
      expect(beforeSubmit).toMatchObject({ status: 'submitting', submission_token: token, cloud_inputs_json: JSON.stringify(ids) })
      expect(upload).toHaveBeenCalledTimes(2)
      expect(request.mock.calls.map(([, operation]) => operation)).toEqual([
        ...['0', '1'].map(slot => ({ name: 'prepareMediaInput', body: {
          slot, kind: 'image', model: input.draft.model, client_task_id: token,
          bytes: String(media.bytes), sha256: media.sha256, mime: media.mime,
        } })),
        { name: 'submitMediaTask', idempotencyKey: token, body: {
          client_task_id: token, kind: 'image', model: input.draft.model, inputs: ids,
          params: { prompt: 'sky', size: '1024x1024', quality: 'medium' },
        } },
      ])
      expect(JSON.stringify(stored())).not.toContain(gateway.uploadOrigin)
      expect(gateway.freezes).toEqual([{ accountId: 'original', clientTaskId: token, taskId: stored()?.provider_task_id }])
    })

    it('cancels an unsent task blocked while uploading its original', async () => {
      const { open, input, media, request, gateway, database } = await gatewayFixture(() => {
        database.transaction(db => { tasks.blockSubmission(db, input.idempotencyKey) })
      })
      const tasks = open()
      const draft = { ...input.draft, media: [{ mediaObjectId: media.id, kind: 'image' as const }] }
      const { id } = tasks.create({ ...input, draft })
      await vi.waitFor(() => { expect(tasks.get(id)?.status).toBe('cancelled') })
      expect(request.mock.calls.map(([, operation]) => operation.name)).toEqual(['prepareMediaInput'])
      expect(gateway.freezes).toHaveLength(0)
    })

    it.each([
      ['higher price and new version', 70_000, 35, '4', 2, 'failed'],
      ['higher price', 70_000, 35, '3', 2, 'failed'],
      ['new version', 70_000, 25, '4', 2, 'failed'],
      ['quote unavailable', 70_000, 25, '3', 2, 'failed'],
      ['blocked during renewal', 70_000, 25, '3', 2, 'cancelled'],
      ['unchanged terms', 61_000, 25, '3', 2, 'running'],
      ['still valid refreshed quote', 60_000, 25, '3', 1, 'running'],
      ['direct generation', 70_000, 25, '3', 0, 'running'],
    ] as const)('checks Agent approval after upload with %s', async (scenario, finishedAt, amount, priceVersion, quotes, status) => {
      let now = 1_000
      const { open, input, media, request, gateway, database } = await gatewayFixture(() => { now = finishedAt })
      const cloud = { accountId: 'original', environment: 'https://api.example.test', priceVersion: '3', expiresAt: 60_000 }
      const quote: CostEstimate = {
        currency: 'HUA_CREDIT', amount: 25, metrics: { images: 1 }, cloud,
        ...(scenario === 'direct generation' && { direct: true }),
      }
      const quoteCloud = vi.fn<GenTaskDependencies['quoteCloud']>(async () => {
        if (scenario === 'quote unavailable') throw new Error('offline')
        if (scenario === 'blocked during renewal') {
          database.transaction(db => { tasks.blockSubmission(db, input.idempotencyKey) })
        }
        return { ...quote, amount, cloud: { ...cloud, priceVersion, expiresAt: now + 60_000 } }
      }).mockResolvedValueOnce({ ...quote, cloud: { ...cloud, expiresAt: 61_000 } })
      const callFinished = vi.fn<NonNullable<GenTaskDependencies['callFinished']>>()
      const tasks = open({ now: () => now, quoteCloud, callFinished })
      const draft = { ...input.draft, media: [{ mediaObjectId: media.id, kind: 'image' as const }] }
      const { id } = tasks.create({ ...input, draft, origin: agentInput('owner').origin, quote })
      await vi.waitFor(() => { expect(tasks.get(id)?.status).toBe(status) })
      if (status === 'failed') expect(tasks.get(id)?.errorCode).toBe('HUA_TASK_APPROVAL_REQUIRED')
      expect(quoteCloud).toHaveBeenCalledTimes(quotes)
      const submissions = status === 'running' ? 1 : 0
      expect(request.mock.calls.filter(([, operation]) => operation.name === 'submitMediaTask')).toHaveLength(submissions)
      expect(gateway.freezes).toHaveLength(submissions)
      if (!submissions) expect(callFinished).not.toHaveBeenCalled()
    })

    it('云端输入落库后停止，付费请求不发出且不冻结额度', async () => {
      const { open, input, media, request, gateway, database, generation } = await gatewayFixture()
      const callFinished = vi.fn<NonNullable<GenTaskDependencies['callFinished']>>()
      const tasks = open({
        callFinished,
        submit(task, route) {
          const inputs = route.cloudInputs
          if (!inputs || !('onInputsPrepared' in inputs)) throw new Error('Expected pending inputs')
          return generation.submit(task, { ...route, cloudInputs: {
            ...inputs,
            async onInputsPrepared(token, ids) {
              await inputs.onInputsPrepared(token, ids)
              database.transaction(db => { tasks.blockSubmission(db, input.idempotencyKey) })
            },
          } })
        },
      })
      const draft = { ...input.draft, media: [{ mediaObjectId: media.id, kind: 'image' as const }] }
      const { id } = tasks.create({ ...input, draft })
      await vi.waitFor(() => { expect(tasks.get(id)?.status).toBe('cancelled') })
      expect(request.mock.calls.map(([, operation]) => operation.name)).toEqual(['prepareMediaInput'])
      expect(gateway.freezes).toHaveLength(0)
      expect(callFinished).not.toHaveBeenCalled()
    })

    it('stops before the paid POST if the uploaded input IDs cannot be saved', async () => {
      const { open, input, media, request, gateway, database, stored } = await gatewayFixture()
      database.transaction(db => {
        db.run(`CREATE TEMP TRIGGER fail_inputs BEFORE UPDATE OF cloud_inputs_json ON gen_tasks
          WHEN NEW.cloud_inputs_json IS NOT NULL BEGIN SELECT RAISE(ABORT, 'write failed'); END`)
      })
      const tasks = open()
      const draft = { ...input.draft, media: [{ mediaObjectId: media.id, kind: 'image' as const }] }
      const { id } = tasks.create({ ...input, draft })
      await vi.waitFor(() => { expect(tasks.get(id)).toMatchObject({ status: 'failed', errorCode: 'HUA_TASK_PERSISTENCE_FAILED' }) })
      expect(stored()?.cloud_inputs_json).toBeNull()
      expect(request.mock.calls.map(([, operation]) => operation.name)).toEqual(['prepareMediaInput'])
      expect(gateway.freezes).toHaveLength(0)
    })

    it('rejects inaccessible media before requesting a ticket or freezing credit', async () => {
      const { open, input, media, request, gateway } = await gatewayFixture()
      const tasks = open({ canvas: () => undefined })
      const draft = { ...input.draft, media: [{ mediaObjectId: media.id, kind: 'image' as const }] }
      const { id } = tasks.create({ ...input, draft })
      await vi.waitFor(() => { expect(tasks.get(id)).toMatchObject({ status: 'failed', errorCode: 'HUA_GEN_INVALID_CONFIG' }) })
      expect(request).not.toHaveBeenCalled()
      expect(gateway.freezes).toHaveLength(0)
    })

    it.each(['poll', 'cancel', 'already delivered'] as const)('recovers a lost 202 after quote expiry by the original key, then %s', async action => {
      const { open, input, stored, gateway, request, submit, media, store } = await gatewayFixture()
      let now = 1_000
      const quote: CostEstimate = {
        currency: 'HUA_CREDIT', amount: 100, metrics: { images: 1 },
        cloud: { accountId: 'original', environment: 'https://api.example.test', priceVersion: '1', expiresAt: 60_000 },
      }
      const quoteCloud = vi.fn<GenTaskDependencies['quoteCloud']>(async () => quote)
      const options = { now: () => now, quoteCloud, config: { pollBackoffMs: [5] } }
      const first = open(options)
      const respond = gateway.respond.bind(gateway)
      const accepted = Promise.withResolvers<undefined>()
      const release = Promise.withResolvers<undefined>()
      vi.spyOn(gateway, 'respond').mockImplementation(async (...args) => {
        const response = await respond(...args)
        if (args[1].name === 'submitMediaTask') {
          accepted.resolve(undefined)
          await release.promise
        }
        return response
      })
      const { id } = first.create({ ...input, origin: agentInput('owner').origin, quote })
      await accepted.promise
      const token = String(stored()?.submission_token)
      const gatewayId = gateway.freezes[0]!.taskId
      try {
        if (action !== 'poll') {
          await expect(first.cancel(id)).rejects.toMatchObject({ code: 'HUA_TASK_CANCEL_UNCONFIRMED' })
          expect(stored()?.cloud_cancel_requested_at).toBe(now)
        }
        first.dispose()
      } finally {
        release.resolve(undefined)
      }
      expect(stored()).toMatchObject({ status: 'submitting', provider_task_id: null })
      now = 70_000
      gateway.autoConfirmCancel = true
      vi.spyOn(store, 'importUrl').mockResolvedValue(media)
      if (action === 'already delivered') {
        gateway.settleSucceeded(gatewayId, { bytes: media.bytes, sha256: media.sha256 })
      } else {
        gateway.setInFlightStatus(gatewayId, 'reconciling')
      }
      const restarted = open(options)
      if (action === 'poll') {
        await vi.waitFor(() => {
          expect(restarted.get(id)).toMatchObject({ status: 'running', providerTaskId: gatewayId, reconciling: true })
          expect(request.mock.calls.some(([, op]) => op.name === 'getMediaTask' && op.taskId === gatewayId)).toBe(true)
        })
        gateway.settleCancelled(gatewayId)
      }
      await vi.waitFor(() => { expect(restarted.get(id)).toMatchObject({
        providerTaskId: gatewayId, attempt: 1, status: action === 'already delivered' ? 'succeeded' : 'cancelled',
      }) })
      expect(request.mock.calls[1]?.[1]).toEqual({ name: 'getMediaTaskByKey', clientTaskId: token })
      expect(request.mock.calls.filter(([, op]) => op.name === 'cancelMediaTask').map(([, op]) => op))
        .toEqual(action === 'cancel' ? [{ name: 'cancelMediaTask', taskId: gatewayId }] : [])
      expect(stored()?.submission_token).toBe(token)
      expect(quoteCloud).toHaveBeenCalledOnce()
      expect(submit).toHaveBeenCalledOnce()
      expect(request.mock.calls.filter(([, op]) => op.name === 'submitMediaTask')).toHaveLength(1)
      expect(gateway.freezes).toEqual([{ accountId: 'original', clientTaskId: token, taskId: gatewayId }])
      expect(gateway.providerSubmissions).toEqual([gatewayId])
    })

    it.each(['direct', 'known ID', 'lost 202'] as const)('retries %s cancellation after a 503 and Retry-After', async path => {
      const { open, input, stored, gateway, request, database } = await gatewayFixture()
      vi.useFakeTimers({ now: 1_000, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      const options = { now: () => Date.now(), config: { pollBackoffMs: [100] } }
      let tasks = open(options)
      const { id } = tasks.create(input)
      await vi.advanceTimersByTimeAsync(0)
      expect(tasks.get(id)?.status).toBe('running')
      const taskId = String(stored()?.provider_task_id)
      const respond = gateway.respond.bind(gateway)
      const cancellations: number[] = []
      gateway.autoConfirmCancel = true
      vi.spyOn(gateway, 'respond').mockImplementation(async (...args) => {
        if (args[1].name === 'cancelMediaTask') {
          cancellations.push(Date.now())
          if (cancellations.length === 1) return new Response(null, { status: 503, headers: { 'Retry-After': '1' } })
        }
        return respond(...args)
      })
      if (path === 'direct') {
        await expect(tasks.cancel(id)).rejects.toMatchObject({ code: 'HUA_TASK_CANCEL_UNCONFIRMED' })
      } else {
        tasks.dispose()
        database.transaction(db => {
          db.run('UPDATE gen_tasks SET cloud_cancel_requested_at=? WHERE id=?', [Date.now(), id])
          if (path === 'lost 202') db.run("UPDATE gen_tasks SET status='submitting',provider_task_id=NULL,next_poll_at=NULL WHERE id=?", [id])
        })
        tasks = open(options)
        await vi.advanceTimersByTimeAsync(path === 'known ID' ? 100 : 0)
        expect(request.mock.calls[1]?.[1].name).toBe(path === 'known ID' ? 'getMediaTask' : 'getMediaTaskByKey')
      }
      const failedAt = Date.now()
      await vi.advanceTimersByTimeAsync(999)
      expect(cancellations).toEqual([failedAt])
      expect(gateway.isCancelRequested(taskId)).toBe(false)
      expect(tasks.get(id)).toMatchObject({ status: 'running', cancelRequestedAt: 1_000 })
      await vi.advanceTimersByTimeAsync(1)
      expect(cancellations).toEqual([failedAt, failedAt + 1_000])
      expect(gateway.isCancelRequested(taskId)).toBe(true)
      expect(tasks.get(id)).toMatchObject({ status: 'cancelled', providerTaskId: taskId })
      expect(gateway.freezes).toHaveLength(1)
      expect(gateway.providerSubmissions).toEqual([taskId])
    })

    it('keeps 202 pending, coalesces cancellation and imports a winning delivery with its actual charge', async () => {
      const { open, input, stored, gateway, request, media, store } = await gatewayFixture()
      const callFinished = vi.fn<NonNullable<GenTaskDependencies['callFinished']>>()
      const tasks = open({ config: { pollBackoffMs: [5] }, callFinished })
      const { id } = tasks.create(input)
      await vi.waitFor(() => { expect(tasks.get(id)?.status).toBe('running') })
      const gatewayId = String(stored()?.provider_task_id)
      const phases: string[] = []
      tasks.subscribe(id, task => { phases.push(genTasksPlugin.deriveCloudTaskDisplayPhase(task)) })
      gateway.setInFlightStatus(gatewayId, 'reconciling')
      await vi.waitFor(() => { expect(phases).toContain('reconciling') })
      expect(tasks.list()[0]?.reconciling).toBe(true)
      gateway.setInFlightStatus(gatewayId, 'transferring')
      await vi.waitFor(() => { expect(phases.at(-1)).toBe('running') })
      const cancellations = Promise.allSettled([tasks.cancel(id), tasks.cancel(id)])
      await vi.waitFor(() => { expect(gateway.isCancelRequested(gatewayId)).toBe(true) })
      expect(phases.at(-1)).toBe('cancel_pending')
      expect(tasks.get(id)).toMatchObject({ status: 'running', cancelRequestedAt: 1_000 })
      const download = Promise.withResolvers<typeof media>()
      const imported = vi.spyOn(store, 'importUrl').mockReturnValue(download.promise)
      gateway.settleSucceeded(gatewayId, { bytes: media.bytes, sha256: media.sha256 })
      try {
        await vi.waitFor(() => { expect(imported).toHaveBeenCalledOnce() })
        expect(stored()?.provider_result_json).not.toContain(gateway.downloadOrigin)
        await expect(tasks.cancel(id)).rejects.toMatchObject({ code: 'HUA_TASK_STATE_CONFLICT' })
      } finally {
        download.resolve(media)
      }
      await vi.waitFor(() => { expect(tasks.get(id)).toMatchObject({
        status: 'succeeded', actualAmount: 100, resources: [{ mediaId: media.id }],
      }) })
      expect((await cancellations).every(result => result.status === 'rejected')).toBe(true)
      expect(phases).not.toContain('cancelled')
      expect(request.mock.calls.filter(([, op]) => op.name === 'cancelMediaTask')).toHaveLength(1)
      expect(callFinished.mock.calls.filter(([event]) => event.costRef === 100)).toHaveLength(1)
    })

    it.each(['running', 'cancelled'] as const)('checks the known ID before resuming a pending cancellation when the gateway is %s', async status => {
      const { open, input, stored, gateway, request } = await gatewayFixture()
      const first = open({ config: { pollBackoffMs: [10] } })
      const { id } = first.create(input)
      await vi.waitFor(() => { expect(first.get(id)?.status).toBe('running') })
      const taskId = String(stored()?.provider_task_id)
      const cancelling = first.cancel(id)
      await vi.waitFor(() => { expect(gateway.isCancelRequested(taskId)).toBe(true) })
      first.dispose()
      await expect(cancelling).rejects.toMatchObject({ code: 'HUA_TASK_STATE_CONFLICT' })
      if (status === 'cancelled') gateway.settleCancelled(taskId)
      gateway.autoConfirmCancel = true
      request.mockClear()
      let active = false
      const restarted = open({ currentCloudBinding: () => ({
        accountId: active ? 'original' : 'other', environment: 'https://api.example.test',
      }) })
      await new Promise(resolve => setImmediate(resolve))
      expect(request).not.toHaveBeenCalled()
      active = true
      restarted.resumeCloudTasks()
      await vi.waitFor(() => { expect(restarted.get(id)).toMatchObject({
        status: 'cancelled', providerTaskId: taskId, errorCode: 'HUA_TASK_CANCELLED',
      }) })
      expect(request.mock.calls.map(([, op]) => op)).toEqual([
        { name: 'getMediaTask', taskId },
        ...(status === 'running' ? [{ name: 'cancelMediaTask', taskId }] : []),
      ])
      expect(gateway.providerSubmissions).toEqual([taskId])
    })

    it.each(['404', 'network failure'])('recovers a committed but unsent key by GET only after %s', async failure => {
      const { open, input, stored, gateway, request, submit, routeResolver } = await gatewayFixture()
      const first = open({
        async resolveRoute(...args) {
          const route = await routeResolver.resolve(...args)
          first.dispose()
          return route
        },
      })
      const { id } = first.create(input)
      await vi.waitFor(() => { expect(stored()?.status).toBe('submitting') })
      const token = String(stored()?.submission_token)
      expect(isUuidV7(token)).toBe(true)
      if (failure !== '404') request.mockRejectedValueOnce(new Error('offline'))
      const restarted = open()
      await vi.waitFor(() => { expect(restarted.get(id)).toMatchObject({
        status: 'unknown', errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN',
      }) })
      expect(request.mock.calls.map(([, operation]) => operation)).toEqual([{ name: 'getMediaTaskByKey', clientTaskId: token }])
      expect(stored()?.submission_token).toBe(token)
      expect(submit).not.toHaveBeenCalled()
      expect(gateway.freezes).toHaveLength(0)
    })

    it('keeps the key and never resends after timing out waiting for submission headers', async () => {
      const { open, input, stored, request, gateway } = await gatewayFixture()
      request.mockRejectedValueOnce(new AccountError('HUA_ACCOUNT_UNAVAILABLE', 'timeout', {
        cause: new DOMException('timeout', 'TimeoutError'),
      }))
      const tasks = open()
      const { id } = tasks.create(input)
      await vi.waitFor(() => { expect(tasks.get(id)).toMatchObject({
        status: 'unknown', errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN',
      }) })
      expect(request).toHaveBeenCalledOnce()
      expect(request.mock.calls[0]?.[1]).toMatchObject({ name: 'submitMediaTask', idempotencyKey: stored()?.submission_token })
      expect(gateway.freezes).toHaveLength(0)
    })
  })

  describe('cloud quotes', () => {
    const quote: CostEstimate = {
      currency: 'HUA_CREDIT', amount: 25, metrics: { images: 1 }, spec: { size: '2K' },
      cloud: { accountId: 'account-1', environment: 'https://api.example.test', priceVersion: '3', expiresAt: 60_000 },
    }
    async function cloudFixture() {
      const { deps, service: base } = await fixture()
      base.dispose()
      const submit = vi.fn<GenTaskDependencies['submit']>().mockResolvedValue({ status: 'running', providerTaskId: 'accepted' })
      const estimate = vi.fn(deps.estimate)
      const releaseConnection = vi.fn<GenTaskDependencies['releaseConnection']>()
      const route = { cloudAccountId: 'account-1', cloudEnvironment: 'https://api.example.test' }
      const clock = { now: 1_000 }
      const quoteCloud = vi.fn<GenTaskDependencies['quoteCloud']>(async () => ({
        ...quote, cloud: { ...quote.cloud!, expiresAt: clock.now + 60_000 },
      }))
      const cloud = { ...binding, source: 'cloud' as const, upstream: 'hua-cloud' }
      const identity = { accountId: route.cloudAccountId, environment: route.cloudEnvironment }
      const select = vi.fn(() => cloud)
      let routeGate: Promise<undefined> | undefined
      const dependencies: GenTaskDependencies = {
        ...deps, submit, estimate, quoteCloud, releaseConnection, now: () => clock.now,
        currentCloudBinding: () => identity, createToken: uuidv7,
        selectConnection: select, listConnections: () => [cloud],
        resolveRoute: async (...args) => {
          await routeGate
          return { ...await deps.resolveRoute(...args), ...route }
        },
      }
      const open = () => {
        const service = new GenTasksService(dependencies)
        const closeDatabase = cleanup
        cleanup = async () => { service.dispose(); await closeDatabase?.() }
        return service
      }
      const setRouteGate = (gate: Promise<undefined> | undefined) => { routeGate = gate }
      return {
        open, submit, estimate, quoteCloud, releaseConnection, setRouteGate, route, clock, select, identity, database: deps.database,
        input: { ...agentInput('owner'), source: 'cloud' as const },
      }
    }

    it('checks the confirmed cloud service against both approval and actual selection', async () => {
      const { open, input, select, submit } = await cloudFixture()
      const service = open()
      const other = newConnectionId()
      const approvalDigest = genTasksPlugin.taskApprovalDigest(input.draft, validate(input.draft), quote, 'cloud', connectionId)
      expect(() => service.create({ ...input, quote, approvalDigest, selectedServiceId: other })).toThrow('HUA_TASK_APPROVAL_REQUIRED')
      expect(select).not.toHaveBeenCalled()
      expect(() => service.create({ ...input, quote, selectedServiceId: other })).toThrow('HUA_TASK_ROUTE_UNAVAILABLE')
      expect(service.list()).toHaveLength(0)
      const task = service.create({ ...input, quote, approvalDigest, selectedServiceId: connectionId })
      expect(task.connectionId).toBe(connectionId)
      await vi.waitFor(() => { expect(submit).toHaveBeenCalledOnce() })
    })

    it('rejects an approval for a different account before selecting any connection', async () => {
      const { open, input, select } = await cloudFixture()
      const service = open()
      expect(() => service.create({ ...input, quote: { ...quote, cloud: { ...quote.cloud!, accountId: 'other' } } }))
        .toThrow('HUA_TASK_APPROVAL_REQUIRED')
      expect(service.list()).toHaveLength(0)
      expect(select).not.toHaveBeenCalled()
    })

    it('refuses cross-account retry and never selects a replacement for a rejected cloud submission', async () => {
      const { open, input, identity, submit, select } = await cloudFixture()
      const service = open()
      submit.mockRejectedValueOnce(new RetryableSubmissionRejection('rejected'))
      const { id } = service.create({ ...input, quote })
      await vi.waitFor(() => { expect(service.get(id)?.status).toBe('failed') })
      identity.accountId = 'other'
      expect(() => service.retry(id)).toThrow('HUA_TASK_OWNER_MISMATCH')
      expect(() => service.create({ ...input, quote })).toThrow('HUA_TASK_OWNER_MISMATCH')
      identity.accountId = 'account-1'
      service.retry(id)
      await vi.waitFor(() => { expect(service.get(id)?.status).toBe('running') })
      expect(select).toHaveBeenCalledOnce()
      expect(submit).toHaveBeenCalledTimes(2)
    })

    it('never infers a legacy binding from a matching quote or the signed-in account', async () => {
      const { open, input, database, submit, quoteCloud, select } = await cloudFixture()
      const before = open()
      const { id } = before.create({ ...input, quote })
      before.dispose()
      database.transaction(db => {
        db.run('UPDATE gen_tasks SET cloud_account_id=NULL,cloud_environment=NULL WHERE id=?', [id])
      })
      const after = open()
      await new Promise(resolve => setImmediate(resolve))
      after.resumeCloudTasks()
      expect(after.get(id)).toMatchObject({ status: 'queued', attempt: 0 })
      expect(select).toHaveBeenCalledOnce()
      expect(quoteCloud).not.toHaveBeenCalled()
      expect(submit).not.toHaveBeenCalled()
    })

    it('returns an unsent attempt to its bound queue if the account changes during approval', async () => {
      const { open, input, identity, submit, select, quoteCloud } = await cloudFixture()
      const service = open()
      const pending = Promise.withResolvers<CostEstimate>()
      quoteCloud.mockReturnValueOnce(pending.promise)
      const { id } = service.create({ ...input, quote })
      await vi.waitFor(() => { expect(quoteCloud).toHaveBeenCalledOnce() })
      expect(service.get(id)?.serviceName).toBe('云端 AI')
      identity.accountId = 'other'
      pending.resolve(quote)
      await vi.waitFor(() => { expect(service.get(id)?.status).toBe('queued') })
      expect(service.get(id)?.serviceName).toBeUndefined()
      expect(submit).not.toHaveBeenCalled()
      identity.accountId = 'account-1'
      service.resumeCloudTasks()
      await vi.waitFor(() => { expect(service.get(id)?.status).toBe('running') })
      expect(select).toHaveBeenCalledOnce()
      expect(submit).toHaveBeenCalledOnce()
    })

    it('submits a direct task once across restart without consulting expired prices', async () => {
      const { open, submit, quoteCloud, clock, input } = await cloudFixture()
      const before = open()
      const { id } = before.create({ ...input, quote: { ...quote, direct: true } })
      before.dispose()
      clock.now += 90_000
      const recovered = open()
      await vi.waitFor(() => { expect(recovered.get(id)?.status).toBe('running') })
      expect(quoteCloud).not.toHaveBeenCalled()
      expect(submit).toHaveBeenCalledOnce()
    })

    it.each([true, false])('restores a manual cloud task without local pricing (quoted: %s)', async quoted => {
      const { open, input, estimate, submit } = await cloudFixture()
      const service = open()
      const { id } = service.create({ ...input, origin, ...(quoted && { quote }) })
      await vi.waitFor(() => { expect(service.get(id)?.status).toBe('running') })
      service.dispose()
      const restored = open()
      expect(restored.get(id)?.estimate).toEqual(quoted ? quote : { currency: 'HUA_CREDIT', amount: 0, metrics: {} })
      expect(estimate).not.toHaveBeenCalled()
      expect(submit).toHaveBeenCalledOnce()
    })

    it('persists the approved price terms and submits with them instead of a local estimate', async () => {
      const { open, submit, estimate, input } = await cloudFixture()
      const service = open()
      const approvalDigest = genTasksPlugin.taskApprovalDigest(input.draft, validate(input.draft), quote, 'cloud')
      const { id } = service.create({ ...input, quote, approvalDigest })
      await vi.waitFor(() => { expect(service.get(id)?.status).toBe('running') })
      expect(service.get(id)?.estimate).toEqual(quote)
      expect(submit).toHaveBeenCalledOnce()
      expect(estimate).not.toHaveBeenCalled()
    })

    it.each([
      ['no quote', {}],
      ['a reference price', { quote: { currency: 'USD', amount: 1, metrics: {} } }],
      ['a quote for BYOK', { source: 'byok' as const, quote }],
    ])('creates nothing with %s', async (_scenario, change) => {
      const { open, input } = await cloudFixture()
      const service = open()
      expect(() => service.create({ ...input, ...change })).toThrow('HUA_TASK_APPROVAL_REQUIRED')
      expect(service.list()).toHaveLength(0)
    })

    it.each([25, 24])('refreshes a queued quote after waiting 90 seconds behind concurrency and submits once at %i credits', async amount => {
      const { open, submit, quoteCloud, setRouteGate, clock, input } = await cloudFixture()
      const gate = Promise.withResolvers<undefined>()
      setRouteGate(gate.promise)
      const service = open()
      const { id } = service.create({ ...input, quote })
      await vi.waitFor(() => { expect(service.get(id)?.status).toBe('submitting') })
      expect(quoteCloud).not.toHaveBeenCalled()
      expect(submit).not.toHaveBeenCalled()
      clock.now += 90_000
      quoteCloud.mockResolvedValue({ ...quote, amount, cloud: { ...quote.cloud!, expiresAt: clock.now + 60_000 } })
      gate.resolve(undefined)
      await vi.waitFor(() => { expect(service.get(id)?.status).toBe('running') })
      expect(quoteCloud).toHaveBeenCalledOnce()
      expect(submit).toHaveBeenCalledOnce()
      expect(submit.mock.calls[0]?.[1].source).toBe('cloud')
    })

    it('submits once after restart when a temporary discount ends within the approved limit', async () => {
      const { open, submit, quoteCloud, clock, input } = await cloudFixture()
      const before = open()
      const { id } = before.create({ ...input, quote: taskQuote(quote, { ...quote, amount: 24 }) })
      before.dispose()
      clock.now += 90_000
      const recovered = open()
      await vi.waitFor(() => { expect(recovered.get(id)?.status).toBe('running') })
      expect(quoteCloud).toHaveBeenCalledOnce()
      expect(submit).toHaveBeenCalledOnce()
    })

    it('does not submit when cancelled during the free quote request', async () => {
      const { open, submit, quoteCloud, releaseConnection, input } = await cloudFixture()
      const pending = Promise.withResolvers<CostEstimate>()
      quoteCloud.mockReturnValue(pending.promise)
      const service = open()
      const { id } = service.create({ ...input, quote })
      await vi.waitFor(() => { expect(quoteCloud).toHaveBeenCalledOnce() })
      await service.cancel(id)
      expect(quoteCloud.mock.calls[0]?.[1].aborted).toBe(true)
      expect(releaseConnection).toHaveBeenCalledOnce()
      pending.resolve(quote)
      await new Promise(resolve => setImmediate(resolve))
      expect(service.get(id)?.status).toBe('cancelled')
      expect(submit).not.toHaveBeenCalled()
    })

    it.each(['account', 'environment', 'price version', 'amount', 'spec', 'offline', 'stale response'])(
      'blocks a queued task after restart on %s', async change => {
        const { open, submit, estimate, quoteCloud, route, clock, input } = await cloudFixture()
        const before = open()
        const { id } = before.create({ ...input, quote })
        before.dispose()
        if (change === 'account') route.cloudAccountId = 'account-2'
        if (change === 'environment') route.cloudEnvironment = 'https://other.example.test'
        if (change === 'price version') quoteCloud.mockResolvedValue({ ...quote, cloud: { ...quote.cloud!, priceVersion: '4' } })
        if (change === 'amount') quoteCloud.mockResolvedValue({ ...quote, amount: 26 })
        if (change === 'spec') quoteCloud.mockResolvedValue({ ...quote, spec: { size: '1K' } })
        if (change === 'offline') quoteCloud.mockRejectedValue(new Error('offline'))
        if (change === 'stale response') {
          clock.now += 90_000
          quoteCloud.mockResolvedValue(quote)
        }
        const recovered = open()
        await vi.waitFor(() => {
          expect(recovered.get(id)).toMatchObject({ status: 'failed', errorCode: 'HUA_TASK_APPROVAL_REQUIRED' })
        })
        expect(submit).not.toHaveBeenCalled()
        expect(estimate).not.toHaveBeenCalled()
      },
    )
  })

  function withJobs(deps: GenTaskDependencies) {
    const jobs: JobHooks[] = []
    const labels: string[] = []
    const updateProgress = vi.fn()
    const service = new GenTasksService({
      ...deps,
      startJob: spec => {
        labels.push(spec.label)
        const id = `job-${jobs.length}` as JobId
        jobs.push(spec.run({ id, append: vi.fn(), updateProgress }))
        return id
      },
    })
    return { jobs, labels, service, updateProgress }
  }

  it.each([['image', '图片生成'], ['video', '视频生成'], ['audio', '音频生成']] as const)(
    'labels a %s job with its media type', async (kind, label) => {
      const { deps } = await fixture()
      const { labels, service } = withJobs({ ...deps, modelKind: () => kind })
      const input = agentInput('job-title')
      service.attachJob(service.create(input).id, input.origin.initiator.sessionId)
      expect(labels).toEqual([label])
      service.dispose()
    },
  )

  it('records only real provider calls and attaches the estimate to the successful result', async () => {
    const callFinished = vi.fn<NonNullable<GenTaskDependencies['callFinished']>>()
    const { deps, media } = await fixture(async () => ({ status: 'succeeded', outputs: [{ mediaObjectId: media.id }], usage: { images: 2 } }))
    const tracked = new GenTasksService({ ...deps, callFinished })
    const task = tracked.create({ draft: { model }, origin, source: 'byok', idempotencyKey: 'usage-success' })
    await vi.waitFor(() => { expect(tracked.get(task.id)?.status).toBe('succeeded') })
    expect(callFinished).toHaveBeenCalledOnce()
    expect(callFinished.mock.calls[0]?.[0]).toMatchObject({
      taskId: task.id, operation: 'start', connectionId, source: 'byok', modelKey: model, currency: 'USD', metric: 'image', quantity: 2,
      costRef: 1, outcome: 'succeeded',
    })
    tracked.dispose()
  })

  it.each(['cancel', 'block', 'disable', 'signer error', 'review revoked', 'lost response'] as const)(
    'checks the first signed submission at dispatch on %s', async action => {
      const { deps, service, store, media } = await fixture()
      service.dispose()
      const connections = new FakeConnectionsService()
      const { generation } = connections
      const { key } = volcengineSeedance20Spec
      generation.models.register(volcengineSeedance20Spec)
      const format = 'river-video'
      const signing = Promise.withResolvers<undefined>()
      const resume = Promise.withResolvers<undefined>()
      const response = Promise.withResolvers<Response>()
      const request = vi.fn(() => response.promise)
      const enable = () => connections.registerGenerationVendor({
        apiVersion: 1, id: 'river', name: 'River', keyUrl: 'https://river.test/keys',
        offers: { video: { format, families: 'River', baseUrl: binding.baseUrl } }, models: [],
        settings: [{ type: 'secret', key: 'token', label: { zh: '令牌', en: 'Token' } }],
        async sign({ settings }) {
          signing.resolve(undefined)
          await resume.promise
          if (action === 'signer error') throw new Error(settings.token)
          return { Authorization: String(settings.token) }
        },
        channels: [{
          key, format, async start(_, context) {
            await context.transport.request(binding.baseUrl + '/jobs', { method: 'POST' })
            return { status: 'running', providerTaskId: 'accepted' }
          },
        }],
      })
      const disable = enable()
      connections.upsert({ ...binding, kind: 'video', vendor: 'river', pluginVendor: true, models: [key],
        format, settings: {}, secretRef: 'TEST_KEY' })
      const lifetime = new AbortController().signal
      const resolver = generationRoute.createGenerationRouteResolver(connections, {
        resolve: async () => ({ source: 'keychain', value: JSON.stringify({ token: 'fake-signer-token' }) }),
      }, { request }, lifetime)
      let allowed = true
      vi.spyOn(store, 'projectAccess').mockReturnValue(true)
      const callFinished = vi.fn<NonNullable<GenTaskDependencies['callFinished']>>()
      const tasks = new GenTasksService({
        ...deps, callFinished, createToken: () => uuidv7(),
        selectConnection: input => connections.select(input), listConnections: kind => connections.list(kind),
        validate: draft => ({ ...validate(draft), kind: 'video', media: draft.media ?? [] }),
        resolveRoute: (...args) => resolver.resolve(...args), submit: (task, route) => generation.submit(task, route),
        canvas: () => ({
          get: () => ({ id: origin.canvasId, title: 'c', projectId: newProjectId(), createdAt: 1, updatedAt: 1 }),
          read: (): never => { throw new Error('Unexpected standalone canvas') },
        }),
        mediaReview: {
          lifetime, videoRelay: () => undefined, removeVideoRelay: vi.fn(), waitForVideoRelay: async () => {}, routes: () => [], release: vi.fn(),
          prepare: async () => ({ references: new Map([[media.id, 'asset://verified']]), signal: lifetime, allows: () => allowed }),
        },
      })
      const close = cleanup
      cleanup = async () => { tasks.dispose(); await close?.() }
      const { id } = tasks.create({
        ...agentInput('signed'), draft: { model: key, ...(action === 'review revoked' && {
          realPersonMode: true, media: [{ mediaObjectId: media.id, kind: 'image' as const, role: 'first_frame' }],
        }) },
      })
      await signing.promise
      expect(request).not.toHaveBeenCalled()
      if (action === 'cancel') await tasks.cancel(id)
      if (action === 'block') deps.database.transaction(db => { tasks.blockSubmission(db, 'agent') })
      if (action === 'review revoked') allowed = false
      if (action === 'disable') {
        disable()
        tasks.vendorChanged({ keys: [key], channel: 'river', available: false })
      }
      resume.resolve(undefined)
      if (action === 'lost response') {
        await vi.waitFor(() => { expect(request).toHaveBeenCalledOnce() })
        await expect(tasks.cancel(id)).rejects.toMatchObject({ code: 'HUA_TASK_STATE_CONFLICT' })
        response.reject(new Error('lost'))
        await vi.waitFor(() => { expect(tasks.get(id)).toMatchObject({ status: 'unknown', errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN' }) })
        expect(callFinished).toHaveBeenCalledOnce()
        expect(request).toHaveBeenCalledOnce()
        return
      }
      await new Promise(resolve => setImmediate(resolve))
      expect(request).not.toHaveBeenCalled()
      expect(callFinished).not.toHaveBeenCalled()
      if (action === 'disable') {
        expect(tasks.get(id)?.status).toBe('queued')
        enable()
        response.resolve(new Response('{}'))
        tasks.vendorChanged({ keys: [key], channel: 'river', available: true })
        await vi.waitFor(() => { expect(tasks.get(id)?.providerTaskId).toBe('accepted') })
        expect(request).toHaveBeenCalledOnce()
      } else if (action === 'signer error' || action === 'review revoked') {
        expect(tasks.get(id)?.status).toBe('failed')
        expect(JSON.stringify(tasks.get(id))).not.toContain('fake-signer-token')
      } else expect(tasks.get(id)?.status).toBe('cancelled')
    },
  )

  it('自备密钥调用器准备媒体期间停止，首个厂商请求不发出也不计费', async () => {
    const { deps } = await fixture()
    const callFinished = vi.fn<NonNullable<GenTaskDependencies['callFinished']>>()
    const request = vi.fn(async () => new Response('{}'))
    const preparing = Promise.withResolvers<undefined>()
    const ready = Promise.withResolvers<undefined>()
    const service = new GenTasksService({
      ...deps, callFinished,
      resolveRoute: async (...args) => ({ ...await deps.resolveRoute(...args), transport: { request } }),
      async submit(_, route) {
        route.beforeStart?.()
        preparing.resolve(undefined)
        await ready.promise
        await route.transport.request('https://media.example.test/tasks', { method: 'POST' })
        return { status: 'running', providerTaskId: 'remote' }
      },
    })
    const { id } = service.create({ draft: { model }, origin, source: 'byok', idempotencyKey: 'preparing' })
    await preparing.promise
    await expect(service.cancel(id)).rejects.toThrow('HUA_TASK_STATE_CONFLICT')
    ready.resolve(undefined)
    await vi.waitFor(() => { expect(service.get(id)?.status).toBe('cancelled') })
    expect(request).not.toHaveBeenCalled()
    expect(callFinished).not.toHaveBeenCalled()
    service.dispose()
  })

  it('does not record a task cancelled before provider submission', async () => {
    const callFinished = vi.fn<NonNullable<GenTaskDependencies['callFinished']>>()
    const { deps } = await fixture()
    const service = new GenTasksService({ ...deps, callFinished })
    const task = service.create({ draft: { model }, origin, source: 'byok', idempotencyKey: 'usage-cancelled-unsent' })
    await service.cancel(task.id)
    await Promise.resolve()
    expect(service.get(task.id)).toMatchObject({ status: 'cancelled', attempt: 0 })
    expect(callFinished).not.toHaveBeenCalled()
    service.dispose()
  })

  it('pages through tasks created in the same millisecond without gaps or repeats', async () => {
    const { service } = await fixture()
    const ids = ['a', 'b', 'c', 'd', 'e'].map(name => service.create({ ...agentInput(name), idempotencyKey: name }).id)
    expect(new Set(service.list().map(task => task.createdAt)).size).toBe(1)
    const pages: string[][] = []
    for (let page = service.list({ limit: 2 }); page.length; page = service.list({ before: page.at(-1)!, limit: 2 })) pages.push(page.map(task => task.id))
    expect(pages.map(page => page.length)).toEqual([2, 2, 1])
    expect(pages.flat().toSorted()).toEqual(ids.toSorted())
  })

  it('isolates job and idempotency lookups by initiator and retires the old job on retry', async () => {
    const { deps, env } = await fixture()
    const { jobs, service } = withJobs(deps)
    const input = agentInput('one')
    const owner = input.origin.initiator.sessionId
    const other = agentInput('two')
    const { id } = service.create(input)
    const job = service.attachJob(id, owner)
    expect(service.attachJob(id, owner)).toBe(job)
    expect(() => service.attachJob(id, other.origin.initiator.sessionId)).toThrow('HUA_TASK_OWNER_MISMATCH')
    expect(() => service.create(other)).toThrow('HUA_TASK_OWNER_MISMATCH')
    await expect(jobs[0]!.done).resolves.toMatchObject({ status: 'failed' })
    service.retry(id)
    expect(service.attachJob(id, owner)).not.toBe(job)
    jobs[0]!.cancel()
    await expect(jobs[1]!.done).resolves.toMatchObject({ status: 'failed' })
    expect(env.database.read(db => db.all('SELECT session_id,state FROM gen_task_deliveries'))).toEqual([
      { session_id: 'one', state: 'pending' }, { session_id: 'one', state: 'pending' },
    ])
    service.dispose()
  })

  async function hostJobs(deps: GenTaskDependencies) {
    const input = agentInput('owner')
    const owner = input.origin.initiator.sessionId
    const ctx = new Context()
    const scope = ctx.plugin(() => {})
    const append = vi.fn<(event: string, payload: object) => void>()
    const agent = { id: owner, ctx: scope.ctx, session: { append } }
    ctx.provide('agents', { get: (id: string) => id === owner ? agent : undefined })
    const registry = ctx.plugin(LocalJobRegistry, {})
    await registry
    ctx.jobs.attachController('generation-test')
    const service = new GenTasksService({ ...deps, startJob: spec => ctx.jobs.start(spec) })
    return { input, owner, ctx, scope, registry, service, append }
  }

  it('enforces Session access and records cancellation through the Host job registry', async () => {
    const { deps } = await fixture()
    const { input, owner, ctx, scope, service, append } = await hostJobs(deps)
    const other = agentInput('other').origin.initiator.sessionId
    try {
      const { id } = service.create(input)
      const job = service.attachJob(id, owner)
      expect(ctx.jobs.get(job, owner)).toMatchObject({ owner, progress: 'queued' })
      expect(() => ctx.jobs.get(job, other)).toThrow()
      expect(() => ctx.jobs.kill(job, other)).toThrow()
      expect(ctx.jobs.kill(job, owner)).toBe('requested')
      await expect(ctx.jobs.wait(job, 1000, owner)).resolves.toMatchObject({ status: 'killed' })
      expect(service.get(id)?.status).toBe('cancelled')
      expect(append.mock.calls.map(([event]) => event)).toEqual(['job/registered', 'job/settled'])
      await scope.dispose()
      expect(ctx.jobs.list(owner)).toEqual([])
    } finally {
      service.dispose()
      await ctx.fiber.dispose()
    }
  })

  it.each(['owner', 'registry'])('releases the Job on %s disposal while an issued submission still awaits its receipt', async target => {
    const receipt = Promise.withResolvers<ProviderStart>()
    const submit = vi.fn(() => receipt.promise)
    const { deps, env, media } = await fixture(submit)
    const { input, owner, ctx, scope, registry, service } = await hostJobs(deps)
    try {
      const { id } = service.create(input)
      service.attachJob(id, owner)
      await vi.waitFor(() => { expect(submit).toHaveBeenCalledOnce() })
      await (target === 'owner' ? scope : registry).dispose()
      if (target === 'owner') expect(ctx.jobs.list(owner)).toEqual([])
      expect(service.get(id)?.status).toBe('submitting')
      receipt.resolve({ status: 'succeeded', outputs: [{ mediaObjectId: media.id }] })
      await vi.waitFor(() => { expect(service.get(id)?.status).toBe('succeeded') })
      expect(env.database.read(db => db.all('SELECT session_id,state FROM gen_task_deliveries'))).toEqual([
        { session_id: owner, state: 'pending' },
      ])
    } finally {
      service.dispose()
      await ctx.fiber.dispose()
    }
  })

  async function cancellableHost(cancel: NonNullable<ModelCaller['cancel']>) {
    const { deps } = await fixture(async () => ({ status: 'running', providerTaskId: 'remote' }))
    return hostJobs({
      ...deps, resolveCaller: (format, key) => ({ ...deps.resolveCaller(format, key), cancel }),
    })
  }

  it('keeps a cancellable remote task running when its owner detaches', async () => {
    const cancel = vi.fn<NonNullable<ModelCaller['cancel']>>().mockResolvedValue(undefined)
    const { input, owner, ctx, scope, service } = await cancellableHost(cancel)
    try {
      const { id } = service.create(input)
      service.attachJob(id, owner)
      await vi.waitFor(() => { expect(service.get(id)?.status).toBe('running') })
      await scope.dispose()
      expect(ctx.jobs.list(owner)).toEqual([])
      expect(cancel).not.toHaveBeenCalled()
      expect(service.get(id)?.status).toBe('running')
    } finally {
      service.dispose()
      await ctx.fiber.dispose()
    }
  })

  it('releases a stopping Job before the provider acknowledges an explicit kill', async () => {
    const acknowledgement = Promise.withResolvers<undefined>()
    const cancel = vi.fn(() => acknowledgement.promise)
    const { input, owner, ctx, scope, service } = await cancellableHost(cancel)
    try {
      const { id } = service.create(input)
      const job = service.attachJob(id, owner)
      await vi.waitFor(() => { expect(service.get(id)?.status).toBe('running') })
      expect(ctx.jobs.kill(job, owner, 'user request')).toBe('requested')
      await vi.waitFor(() => { expect(cancel).toHaveBeenCalledOnce() })
      await scope.dispose()
      expect(ctx.jobs.list(owner)).toEqual([])
      expect(service.get(id)?.status).toBe('running')
      acknowledgement.resolve(undefined)
      await vi.waitFor(() => { expect(service.get(id)?.status).toBe('cancelled') })
      expect(cancel).toHaveBeenCalledOnce()
    } finally {
      service.dispose()
      await ctx.fiber.dispose()
    }
  })

  it('rejects attaching to personal tasks and settles cancelled and disposed job monitors', async () => {
    const { deps } = await fixture()
    const { jobs, service } = withJobs(deps)
    const input = agentInput('one')
    const owner = input.origin.initiator.sessionId
    const person = service.create({ ...input, origin, idempotencyKey: 'person' })
    expect(() => service.attachJob(person.id, owner)).toThrow('HUA_TASK_OWNER_MISMATCH')
    await service.cancel(person.id)
    const { id } = service.create(input)
    service.attachJob(id, owner)
    await service.cancel(id)
    await expect(jobs[0]!.done).resolves.toMatchObject({ status: 'killed' })
    const next = service.create({ ...input, idempotencyKey: 'next' })
    service.attachJob(next.id, owner)
    service.dispose()
    await expect(jobs[1]!.done).resolves.toMatchObject({ status: 'failed' })
    expect(service.get(next.id)?.status).toBe('queued')
  })

  const video = ModelKeySchema.parse('video/test/demo')
  const videoBinding = { ...binding, kind: 'video', models: [video] } as const

  async function remote(caller: Partial<ModelCaller>, overrides: Partial<GenTaskDependencies> = {}) {
    const { deps, media, env } = await fixture()
    vi.useFakeTimers({ now: 1000, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    let token = 0
    const selectConnection = vi.fn(() => videoBinding)
    const resolveRoute = vi.fn(deps.resolveRoute)
    const submit = vi.fn(async () => ({ status: 'running' as const, providerTaskId: 'remote' }))
    const { service, jobs, updateProgress } = withJobs({
      ...deps, now: () => Date.now(), config: { pollBackoffMs: [10, 20], defaultDeadlineMs: 100 },
      createToken: () => String(++token), selectConnection, resolveRoute, submit,
      validate: draft => ({ ...validate(draft), kind: 'video', mode: 'async' }),
      listConnections: () => [videoBinding],
      resolveCaller: () => ({ ...deps.resolveCaller('fake', video), key: video, ...caller }),
      ...overrides,
    })
    const input = { ...agentInput('one'), draft: { model: video } }
    const { id } = service.create(input)
    service.attachJob(id, input.origin.initiator.sessionId)
    await vi.advanceTimersByTimeAsync(0)
    return { service, id, jobs, updateProgress, selectConnection, resolveRoute, submit, media, env, store: deps.mediaStore }
  }

  it.each([true, false])('recovers the original video paths and alias after a relay edit (custom=%s)', async custom => {
    const paths = { videoCreate: '/start', videoQuery: '/jobs/{model}/{id}' }
    const connection = { ...videoBinding, format: 'volcengine-ark', ...(custom && { endpoints: paths, modelAliases: { [video]: 'original' } }) }
    const poll = vi.fn<NonNullable<ModelCaller['poll']>>().mockResolvedValue({ status: 'running', providerTaskId: 'remote' })
    const cancel = vi.fn<NonNullable<ModelCaller['cancel']>>().mockResolvedValue()
    const { service, id, submit, resolveRoute } = await remote({ poll, cancel }, {
      selectConnection: () => connection,
      listConnections: () => [{ ...connection, baseUrl: connection.baseUrl + '/new', modelAliases: { [video]: 'updated' },
        endpoints: { videoCreate: '/new', videoQuery: '/changed/{id}' } }],
    })
    service.dispose()
    resolveRoute.mockClear()
    const restored = new GenTasksService(service.dependencies)
    try {
      await vi.advanceTimersByTimeAsync(12)
      expect(poll).toHaveBeenCalledOnce()
      await restored.cancel(id)
      expect(cancel).toHaveBeenCalledOnce()
      expect(submit).toHaveBeenCalledOnce()
      expect(resolveRoute.mock.calls.map(([record]) => record)).toEqual([connection, connection])
    } finally { restored.dispose() }
  })

  it.each(['image', 'video'] as const)('refuses %s token recovery in another project on the same connection and key', async kind => {
    const { service: initial, deps, env } = await fixture()
    initial.dispose()
    const original = { ...(kind === 'video' ? videoBinding : binding), secretRef: 'TEST_KEY', settings: { project: 'A', region: 'east' } }
    const submit = vi.fn<GenTaskDependencies['submit']>().mockResolvedValue({ status: 'running', providerTaskId: 'remote' })
    const service = new GenTasksService({
      ...deps, submit, selectConnection: () => original, listConnections: () => [original],
      validate: draft => ({ ...validate(draft), kind, mode: 'async' }),
    })
    const { id } = service.create({ ...agentInput('owner'), draft: { model: kind === 'video' ? video : model } })
    await vi.waitFor(() => { expect(service.get(id)?.status).toBe('running') })
    service.dispose()
    env.database.transaction(db => {
      db.run("UPDATE gen_tasks SET status='submitting',provider_task_id=NULL,next_poll_at=NULL WHERE id=?", [id])
      db.run("UPDATE gen_task_attempts SET state='submitting' WHERE task_id=?", [id])
    })
    const queryByToken = vi.fn<NonNullable<genTasksPlugin.TaskCaller['queryByToken']>>()
    const restored = new GenTasksService({
      ...service.dependencies,
      listConnections: () => [{ ...original, settings: { ...original.settings, project: 'B' } }],
      resolveCaller: (...args) => ({ ...service.dependencies.resolveCaller(...args), queryByToken }),
    })
    try {
      await vi.waitFor(() => { expect(restored.get(id)).toMatchObject({ status: 'unknown', errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN' }) })
      expect(queryByToken).not.toHaveBeenCalled()
      expect(submit).toHaveBeenCalledOnce()
    } finally { restored.dispose() }
  })

  it.each(['project', 'region', 'reordered'] as const)('pins polling and cancellation after a %s edit across restart', async field => {
    const original = { ...videoBinding, secretRef: 'TEST_KEY', settings: { project: 'A', region: 'east' } }
    const poll = vi.fn<NonNullable<ModelCaller['poll']>>().mockResolvedValue({ status: 'running', providerTaskId: 'remote' })
    const cancel = vi.fn<NonNullable<ModelCaller['cancel']>>().mockResolvedValue()
    let current = original
    const registry = { list: () => [current] }
    const resolver = generationRoute.createGenerationRouteResolver(registry, {
      resolve: async () => ({ source: 'keychain', value: 'test' }),
    }, { request: vi.fn() }, new AbortController().signal)
    const { service, id, submit } = await remote({ poll, cancel }, {
      selectConnection: () => original, listConnections: registry.list,
      resolveRoute: (...args) => resolver.resolve(...args),
    })
    current = { ...original, settings: field === 'reordered' ? { region: 'east', project: 'A' } : { ...original.settings, [field]: 'other' } }
    if (field !== 'reordered') await expect(service.cancel(id)).rejects.toMatchObject({ code: 'HUA_TASK_CANCEL_UNCONFIRMED' })
    service.dispose()
    const restored = new GenTasksService(service.dependencies)
    try {
      await vi.advanceTimersByTimeAsync(12)
      if (field === 'reordered') {
        expect(poll).toHaveBeenCalledOnce()
        await restored.cancel(id)
        expect(cancel).toHaveBeenCalledOnce()
      } else {
        expect(restored.get(id)).toMatchObject({ status: 'failed', errorCode: 'HUA_GEN_CONNECTION_MISSING' })
        await expect(restored.cancel(id)).rejects.toMatchObject({ code: 'HUA_TASK_STATE_CONFLICT' })
        expect(poll).not.toHaveBeenCalled()
        expect(cancel).not.toHaveBeenCalled()
      }
      expect(submit).toHaveBeenCalledOnce()
    } finally { restored.dispose() }
  })

  async function interruptedSubmission() {
    const { service, deps, env, media } = await fixture()
    const { id } = service.create(agentInput('owner'))
    await Promise.resolve()
    service.dispose()
    expect(service.get(id)?.status).toBe('submitting')
    return { id, deps, env, media }
  }

  it('keeps an unresolved attempt separate from an explicit retry and its cancellation', async () => {
    const { deps, env, id } = await interruptedSubmission()
    const sessionId = agentInput('owner').origin.initiator.sessionId
    const holds = () => env.database.read(db => genTasksPlugin.readTaskReservations(db, sessionId))
    const original = { callId: 'call', amount: 1, currency: 'USD', chargeRef: `generation:${id}:1:charge` }
    expect(holds()).toEqual([original])
    const service = new GenTasksService(deps)
    onTestFinished(() => { service.dispose() })
    await vi.waitFor(() => { expect(service.get(id)?.status).toBe('unknown') })
    expect(holds()).toEqual([original])
    expect(env.database.read(db => genTasksPlugin.readTaskReservations(db, agentInput('other').origin.initiator.sessionId))).toEqual([])
    service.retry(id, { confirmUnknown: true })
    expect(holds()).toEqual([{ ...original, chargeRef: `generation:${id}:2:charge` }, original])
    await service.cancel(id)
    expect(holds()).toEqual([original])
  })

  it.each(['unsupported', 'no match', 'offline', 'an unmarked failure'])('records one unknown outcome when token lookup is %s', async mode => {
    const { deps, env, id } = await interruptedSubmission()
    const submit = vi.fn(deps.submit)
    const queryByToken = vi.fn<NonNullable<genTasksPlugin.TaskCaller['queryByToken']>>()
    if (mode === 'offline') queryByToken.mockRejectedValue(new Error('offline'))
    if (mode === 'an unmarked failure') queryByToken.mockResolvedValue({ status: 'failed', providerTaskId: 'remote' })
    const service = new GenTasksService({
      ...deps, submit,
      resolveCaller: (format, key) => ({ ...deps.resolveCaller(format, key), ...(mode !== 'unsupported' && { queryByToken }) }),
    })
    await vi.waitFor(() => { expect(service.get(id)).toMatchObject({
      status: 'unknown', errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN', connectionId, attempt: 1, statusVersion: 3,
    }) })
    expect(queryByToken).toHaveBeenCalledTimes(mode === 'unsupported' ? 0 : 1)
    if (mode === 'an unmarked failure') expect(service.get(id)?.providerTaskId).toBe('remote')
    expect(() => service.retry(id)).toThrow('HUA_TASK_STATE_CONFLICT')
    expect(env.database.read(db => db.all('SELECT state,submission_token FROM gen_task_attempts'))).toEqual([
      { state: 'unknown', submission_token: 'submission-token' },
    ])
    service.dispose()
    const recovered = vi.fn()
    const restart = new GenTasksService({ ...deps, submit, recovered })
    await Promise.resolve()
    expect(submit).not.toHaveBeenCalled()
    expect(recovered).not.toHaveBeenCalled()
    expect(env.database.read(db => db.all('SELECT status_version,state FROM gen_task_deliveries'))).toEqual([
      { status_version: 3, state: 'pending' },
    ])
    restart.dispose()
  })

  it.each([0, 0.25])('settles a recovered success at the reported amount %s without resubmitting', async actualAmount => {
    const { id, deps, media } = await interruptedSubmission()
    const submit = vi.fn(deps.submit)
    const callFinished = vi.fn<NonNullable<GenTaskDependencies['callFinished']>>()
    const service = new GenTasksService({
      ...deps, submit, callFinished,
      resolveCaller: (format, key) => ({
        ...deps.resolveCaller(format, key),
        queryByToken: async () => ({ status: 'succeeded', outputs: [{ mediaObjectId: media.id }], usage: { actualAmount } }),
      }),
    })
    onTestFinished(() => { service.dispose() })
    await vi.waitFor(() => { expect(service.get(id)?.status).toBe('succeeded') })
    deps.database.transaction(db => {
      db.run('UPDATE gen_tasks SET usage_json=? WHERE id=?', [
        JSON.stringify({ actualAmount, input_tokens_details: { text_tokens: 8 } }), id,
      ])
    })
    expect(service.get(id)?.actualAmount).toBe(actualAmount)
    expect(submit).not.toHaveBeenCalled()
    expect(callFinished).toHaveBeenCalledOnce()
    expect(callFinished.mock.calls[0]?.[0]).toMatchObject({
      callRef: `generation:${id}:1:charge`, taskId: id, sessionId: 'owner', currency: 'USD', costRef: actualAmount,
    })
  })

  it('can restart a token lookup, then poll the recovered receipt without sending a new request', async () => {
    const { id, deps, media } = await interruptedSubmission()
    const pending = Promise.withResolvers<ProviderStart>()
    const queryByToken = vi.fn<NonNullable<genTasksPlugin.TaskCaller['queryByToken']>>()
      .mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ status: 'running', providerTaskId: 'matched' })
    const poll = vi.fn<NonNullable<ModelCaller['poll']>>().mockResolvedValue({
      status: 'succeeded', providerTaskId: 'matched', outputs: [{ mediaObjectId: media.id }],
    })
    const submit = vi.fn(deps.submit)
    const restart = () => new GenTasksService({
      ...deps, submit, config: { pollBackoffMs: [1] },
      resolveCaller: (format, key) => ({ ...deps.resolveCaller(format, key), queryByToken, poll }),
    })
    const first = restart()
    await vi.waitFor(() => { expect(queryByToken).toHaveBeenCalledOnce() })
    await expect(first.cancel(id)).rejects.toThrow('HUA_TASK_STATE_CONFLICT')
    first.dispose()
    expect(queryByToken.mock.calls[0]?.[1].signal?.aborted).toBe(true)
    const second = restart()
    pending.resolve({ status: 'running', providerTaskId: 'stale' })
    await vi.waitFor(() => { expect(second.get(id)).toMatchObject({
      status: 'succeeded', providerTaskId: 'matched', resources: [{ mediaId: media.id }], attempt: 1,
    }) })
    expect(queryByToken).toHaveBeenCalledTimes(2)
    expect(poll).toHaveBeenCalledOnce()
    expect(submit).not.toHaveBeenCalled()
    second.dispose()
  })

  it('recovers the original poll charge before expiring a task even if the receipt table was still unavailable on restart', async () => {
    const poll = vi.fn<NonNullable<ModelCaller['poll']>>().mockResolvedValue({
      status: 'succeeded', providerTaskId: 'remote', usage: { durationSeconds: 3, actualAmount: 0.6 },
    })
    const { service, id, env, submit } = await remote({ poll })
    env.database.transaction(db => {
      db.exec(`
        CREATE TRIGGER fail_receipt BEFORE INSERT ON gen_task_pending_charges
        BEGIN SELECT RAISE(ABORT, 'unavailable'); END`)
    })
    await vi.advanceTimersByTimeAsync(10)
    service.dispose()
    await vi.advanceTimersByTimeAsync(100)
    const interrupted = new GenTasksService(service.dependencies)
    await vi.advanceTimersByTimeAsync(0)
    expect(interrupted.get(id)).toMatchObject({ status: 'running', attempt: 1, errorCode: 'HUA_TASK_PERSISTENCE_FAILED' })
    interrupted.dispose()
    env.database.transaction(db => { db.exec('DROP TRIGGER fail_receipt') })
    const restored = new GenTasksService(service.dependencies)
    await vi.advanceTimersByTimeAsync(0)
    expect(restored.get(id)).toMatchObject({ status: 'failed', errorCode: 'HUA_TASK_DEADLINE_EXCEEDED' })
    expect(env.database.read(db => genTasksPlugin.readPendingCharges(db))).toMatchObject([{
      callRef: `generation:${id}:1:charge`, operation: 'poll', costRef: 0.6, metric: 'duration_second', quantity: 3,
    }])
    expect(poll).toHaveBeenCalledOnce()
    expect(submit).toHaveBeenCalledOnce()
    restored.dispose()
  })

  it('preserves the persisted poll time and expires running tasks at their original deadline', async () => {
    const poll = vi.fn<NonNullable<ModelCaller['poll']>>().mockReturnValue(new Promise<never>(() => {}))
    const { service, id, submit } = await remote({ poll })
    service.dispose()
    const restart = new GenTasksService(service.dependencies)
    await vi.advanceTimersByTimeAsync(9)
    expect(poll).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(poll).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(90)
    expect(restart.get(id)).toMatchObject({ status: 'failed', errorCode: 'HUA_TASK_DEADLINE_EXCEEDED', providerTaskId: 'remote' })
    expect(submit).toHaveBeenCalledOnce()
    restart.dispose()
  })

  it('rejects a different source under the same connection ID without reselecting', async () => {
    const { service, id, submit, selectConnection, resolveRoute } = await remote({})
    service.dispose()
    const restart = new GenTasksService({
      ...service.dependencies, listConnections: () => [{ ...videoBinding, source: 'cloud' }],
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(restart.get(id)).toMatchObject({ status: 'failed', source: 'byok', connectionId, errorCode: 'HUA_GEN_CONNECTION_MISSING' })
    expect(selectConnection).toHaveBeenCalledOnce()
    expect(resolveRoute).toHaveBeenCalledOnce()
    expect(submit).toHaveBeenCalledOnce()
    restart.dispose()
  })

  it('fails an expired persisted URL before downloading or generating again', async () => {
    const { store, deps } = await fixture()
    const download = vi.spyOn(store, 'importUrl').mockReturnValue(new Promise<never>(() => {}))
    const submit = vi.fn<GenTaskDependencies['submit']>().mockResolvedValue({
      status: 'succeeded', outputs: [{ url: 'https://fake.invalid/output', expiresAt: 2000 }],
    })
    const service = new GenTasksService({ ...deps, submit })
    const { id } = service.create(agentInput('owner'))
    await vi.waitFor(() => { expect(download).toHaveBeenCalledOnce() })
    service.dispose()
    const restart = new GenTasksService({ ...deps, submit, now: () => 2000 })
    await vi.waitFor(() => { expect(restart.get(id)).toMatchObject({
      status: 'failed', errorCode: 'HUA_TASK_RESULT_EXPIRED', connectionId, attempt: 1,
    }) })
    expect(download).toHaveBeenCalledOnce()
    expect(submit).toHaveBeenCalledOnce()
    restart.dispose()
  })

  it('reschedules 1,000 unsettled tasks within two seconds without downloading media', async () => {
    const { deps, store, env } = await fixture()
    env.database.transaction(db => {
      for (let i = 0; i < 1000; i++) {
        const id = newGenTaskId()
        const status = i % 3 === 0 ? 'queued' : i % 3 === 1 ? 'submitting' : 'running'
        db.run(`INSERT INTO gen_tasks(id,origin_json,idempotency_key,model_key,draft_json,config_json,
          connection_source,connection_id,submission_token,provider_task_id,status,attempt,deadline_at,next_poll_at,
          cost_estimate_json,created_at,updated_at) VALUES(?,?,?,?,?,'{}','byok',?,?,?,?,?,900000,60000,'{}',0,0)`,
        [id, JSON.stringify(origin), id, model, JSON.stringify({ model }), connectionId, status === 'queued' ? null : id,
          status === 'running' ? id : null, status, status === 'queued' ? 0 : 1])
        if (status !== 'queued') {
          db.run('INSERT INTO gen_task_attempts(task_id,attempt,submission_token,connection_id,state,started_at,video_route_json) VALUES(?,1,?,?,?,0,?)',
            [id, id, connectionId, status, JSON.stringify({ format: binding.format, baseUrl: binding.baseUrl })])
        }
      }
    })
    const recovered = vi.fn()
    const resolveRoute = vi.fn<GenTaskDependencies['resolveRoute']>().mockReturnValue(new Promise<never>(() => {}))
    const selectConnection = vi.fn(deps.selectConnection)
    const listConnections = vi.fn(deps.listConnections)
    const download = vi.spyOn(store, 'importUrl')
    let token = 0
    const start = performance.now()
    const restart = new GenTasksService({
      ...deps, recovered, resolveRoute, listConnections, selectConnection, createToken: () => String(++token),
    })
    try {
      await Promise.resolve()
      const elapsed = performance.now() - start
      expect(recovered).toHaveBeenCalledTimes(1000)
      expect(listConnections).toHaveBeenCalledTimes(1000)
      expect(selectConnection).not.toHaveBeenCalled()
      expect(elapsed).toBeLessThan(2000)
      expect(resolveRoute).toHaveBeenCalledTimes(334)
      expect(download).not.toHaveBeenCalled()
      expect(env.database.read(db => db.get("SELECT count(*) AS n FROM gen_tasks WHERE status='unknown'")?.n)).toBe(333)
    } finally {
      restart.dispose()
    }
  }, 15_000)

  it('limits concurrent video polls globally and per connection while skipping a saturated connection', async () => {
    const second = newConnectionId()
    const third = newConnectionId()
    const bindings = [connectionId, connectionId, second, third]
    const gates = bindings.map(() => Promise.withResolvers<ProviderPoll>())
    const poll = vi.fn<NonNullable<ModelCaller['poll']>>((_task, route) => gates[Number(route.submissionToken) - 1]!.promise)
    let index = 0
    const { service } = await remote({ poll }, {
      config: { globalConcurrency: 2, perConnectionConcurrency: 1, pollBackoffMs: [10, 20] },
      selectConnection: () => ({ ...videoBinding, id: bindings[index++]! }),
    })
    for (const key of ['same', 'second', 'third']) {
      service.create({ draft: { model: video }, origin, source: 'byok', idempotencyKey: key })
    }
    const calls = () => poll.mock.calls.map(([, route]) => route.connectionId)
    await vi.advanceTimersByTimeAsync(10)
    expect(calls()).toEqual([connectionId, second])
    gates[2]!.resolve({ status: 'running', providerTaskId: 'remote' })
    await vi.advanceTimersByTimeAsync(0)
    expect(calls()).toEqual([connectionId, second, third])
    gates[0]!.reject(new GenerationError('transient', 'HUA_GEN_PROVIDER_RETRYABLE'))
    await vi.advanceTimersByTimeAsync(0)
    expect(calls()).toEqual([connectionId, second, third, connectionId])
    service.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps the original video deadline while waiting for a poll slot and releases it on timeout', async () => {
    const poll = vi.fn<NonNullable<ModelCaller['poll']>>().mockReturnValue(new Promise<never>(() => {}))
    const { service, id } = await remote({ poll }, {
      config: { globalConcurrency: 1, defaultDeadlineMs: 50, pollBackoffMs: [10] },
    })
    const create = (idempotencyKey: string) => service.create({ draft: { model: video }, origin, source: 'byok', idempotencyKey })
    const queued = create('queued')
    await vi.advanceTimersByTimeAsync(20)
    const later = create('later')
    await vi.advanceTimersByTimeAsync(29)
    expect(poll).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    for (const taskId of [id, queued.id]) {
      expect(service.get(taskId)).toMatchObject({ status: 'failed', errorCode: 'HUA_TASK_DEADLINE_EXCEEDED', providerTaskId: 'remote' })
    }
    expect(poll.mock.calls.map(([, route]) => route.taskId)).toEqual([id, later.id])
    service.dispose()
  })

  it('honors the initial video poll hint and clips a longer follow-up hint to the deadline', async () => {
    const poll = vi.fn<NonNullable<ModelCaller['poll']>>().mockResolvedValue({ status: 'queued', providerTaskId: 'remote', retryAfterMs: 200 })
    const { service, id } = await remote({ poll }, {
      submit: async () => ({ status: 'running', providerTaskId: 'remote', retryAfterMs: 35 }),
    })
    expect(service.get(id)?.nextPollAt).toBe(1035)
    await vi.advanceTimersByTimeAsync(34)
    expect(poll).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(service.get(id)?.nextPollAt).toBe(1100)
    await vi.advanceTimersByTimeAsync(65)
    expect(poll).toHaveBeenCalledOnce()
    expect(service.get(id)).toMatchObject({ status: 'failed', errorCode: 'HUA_TASK_DEADLINE_EXCEEDED', providerTaskId: 'remote' })
  })

  it('backs off on transient polls, respects longer hints and imports the result on the original route', async () => {
    const poll = vi.fn<NonNullable<ModelCaller['poll']>>()
      .mockRejectedValueOnce(new GenerationError('transient', 'HUA_GEN_PROVIDER_RETRYABLE'))
      .mockResolvedValueOnce({ status: 'running', providerTaskId: 'remote', retryAfterMs: 30 })
      .mockResolvedValueOnce({ status: 'running', providerTaskId: 'remote' })
    const callFinished = vi.fn<NonNullable<GenTaskDependencies['callFinished']>>()
    const { service, id, jobs, submit, media, selectConnection, resolveRoute } = await remote({ poll }, { callFinished })
    poll.mockResolvedValueOnce({ status: 'succeeded', providerTaskId: 'remote', outputs: [{ mediaObjectId: media.id }] })
    expect(service.get(id)).toMatchObject({ status: 'running', nextPollAt: 1010 })
    for (const [advance, nextPollAt] of [[10, 1030], [20, 1060], [30, 1080]] as const) {
      await vi.advanceTimersByTimeAsync(advance)
      expect(service.get(id)).toMatchObject({ nextPollAt, statusVersion: 3 })
    }
    await vi.advanceTimersByTimeAsync(20)
    expect(service.get(id)).toMatchObject({ status: 'succeeded', resources: [{ mediaId: media.id }] })
    expect(service.get(id)?.nextPollAt).toBeUndefined()
    await expect(jobs[0]!.done).resolves.toMatchObject({ status: 'completed' })
    expect(selectConnection).toHaveBeenCalledOnce()
    expect(submit).toHaveBeenCalledOnce()
    expect(resolveRoute).toHaveBeenCalledTimes(5)
    for (const [connection, taskId, token] of resolveRoute.mock.calls) {
      expect([connection.id, taskId, token]).toEqual([connectionId, id, '1'])
    }
    for (const [, context] of poll.mock.calls) {
      expect(context).toMatchObject({ providerTaskId: 'remote', source: 'byok', connectionId, submissionToken: '1' })
    }
    expect(vi.getTimerCount()).toBe(0)
    expect(callFinished.mock.calls.map(([event]) => [event.operation, event.outcome, event.costRef])).toEqual([
      ['start', 'succeeded', undefined],
      ['poll', 'unknown', undefined],
      ['poll', 'succeeded', undefined],
      ['poll', 'succeeded', undefined],
      ['poll', 'succeeded', 1],
    ])
  })

  it('records an unmarked submission error as an unknown call without a cost estimate', async () => {
    const submit = vi.fn<GenTaskDependencies['submit']>()
      .mockRejectedValue(new GenerationError('Unsupported generation', 'HUA_GEN_UNSUPPORTED'))
    const callFinished = vi.fn<NonNullable<GenTaskDependencies['callFinished']>>()
    const { service, id } = await remote({}, { submit, callFinished })
    onTestFinished(() => { service.dispose() })
    expect(service.get(id)).toMatchObject({ status: 'unknown', errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN' })
    expect(callFinished).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      taskId: id, operation: 'start', outcome: 'unknown',
    }))
    expect(callFinished.mock.calls[0]?.[0]).not.toHaveProperty('costRef')
  })

  it.each([
    ['permanent error', () => Promise.reject(new GenerationError('Rejected poll', 'HUA_GEN_PROVIDER_FAILED'))],
    ['mismatched successful response', async (): Promise<ProviderPoll> => ({
      status: 'succeeded', providerTaskId: 'another-task', outputs: [], usage: { images: 9 },
    })],
  ] as const)('records a poll with a %s as failed without a cost estimate', async (_case, poll) => {
    const callFinished = vi.fn<NonNullable<GenTaskDependencies['callFinished']>>()
    const { service, id } = await remote({ poll }, { callFinished })
    onTestFinished(() => { service.dispose() })
    await vi.advanceTimersByTimeAsync(10)
    expect(service.get(id)).toMatchObject({ status: 'failed', errorCode: 'HUA_GEN_PROVIDER_FAILED', providerTaskId: 'remote' })
    const { origin: { initiator } } = agentInput('one')
    const estimate = { amount: 1, currency: 'USD', metrics: {} }
    const digest = genTasksPlugin.taskApprovalDigest({ model: video }, validate({ model: video }), estimate, 'byok')
    expect(() => service.retry(id, { approval: { initiator, estimate, digest } })).toThrow('HUA_TASK_STATE_CONFLICT')
    expect(callFinished.mock.calls.map(([event]) => [event.operation, event.outcome, event.metric, event.quantity, event.costRef])).toEqual([
      ['start', 'succeeded', 'call', 1, undefined],
      ['poll', 'failed', 'call', 1, undefined],
    ])
  })

  it('switches on a confirmed unaccepted response and pins poll and cancel to the accepted connection', async () => {
    const second = { ...videoBinding, upstream: 'Backup', id: ConnectionIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b009'), healthScore: 0.8 }
    const selections: string[] = []
    const selectConnection: GenTaskDependencies['selectConnection'] = request => {
      expect(request.source).toBe('byok')
      if (request.excludedConnectionIds?.includes(binding.id)) return second
      return binding
    }
    const routeIds: string[] = []
    const resolveRoute: GenTaskDependencies['resolveRoute'] = async (connection, taskId, submissionToken, signal) => {
      routeIds.push(String(connection.id))
      return { taskId, submissionToken, connectionId: connection.id, source: connection.source, format: connection.format,
        transport: { request: async () => new Response('{}') }, signal }
    }
    const submit = vi.fn<GenTaskDependencies['submit']>()
      .mockRejectedValueOnce(new RetryableSubmissionRejection('rejected before acceptance'))
      .mockResolvedValueOnce({ status: 'running', providerTaskId: 'remote' })
    const cancel = vi.fn<NonNullable<ModelCaller['cancel']>>().mockResolvedValue()
    const poll = vi.fn<NonNullable<ModelCaller['poll']>>().mockResolvedValue({ status: 'running', providerTaskId: 'remote' })
    const callFinished = vi.fn<NonNullable<GenTaskDependencies['callFinished']>>()
    const emit = vi.fn()
    const { service, id, env } = await remote({ cancel, poll }, {
      selectConnection, resolveRoute, submit, callFinished, emit,
      reportConnectionFailure: selection => { selections.push(String(selection.id)) },
      reportConnectionSuccess: selection => { selections.push(`success:${String(selection.id)}`) },
      listConnections: () => [binding, second],
    })
    expect(emit).toHaveBeenCalledWith('hua/task/updated', expect.objectContaining({
      status: 'submitting', connectionId: second.id, serviceName: 'Backup', attempt: 2,
    }), 'submitting')
    expect(service.get(id)).toMatchObject({ status: 'running', connectionId: second.id, serviceName: 'Backup', attempt: 2 })
    expect(selections).toEqual([String(binding.id), `success:${String(second.id)}`])
    expect(submit).toHaveBeenCalledTimes(2)
    expect(routeIds.slice(0, 2)).toEqual([String(binding.id), String(second.id)])
    expect(env.database.read(db => db.all('SELECT attempt,connection_id,state FROM gen_task_attempts ORDER BY attempt'))).toEqual([
      { attempt: 1, connection_id: binding.id, state: 'failed' },
      { attempt: 2, connection_id: second.id, state: 'running' },
    ])
    await vi.advanceTimersByTimeAsync(10)
    expect(poll).toHaveBeenCalledOnce()
    expect(poll.mock.calls[0]?.[1]).toMatchObject({ connectionId: second.id })
    await service.cancel(id)
    expect(cancel).toHaveBeenCalledOnce()
    expect(cancel.mock.calls[0]?.[1]).toMatchObject({ connectionId: second.id })
    expect(routeIds.slice(2).every(value => value === String(second.id))).toBe(true)
    expect(service.get(id)?.connectionId).toBe(second.id)
    expect(callFinished.mock.calls.map(([event]) => [event.operation, event.metric, event.outcome, event.connectionId])).toEqual([
      ['start', 'call', 'failed', binding.id], ['start', 'call', 'succeeded', second.id], ['poll', 'call', 'succeeded', second.id], ['cancel', 'call', 'succeeded', second.id],
    ])
    expect(callFinished.mock.calls.every(([event]) => event.taskId === id && event.latencyMs >= 0)).toBe(true)
    expect(callFinished.mock.calls.filter(([event]) => event.costRef !== undefined)).toHaveLength(0)
  })

  it.each([
    ['different source', { ...binding, source: 'cloud' as const }],
    ['different kind', { ...binding, kind: 'video' as const }],
    ['already excluded', binding],
  ] as const)('does not persist an invalid selector result (%s)', async (_name, selected) => {
    const { deps, env } = await fixture()
    const releaseConnection = vi.fn<GenTaskDependencies['releaseConnection']>()
    const selections = vi.fn<GenTaskDependencies['selectConnection']>(request => {
      return request.excludedConnectionIds?.length ? selected : binding
    })
    const submit = vi.fn<GenTaskDependencies['submit']>()
      .mockRejectedValue(new RetryableSubmissionRejection('rejected before acceptance'))
    const service = new GenTasksService({ ...deps, selectConnection: selections, submit, releaseConnection, now: () => 1_000 })
    const { id } = service.create({ draft: { model }, origin, source: 'byok', idempotencyKey: 'invalid-candidate' })
    await vi.waitFor(() => { expect(selections).toHaveBeenCalledTimes(2) })
    expect(submit).toHaveBeenCalledOnce()
    expect(service.get(id)).toMatchObject({ status: 'failed', errorCode: 'HUA_TASK_ROUTE_UNAVAILABLE' })
    expect(env.database.read(db => db.all('SELECT attempt,connection_id,state FROM gen_task_attempts WHERE task_id=? ORDER BY attempt', [id])))
      .toEqual([{ attempt: 1, connection_id: binding.id, state: 'failed' }])
    expect(releaseConnection).toHaveBeenCalledWith(selected)
    service.dispose()
  })

  it('settles a confirmed rejection at the deadline without penalizing the unused next connection', async () => {
    const { deps, env } = await fixture()
    const second = { ...binding, id: newConnectionId() }
    let now = 1_000
    let selections = 0
    const releaseConnection = vi.fn<GenTaskDependencies['releaseConnection']>()
    const reportConnectionFailure = vi.fn<GenTaskDependencies['reportConnectionFailure']>()
    const selectConnection: GenTaskDependencies['selectConnection'] = () => {
      selections++
      if (selections === 2) now = 1_010
      return selections === 1 ? binding : second
    }
    const submit = vi.fn<GenTaskDependencies['submit']>().mockRejectedValue(
      new RetryableSubmissionRejection('rejected before acceptance'),
    )
    const service = new GenTasksService({ ...deps, config: { defaultDeadlineMs: 10 }, now: () => now,
      selectConnection, submit, releaseConnection, reportConnectionFailure })
    const { id } = service.create({ draft: { model }, origin, source: 'byok', idempotencyKey: 'rejected-at-deadline' })
    await vi.waitFor(() => { expect(service.get(id)?.status).toBe('failed') })
    expect(service.get(id)).toMatchObject({ errorCode: 'HUA_TASK_DEADLINE_EXCEEDED' })
    expect(reportConnectionFailure).toHaveBeenCalledOnce()
    expect(releaseConnection).toHaveBeenCalledWith(second)
    expect(env.database.read(db => db.all('SELECT state FROM gen_task_attempts WHERE task_id=? ORDER BY attempt', [id])))
      .toEqual([{ state: 'failed' }])
    service.dispose()
  })

  it('switches after route resolution fails before sending', async () => {
    const second = { ...videoBinding, id: ConnectionIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b009') }
    const selectConnection: GenTaskDependencies['selectConnection'] = request =>
      request.excludedConnectionIds?.includes(binding.id) ? second : binding
    let routeCount = 0
    const resolveRoute: GenTaskDependencies['resolveRoute'] = async (connection, taskId, submissionToken, signal) => {
      routeCount++
      if (routeCount === 1) throw new GenerationError('Connection unavailable before send', 'HUA_GEN_CONNECTION_MISSING')
      return { taskId, submissionToken, connectionId: connection.id, source: connection.source, format: connection.format,
        transport: { request: async () => new Response('{}') }, signal }
    }
    const submit = vi.fn<GenTaskDependencies['submit']>().mockResolvedValue({ status: 'running', providerTaskId: 'remote' })
    const { service, id } = await remote({}, {
      selectConnection, resolveRoute, submit, listConnections: () => [binding, second],
      reportConnectionFailure: () => {},
    })
    expect(service.get(id)).toMatchObject({ status: 'running', connectionId: second.id, attempt: 2 })
    expect(routeCount).toBe(2)
    expect(submit).toHaveBeenCalledOnce()
  })

  it.each([
    new Error('connection lost after send'),
    new GenerationError('request timed out', 'HUA_GEN_PROVIDER_RETRYABLE'),
  ])('keeps an ambiguous sent submission unknown without trying another connection (%s)', async error => {
    const second = { ...videoBinding, id: ConnectionIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b009') }
    const selectConnection = vi.fn<GenTaskDependencies['selectConnection']>(() => binding)
    const submit = vi.fn<GenTaskDependencies['submit']>().mockRejectedValue(error)
    const { service, id } = await remote({}, {
      selectConnection, submit,
      listConnections: () => [binding, second],
    })
    expect(service.get(id)).toMatchObject({ status: 'unknown', errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN', connectionId: binding.id })
    expect(() => service.retry(id)).toThrow('HUA_TASK_STATE_CONFLICT')
    expect(selectConnection).toHaveBeenCalledOnce()
    expect(submit).toHaveBeenCalledOnce()
  })

  it('expires a blocked poll, ignores late success and resets the deadline on explicit retry', async () => {
    const pending = Promise.withResolvers<ProviderPoll>()
    const poll = vi.fn<NonNullable<ModelCaller['poll']>>().mockReturnValueOnce(pending.promise)
      .mockRejectedValueOnce(new GenerationError('permanent', 'HUA_GEN_PROVIDER_FAILED'))
    const { service, id, submit, media } = await remote({ poll })
    await vi.advanceTimersByTimeAsync(100)
    expect(service.get(id)).toMatchObject({ status: 'failed', providerTaskId: 'remote', errorCode: 'HUA_TASK_DEADLINE_EXCEEDED' })
    expect(poll.mock.calls[0]?.[1].signal?.aborted).toBe(true)
    expect(service.retry(id).deadlineAt).toBe(1200)
    pending.resolve({ status: 'succeeded', providerTaskId: 'remote', outputs: [{ mediaObjectId: media.id }] })
    await vi.advanceTimersByTimeAsync(10)
    expect(service.get(id)).toMatchObject({ status: 'failed', attempt: 2, errorCode: 'HUA_GEN_PROVIDER_FAILED', resources: [] })
    expect(submit).toHaveBeenCalledTimes(2)
  })

  it('waits for remote cancellation confirmation and ignores the in-flight poll after acknowledgement', async () => {
    const confirmation = Promise.withResolvers<undefined>()
    const pending = Promise.withResolvers<ProviderPoll>()
    const cancel = vi.fn<NonNullable<ModelCaller['cancel']>>().mockReturnValue(confirmation.promise)
    const { service, id, jobs, selectConnection, env } = await remote({ cancel, poll: () => pending.promise })
    await vi.advanceTimersByTimeAsync(10)
    jobs[0]!.cancel()
    jobs[0]!.cancel()
    await vi.advanceTimersByTimeAsync(0)
    expect(cancel).toHaveBeenCalledOnce()
    expect(cancel.mock.calls[0]?.[1]).toMatchObject({ connectionId, providerTaskId: 'remote', submissionToken: '1' })
    expect(selectConnection).toHaveBeenCalledOnce()
    expect(service.get(id)?.status).toBe('running')
    confirmation.resolve(undefined)
    await expect(jobs[0]!.done).resolves.toMatchObject({ status: 'killed' })
    pending.resolve({ status: 'failed', providerTaskId: 'remote' })
    await vi.advanceTimersByTimeAsync(100)
    expect(service.get(id)).toMatchObject({ status: 'cancelled', providerTaskId: 'remote' })
    expect(service.get(id)?.errorDetail).toBeUndefined()
    expect(env.database.read(db => db.all('SELECT * FROM gen_task_deliveries'))).toHaveLength(1)
  })

  it('keeps the completed result when a cancellation has not yet been acknowledged', async () => {
    const pending = Promise.withResolvers<undefined>()
    const poll = vi.fn<NonNullable<ModelCaller['poll']>>()
    const { service, id, media, jobs } = await remote({ cancel: () => pending.promise, poll })
    poll.mockResolvedValueOnce({ status: 'succeeded', providerTaskId: 'remote', outputs: [{ mediaObjectId: media.id }] })
    const cancellation = expect(service.cancel(id)).rejects.toThrow('HUA_TASK_STATE_CONFLICT')
    await vi.advanceTimersByTimeAsync(10)
    await cancellation
    pending.resolve(undefined)
    await expect(jobs[0]!.done).resolves.toMatchObject({ status: 'completed' })
    expect(service.get(id)?.status).toBe('succeeded')
  })

  it.each([
    { source: 'cloud' as const, baseUrl: 'https://fake.invalid' },
    { source: 'byok' as const, baseUrl: 'https://other.invalid' },
  ])('rejects poll route drift to $source at $baseUrl before contacting the provider', async ({ source, baseUrl }) => {
    const poll = vi.fn()
    const { service, id, resolveRoute, selectConnection } = await remote({ poll })
    resolveRoute.mockImplementationOnce(async (connection, taskId, submissionToken, signal) => ({
      connectionId: connection.id, source, baseUrl, format: connection.format, taskId, submissionToken, signal,
      transport: { request: vi.fn() },
    }))
    await vi.advanceTimersByTimeAsync(10)
    expect(service.get(id)).toMatchObject({ status: 'failed', errorCode: 'HUA_TASK_ROUTE_UNAVAILABLE' })
    expect(poll).not.toHaveBeenCalled()
    expect(selectConnection).toHaveBeenCalledOnce()
  })

  it('reports unknown without replay when SQLite rejects an accepted submission', async () => {
    const { env, deps } = await fixture()
    env.database.transaction(db => {
      db.exec("CREATE TRIGGER reject_receipt BEFORE UPDATE ON gen_tasks WHEN NEW.status='running' BEGIN SELECT RAISE(ABORT,'reject'); END")
    })
    const warning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
    try {
      const submit = vi.fn(async () => ({ status: 'running' as const, providerTaskId: 'accepted' }))
      const { service, jobs } = withJobs({ ...deps, submit })
      const input = agentInput('one')
      const { id } = service.create(input)
      service.attachJob(id, input.origin.initiator.sessionId)
      await expect(jobs[0]!.done).resolves.toMatchObject({ status: 'failed', detail: 'HUA_TASK_SUBMISSION_UNKNOWN' })
      expect(service.get(id)?.status).toBe('unknown')
      expect(submit).toHaveBeenCalledOnce()
      expect(warning).toHaveBeenCalledOnce()
      service.dispose()
    } finally {
      warning.mockRestore()
    }
  })

  it('stops a local video poll without resolving another route when the caller lacks cancel', async () => {
    const poll = vi.fn<NonNullable<ModelCaller['poll']>>((_task, { signal }) => new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => { reject(new Error('Poll aborted')) }, { once: true })
    }))
    const callFinished = vi.fn<NonNullable<GenTaskDependencies['callFinished']>>()
    const { service, id, resolveRoute, jobs, env } = await remote({ poll }, { callFinished })
    await vi.advanceTimersByTimeAsync(10)
    await service.cancel(id)
    await expect(jobs[0]!.done).resolves.toMatchObject({ status: 'killed' })
    expect(poll.mock.calls[0]?.[1].signal?.aborted).toBe(true)
    expect(resolveRoute).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(100)
    expect(poll).toHaveBeenCalledOnce()
    expect(callFinished.mock.calls.map(([event]) => [event.operation, event.outcome, event.costRef])).toEqual([
      ['start', 'succeeded', undefined],
      ['poll', 'cancelled', undefined],
    ])
    const cancelled = service.get(id)
    expect(cancelled).toMatchObject({
      status: 'cancelled', providerTaskId: 'remote', errorCode: 'HUA_TASK_CANCELLED',
    })
    expect(cancelled?.errorDetail).toContain('可能仍会计费')
    expect(cancelled?.nextPollAt).toBeUndefined()
    expect(env.database.read(db => db.all('SELECT * FROM gen_task_deliveries'))).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('removes a waiting poll when the provider only allows cancellation before generation starts', async () => {
    const cancel = vi.fn<NonNullable<ModelCaller['cancel']>>().mockRejectedValue(new GenerationError('not queued', 'HUA_GEN_UNSUPPORTED'))
    const poll = vi.fn<NonNullable<ModelCaller['poll']>>().mockReturnValue(new Promise<never>(() => {}))
    const { service, id } = await remote({ cancel, poll }, {
      config: { globalConcurrency: 1, pollBackoffMs: [10] },
    })
    const waiting = service.create({ draft: { model: video }, origin, source: 'byok', idempotencyKey: 'waiting' })
    await vi.advanceTimersByTimeAsync(10)
    await service.cancel(waiting.id)
    expect(cancel).toHaveBeenCalledWith(expect.objectContaining({ mode: 'async' }), expect.objectContaining({ taskId: waiting.id }))
    const cancelled = service.get(waiting.id)
    expect(cancelled?.status).toBe('cancelled')
    expect(cancelled?.errorDetail).toContain('可能仍会计费')
    cancel.mockResolvedValue(undefined)
    await service.cancel(id)
    await vi.advanceTimersByTimeAsync(100)
    expect(poll).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('continues polling when remote cancellation cannot be confirmed', async () => {
    const caller: Partial<ModelCaller> = {
      cancel: () => Promise.reject(new Error('unconfirmed')),
      poll: async () => ({ status: 'failed', providerTaskId: 'remote', errorCode: 'HUA_GEN_UNSUPPORTED' }),
    }
    const { service, id, jobs, updateProgress } = await remote(caller)
    jobs[0]!.cancel()
    await vi.advanceTimersByTimeAsync(0)
    expect(updateProgress).toHaveBeenCalledWith('Cancellation unconfirmed')
    await expect(service.cancel(id)).rejects.toThrow('HUA_TASK_CANCEL_UNCONFIRMED')
    expect(service.get(id)?.status).toBe('running')
    await vi.advanceTimersByTimeAsync(10)
    expect(service.get(id)).toMatchObject({ status: 'failed', errorCode: 'HUA_GEN_UNSUPPORTED' })
  })

  it('cancels while resolving the route before sending', async () => {
    const gate = Promise.withResolvers<ConnectionRoute>()
    const { service, id, submit } = await remote({}, { resolveRoute: () => gate.promise })
    await service.cancel(id)
    gate.reject(new Error('late'))
    await vi.advanceTimersByTimeAsync(100)
    expect(service.get(id)?.status).toBe('cancelled')
    expect(submit).not.toHaveBeenCalled()
  })

  it('rechecks the submission block after resolving a route and releases the unused selection', async () => {
    const gate = Promise.withResolvers<undefined>()
    const releaseConnection = vi.fn<GenTaskDependencies['releaseConnection']>()
    const { service, id, submit, env } = await remote({}, {
      releaseConnection,
      async resolveRoute(connection, taskId, submissionToken, signal) {
        await gate.promise
        return { taskId, submissionToken, connectionId: connection.id, source: connection.source, format: connection.format,
          transport: { request: async () => new Response('{}') }, signal }
      },
    })
    env.database.transaction(db => { service.blockSubmission(db, 'agent') })
    gate.resolve(undefined)
    await vi.advanceTimersByTimeAsync(0)
    expect(service.get(id)?.status).toBe('cancelled')
    expect(releaseConnection).toHaveBeenCalledExactlyOnceWith(videoBinding)
    expect(submit).not.toHaveBeenCalled()
  })

  it('retains the late charge on the original attempt without interrupting an explicit retry', async () => {
    const first = Promise.withResolvers<ProviderStart>()
    const second = Promise.withResolvers<ProviderStart>()
    const submit = vi.fn<GenTaskDependencies['submit']>().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const { service, id, env } = await remote({}, { submit })
    await vi.advanceTimersByTimeAsync(100)
    service.retry(id, { confirmUnknown: true })
    await vi.advanceTimersByTimeAsync(0)
    env.database.transaction(db => {
      db.exec(`CREATE TRIGGER fail_receipt BEFORE INSERT ON gen_task_pending_charges
        BEGIN SELECT RAISE(ABORT, 'unavailable'); END`)
    })
    first.resolve({ status: 'succeeded', usage: { actualAmount: 2 } })
    await vi.advanceTimersByTimeAsync(0)
    expect(env.database.read(db => genTasksPlugin.readPendingCharges(db))).toMatchObject([{
      callRef: `generation:${id}:1:charge`, costRef: 2,
    }])
    expect(service.get(id)).toMatchObject({ status: 'submitting', attempt: 2 })
    second.resolve({ status: 'running', providerTaskId: 'second' })
    await vi.advanceTimersByTimeAsync(0)
    expect(service.get(id)).toMatchObject({ status: 'running', attempt: 2, providerTaskId: 'second' })
    service.dispose()
  })

  it.each([false, true])('超时结果仍未知，确认重试不能越过停止请求 stopped=%s', async stopped => {
    const { service, id } = await remote({}, { submit: () => new Promise<never>(() => {}) })
    if (stopped) await expect(service.cancel(id)).rejects.toThrow('HUA_TASK_STATE_CONFLICT')
    await vi.advanceTimersByTimeAsync(100)
    expect(service.get(id)?.status).toBe('unknown')
    expect(() => service.retry(id)).toThrow('HUA_TASK_STATE_CONFLICT')
    if (stopped) expect(() => service.retry(id, { confirmUnknown: true })).toThrow('HUA_TASK_CANCELLED')
    else service.retry(id, { confirmUnknown: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(service.get(id)?.attempt).toBe(stopped ? 1 : 2)
    service.dispose()
  })

  it.each(['queued', 'retry', 'fallback'] as const)('重启或换线前沿任务依赖检查已停止的间接上游 %s', async stage => {
    const submit = vi.fn<GenTaskDependencies['submit']>()
    const { service: initial, deps, media } = await fixture(submit)
    initial.dispose()
    const service = new GenTasksService({ ...deps, createToken: () => uuidv7() })
    const input = { draft: { model }, origin, source: 'byok' as const }
    const success = { status: 'succeeded', outputs: [{ mediaObjectId: media.id }] } as const
    submit.mockResolvedValue(success)
    const a = service.create({ ...input, idempotencyKey: 'a' })
    await vi.waitFor(() => { expect(service.get(a.id)?.status).toBe('succeeded') })
    const b = service.create({ ...input, idempotencyKey: 'b', upstreamTaskIds: [a.id] })
    await vi.waitFor(() => { expect(service.get(b.id)?.status).toBe('succeeded') })
    const pending = Promise.withResolvers<ProviderStart>()
    if (stage === 'retry') submit.mockRejectedValueOnce(new GenerationError(
      'rejected', 'HUA_GEN_PROVIDER_FAILED', { submissionRejected: true },
    ))
    if (stage === 'fallback') submit.mockReturnValueOnce(pending.promise)
    const c = service.create({ ...input, idempotencyKey: 'c', upstreamTaskIds: [b.id] })
    if (stage === 'retry') await vi.waitFor(() => { expect(service.get(c.id)?.status).toBe('failed') })
    if (stage === 'fallback') await vi.waitFor(() => { expect(submit).toHaveBeenCalledTimes(3) })
    const stop = service.cancel(a.id)
    if (stage === 'queued') service.dispose()
    await expect(stop).rejects.toThrow('HUA_TASK_STATE_CONFLICT')
    if (stage === 'fallback') {
      pending.reject(new RetryableSubmissionRejection('rejected'))
      await vi.waitFor(() => { expect(service.get(c.id)?.status).toBe('cancelled') })
    }
    service.dispose()
    const recovered = new GenTasksService(deps)
    try {
      if (stage === 'retry') expect(() => recovered.retry(c.id)).toThrow('HUA_TASK_CANCELLED')
      else await vi.waitFor(() => { expect(recovered.get(c.id)?.status).toBe('cancelled') })
      expect(recovered.get(a.id)?.status).toBe('succeeded')
      expect(recovered.get(b.id)?.status).toBe('succeeded')
      expect(submit).toHaveBeenCalledTimes(stage === 'queued' ? 2 : 3)
    } finally { recovered.dispose() }
  })

  it('stops scheduled polls on disposal without recording a remote cancellation', async () => {
    const poll = vi.fn()
    const { service, id, jobs } = await remote({ poll })
    service.dispose()
    await vi.advanceTimersByTimeAsync(100)
    expect(poll).not.toHaveBeenCalled()
    expect(service.get(id)?.status).toBe('running')
    await expect(jobs[0]!.done).resolves.toMatchObject({ status: 'failed' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels during result import and discards a late import after the remote task finished', async () => {
    const pending = Promise.withResolvers<Awaited<ReturnType<GenTaskDependencies['mediaStore']['importUrl']>>>()
    const { service, id, jobs, media, store } = await remote({
      poll: async () => ({ status: 'succeeded', providerTaskId: 'remote', outputs: [{ url: 'https://fake.invalid/image' }] }),
    })
    const download = vi.spyOn(store, 'importUrl').mockReturnValue(pending.promise)
    await vi.advanceTimersByTimeAsync(10)
    expect(service.get(id)?.status).toBe('downloading')
    jobs[0]!.cancel()
    await expect(jobs[0]!.done).resolves.toMatchObject({ status: 'killed' })
    expect(download.mock.calls[0]?.[1].signal?.aborted).toBe(true)
    pending.resolve(media)
    await vi.advanceTimersByTimeAsync(100)
    expect(service.get(id)).toMatchObject({ status: 'cancelled', resources: [] })
  })

  it('cleans up an unfinished video download in MED without cancelling a completed provider task', async () => {
    const cancel = vi.fn<NonNullable<ModelCaller['cancel']>>()
    const { service, id, store, env } = await remote({
      cancel,
      poll: async () => ({ status: 'succeeded', providerTaskId: 'remote', outputs: [{ url: 'https://fake.invalid/video' }] }),
    })
    const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array([1])) } })
    vi.spyOn(store, 'importUrl').mockImplementation((_url, options) => store.importStream(stream, options))
    await vi.advanceTimersByTimeAsync(10)
    vi.useRealTimers()
    const folder = join(env.home, 'tmp', 'media-imports')
    await vi.waitFor(async () => { expect(await readdir(folder)).toHaveLength(1) })
    await service.cancel(id)
    await vi.waitFor(async () => { expect(await readdir(folder)).toEqual([]) })
    expect(cancel).not.toHaveBeenCalled()
    expect(service.get(id)).toMatchObject({ status: 'cancelled', errorCode: 'HUA_TASK_CANCELLED', resources: [] })
    expect(env.database.read(db => db.get('SELECT provider_result_json FROM gen_tasks WHERE id=?', [id])?.provider_result_json)).toBeNull()
  })

  it('backs off download errors and only retries the persisted URL after exhaustion', async () => {
    const { service, id, submit, media, store } = await remote({
      poll: async () => ({ status: 'succeeded', providerTaskId: 'remote', outputs: [{ url: 'https://fake.invalid/image' }] }),
    })
    const download = vi.spyOn(store, 'importUrl').mockRejectedValue(new Error('interrupted'))
    await vi.advanceTimersByTimeAsync(60)
    expect(download).toHaveBeenCalledTimes(4)
    expect(service.get(id)).toMatchObject({ status: 'failed', errorCode: 'HUA_TASK_DOWNLOAD_FAILED' })
    download.mockResolvedValue(media)
    service.retry(id)
    await vi.advanceTimersByTimeAsync(0)
    expect(service.get(id)).toMatchObject({ status: 'succeeded', attempt: 1 })
    expect(submit).toHaveBeenCalledOnce()
  })

  it('stops download retries when the signed URL expires', async () => {
    const { service, id, store } = await remote({
      poll: async () => ({ status: 'succeeded', providerTaskId: 'remote', outputs: [{ url: 'https://fake.invalid/image', expiresAt: 1015 }] }),
    })
    const download = vi.spyOn(store, 'importUrl').mockRejectedValue(new Error('interrupted'))
    await vi.advanceTimersByTimeAsync(15)
    expect(download).toHaveBeenCalledOnce()
    expect(service.get(id)).toMatchObject({ status: 'failed', errorCode: 'HUA_TASK_RESULT_EXPIRED' })
  })

  it('aborts an in-flight resume when the persisted URL expires without repeating generation', async () => {
    const output = { url: 'https://fake.invalid/video', expiresAt: 1025 }
    const { service, id, store, submit, env } = await remote({
      poll: async () => ({ status: 'succeeded', providerTaskId: 'remote', outputs: [output] }),
    })
    const download = vi.spyOn(store, 'importUrl').mockRejectedValueOnce(new Error('interrupted'))
      .mockImplementationOnce((_url, { signal }) => new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
      }))
    const persisted = () => env.database.read(db => db.get('SELECT provider_result_json FROM gen_tasks WHERE id=?', [id])?.provider_result_json)
    await vi.advanceTimersByTimeAsync(20)
    expect(service.get(id)?.status).toBe('downloading')
    expect(persisted()).toBe(JSON.stringify([output]))
    expect(download.mock.calls.map(([url]) => url)).toEqual([output.url, output.url])
    await vi.advanceTimersByTimeAsync(5)
    expect(download.mock.calls[1]?.[1].signal?.aborted).toBe(true)
    expect(service.get(id)).toMatchObject({ status: 'failed', errorCode: 'HUA_TASK_RESULT_EXPIRED', attempt: 1, resources: [] })
    expect(persisted()).toBeNull()
    expect(submit).toHaveBeenCalledOnce()
  })

  it('stages inline image results through MED before persisting the download record', async () => {
    const bytes = await sharp({ create: { width: 3, height: 3, channels: 3, background: 'blue' } }).png().toBuffer()
    const { service, env } = await fixture(async () => ({ status: 'succeeded', outputs: [{ url: '  data:image/png;base64,' + bytes.toString('base64') }] }))
    env.database.transaction(db => {
      db.exec("CREATE TRIGGER no_inline BEFORE UPDATE ON gen_tasks WHEN NEW.provider_result_json LIKE '%base64%' BEGIN SELECT RAISE(ABORT,'inline'); END")
    })
    const { id } = service.create({ draft: { model }, origin, source: 'byok', idempotencyKey: 'inline' })
    await vi.waitFor(() => { expect(service.get(id)?.status).toBe('succeeded') })
    expect(service.get(id)?.resources).toHaveLength(1)
  })

  it.each([3, 5, 7])('upgrades v%i twice without guessing cloud bindings or backing up tasks', async version => {
    const env = await createTestEnvironment()
    cleanup = () => env.cleanup()
    env.database.registerMigrations('gen_tasks', GEN_TASK_MIGRATIONS.slice(0, version))
    env.database.transaction(db => {
      for (const source of ['byok', 'cloud']) {
        db.run(`INSERT INTO gen_tasks(id, origin_json, idempotency_key, model_key, draft_json, config_json,
          connection_source, connection_id, status, attempt, deadline_at, cost_estimate_json, created_at, updated_at)
          VALUES(?,?,?,?,?,'{}',?,?,'queued',0,60000,'{}',1,1)`,
        [newGenTaskId(), JSON.stringify(origin), source, model, JSON.stringify({ model }), source, connectionId])
      }
    })
    env.database.close()
    for (let i = 0; i < 2; i++) {
      const db = reopen(env.databasePath, env.home)
      try {
        db.registerMigrations('gen_tasks', GEN_TASK_MIGRATIONS)
        expect(db.read(session => session.all(`SELECT connection_source, connection_id, cloud_account_id,
          cloud_environment, cloud_inputs_json, cloud_cancel_requested_at, provider_failure_confirmed FROM gen_tasks ORDER BY connection_source`)))
          .toEqual(['byok', 'cloud'].map(source => ({
            connection_source: source, connection_id: connectionId, cloud_account_id: null,
            cloud_environment: null, cloud_inputs_json: null, cloud_cancel_requested_at: null, provider_failure_confirmed: 0,
          })))
        expect(db.read(session => session.all('SELECT * FROM cloud_outbox'))).toHaveLength(0)
      } finally { db.close() }
    }
  })

  it('applies migrations, reopens the database, and imports synchronous output with an atomic resource reference', async () => {
    const { env, media, service } = await fixture(async () => ({ status: 'succeeded', outputs: [{ mediaObjectId: media.id }] }))
    const task = service.create({ draft: { model }, origin, source: 'byok', idempotencyKey: 'sync' })
    await vi.waitFor(() => { expect(service.get(task.id)?.status).toBe('succeeded') })
    expect(env.database.read(db => db.all('SELECT * FROM gen_task_attempts'))).toHaveLength(1)
    expect(env.database.read(db => db.all('SELECT * FROM gen_task_resources'))).toHaveLength(1)
    expect(env.database.read(db => db.all("SELECT * FROM media_runtime_refs WHERE owner_kind='task'"))).toHaveLength(1)
    expect(service.get(task.id)?.resources[0]?.mediaId).toBe(media.id)
    env.database.close()
    const reopened = reopen(env.databasePath, env.home)
    try {
      reopened.registerMigrations('media', MEDIA_MIGRATIONS)
      reopened.registerMigrations('gen_tasks', GEN_TASK_MIGRATIONS)
      expect(reopened.read(db => db.get('SELECT status FROM gen_tasks WHERE id=?', [task.id])?.status)).toBe('succeeded')
    } finally { reopened.close() }
  })

  it.each([
    ['account', 'running'], ['environment', 'running'],
    ['account', 'submitting'], ['environment', 'submitting'],
  ])('after switching %s, resumes a %s cloud task only with its original identity and key', async (change, status) => {
    const { env, store, deps, service } = await fixture(undefined, false)
    service.dispose()
    const ctx = new Context()
    vi.stubEnv('HUA_MODEL_MODE', 'real')
    onTestFinished(() => { vi.unstubAllEnvs() })
    const gatewayBaseUrl = 'https://gateway.example.test'
    const identity = { accountId: 'original', environment: 'https://api.example.test', userId: 'user' }
    const send = vi.fn(async () => Response.json({}))
    const account = createFakeCloudAccess(send)
    account.bind(identity)
    const registry = new FakeConnectionsService()
    const pinnedId = newConnectionId()
    const registration = registry.registerCloudConnection({ id: pinnedId, kind: 'image', gatewayBaseUrl, models: [model] })
    const select = vi.spyOn(registry, 'select')
    const credentials = vi.fn()
    const remote = uuidv7()
    const submit = vi.fn<GenTaskDependencies['submit']>(async () => ({ status: 'running', providerTaskId: remote }))
    const caller: genTasksPlugin.TaskCaller = {
      format: 'hua-cloud', key: '*', start: vi.fn(),
      async queryByToken(_task, route) {
        await route.transport.request(`${gatewayBaseUrl}/v1/media/tasks/by-key/${route.submissionToken}`)
        return { status: 'cancelled', providerTaskId: remote }
      },
      async poll(_task, route) {
        await route.transport.request(`${gatewayBaseUrl}/v1/media/tasks/${route.providerTaskId}`)
        return { status: 'cancelled', providerTaskId: remote }
      },
    }
    let signedIn!: () => void
    let phase = 'signed-in'
    const guard = createFakeRestartGuard()
    ctx.provide('restartGuard', guard)
    ctx.provide('huaAccount', {
      gatewayBaseUrl, state: () => ({ phase }), current: () => account.current(),
      request: account.request.bind(account),
      watch: (signal: AbortSignal) => new ReadableStream({
        start(controller) {
          signedIn = () => {
            controller.enqueue({ phase: 'signed-in', accountId: identity.accountId, user: null, tier: null, login: null, error: null })
          }
          signal.addEventListener('abort', () => { controller.close() }, { once: true })
        },
      }),
    })
    ctx.provide('huaDb', env.database)
    ctx.provide('mediaStore', store)
    ctx.provide('jobs', { start: deps.startJob })
    ctx.provide('connections', registry)
    ctx.provide('credentials', { resolve: credentials })
    ctx.provide('generation', {
      validate, estimate: deps.estimate, submit, callers: { resolve: () => caller },
      listModels: () => [{ key: model, kind: 'image' }],
    })
    try {
      await ctx.plugin(generationRoute)
      const first = ctx.plugin(genTasksPlugin)
      await first
      const input = { draft: { model }, origin, source: 'cloud' as const, idempotencyKey: 'person' }
      const task = ctx.genTasks.create(input)
      const blocker = [{ kind: 'generation', count: 1, until: task.deadlineAt }]
      expect(guard.inspect()).toEqual(blocker)
      phase = 'offline'
      account.goOffline()
      expect(guard.inspect()).toEqual(blocker)
      account.clear()
      expect(guard.inspect()).toEqual(blocker)
      phase = 'signed-out'
      expect(guard.inspect()).toEqual([])
      phase = 'signed-in'
      account.bind(identity)
      const stored = () => env.database.read(db => db.get('SELECT * FROM gen_tasks WHERE id=?', [task.id]))
      expect(stored()).toMatchObject({
        status: 'queued', connection_id: pinnedId,
        cloud_account_id: identity.accountId, cloud_environment: identity.environment,
      })
      await vi.waitFor(() => { expect(ctx.genTasks.get(task.id)?.status).toBe('running') })
      const token = String(stored()?.submission_token)
      expect(isUuidV7(token)).toBe(true)
      await first.dispose()
      expect(guard.inspect()).toEqual([])
      registry.setSourceFor('image', 'byok')
      registration.updateModels([])
      account.bind(change === 'account' ? { ...identity, accountId: 'other' } : { ...identity, environment: 'https://other.test' })
      env.database.transaction(db => {
        if (status === 'submitting') {
          db.run("UPDATE gen_tasks SET status='submitting',provider_task_id=NULL WHERE id=?", [task.id])
          db.run("UPDATE gen_task_attempts SET state='submitting' WHERE task_id=?", [task.id])
        } else db.run('UPDATE gen_tasks SET next_poll_at=0 WHERE id=?', [task.id])
      })
      await ctx.plugin(genTasksPlugin)
      await new Promise(resolve => setImmediate(resolve))
      expect(ctx.genTasks.get(task.id)?.status).toBe(status)
      expect(guard.inspect()).toEqual([])
      expect(send).not.toHaveBeenCalled()
      account.bind(identity)
      expect(guard.inspect()).toEqual(blocker)
      signedIn()
      await vi.waitFor(() => { expect(ctx.genTasks.get(task.id)?.status).toBe('cancelled') })
      expect(send).toHaveBeenCalledExactlyOnceWith(status === 'submitting'
        ? { name: 'getMediaTaskByKey', clientTaskId: token }
        : { name: 'getMediaTask', taskId: remote }, expect.any(AbortSignal))
      expect(select).toHaveBeenCalledOnce()
      expect(submit).toHaveBeenCalledOnce()
      expect(credentials).not.toHaveBeenCalled()
    } finally { await ctx.fiber.dispose() }
  })

  it('checks person-initiated generation and composition before dispatch and across every stored status', async () => {
    const { env, store, deps, service } = await fixture(undefined, false)
    service.dispose()
    const ctx = new Context()
    const guard = createFakeRestartGuard()
    ctx.provide('restartGuard', guard)
    ctx.provide('huaDb', env.database)
    ctx.provide('mediaStore', store)
    ctx.provide('jobs', { start: deps.startJob })
    ctx.provide('generation', { validate, estimate: deps.estimate })
    ctx.provide('generationRouteResolver', { resolve: deps.resolveRoute })
    ctx.provide('connections', new FakeConnectionsService())
    try {
      await ctx.plugin(genTasksPlugin)
      expect(guard.inspect()).toEqual([])
      const task = ctx.genTasks.create({ draft: { model }, origin, source: 'byok', idempotencyKey: 'canvas' })
      const generation = { kind: 'generation', count: 1, until: task.deadlineAt }
      expect(guard.inspect()).toEqual([generation])
      for (const status of ['submitting', 'running', 'downloading', 'succeeded', 'failed', 'cancelled', 'unknown']) {
        env.database.transaction(db => db.run('UPDATE gen_tasks SET status=?', [status]))
        expect(guard.inspect(), status).toEqual(['submitting', 'running', 'downloading'].includes(status) ? [generation] : [])
      }
      for (const key of ['one', 'two']) {
        ctx.localTasks.enqueue({
          projectId: newProjectId(), kind: 'compose', initiator: { author: 'person' }, idempotencyKey: key, inputDigest: key,
        }, () => {})
      }
      const compose = { kind: 'compose', count: 2 }
      expect(guard.inspect()).toEqual([compose])
      for (const status of ['running', 'succeeded', 'failed', 'cancelled']) {
        env.database.transaction(db => db.run('UPDATE local_tasks SET status=?', [status]))
        expect(guard.inspect(), status).toEqual(status === 'running' ? [compose] : [])
      }
      env.database.transaction(db => { db.exec("UPDATE local_tasks SET status='running'; ALTER TABLE gen_tasks RENAME TO unavailable") })
      expect(guard.inspect()).toEqual(expect.arrayContaining([compose, { kind: 'unknown', count: 1 }]))
      env.database.transaction(db => { db.exec('ALTER TABLE unavailable RENAME TO gen_tasks') })
    } finally { await ctx.fiber.dispose() }
    expect(guard.inspect()).toEqual([])
  })

  it('installs and disposes the Host plugin while preserving applied migrations', async () => {
    const { env, store, deps } = await fixture(undefined, false)
    const context = new Context()
    context.provide('huaDb', env.database)
    const binding = { ...deps.selectConnection({ kind: 'image', model, source: 'byok' }), secretRef: 'TEST_KEY' }
    const resolve = vi.fn(async () => ({ source: 'keychain', value: 'fixture' }))
    const submit = vi.fn(deps.submit)
    context.provide('generation', { validate: deps.validate, estimate: deps.estimate, submit })
    context.provide('connections', {
      select: () => binding, list: () => [binding],
      selector: { reportSuccess: () => {}, reportFailure: () => {}, release: () => {} },
    })
    context.provide('credentials', { resolve })
    context.provide('mediaStore', store)
    context.provide('jobs', { start: deps.startJob })
    try {
      await context.plugin(generationRoute)
      await context.plugin(genTasksPlugin)
      const { id } = context.genTasks.create({ draft: { model }, origin, source: 'byok', idempotencyKey: 'host' })
      await vi.waitFor(() => { expect(submit).toHaveBeenCalledOnce() })
      expect(resolve).toHaveBeenCalledOnce()
      expect(env.database.read(db => db.get('SELECT cloud_account_id,cloud_environment FROM gen_tasks WHERE id=?', [id])))
        .toEqual({ cloud_account_id: null, cloud_environment: null })
      expect(submit.mock.calls[0]?.[1].submissionToken).toBeTypeOf('string')
      expect(submit.mock.calls[0]?.[1]).toMatchObject({
        connectionId, taskId: id, baseUrl: binding.baseUrl, source: 'byok',
      })
      expect(env.database.read(db => db.get("SELECT MAX(version) AS version FROM hua_migrations WHERE module='gen_tasks'")?.version)).toBe(GEN_TASK_MIGRATIONS.at(-1)?.version)
      await context.fiber.dispose()
      expect(env.database.read(db => db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='gen_tasks'")?.name)).toBe('gen_tasks')
      env.database.registerMigrations('gen_tasks', GEN_TASK_MIGRATIONS)()
      store.registerOwnerKind('task', 'local')()
    } finally { await context.fiber.dispose() }
  })

  it.each([true, false])('keeps a confirmed service across queued recovery (available %s)', async available => {
    const { deps, service, media } = await fixture()
    const connections = new FakeConnectionsService()
    const requested = { kind: 'image', model, source: 'byok' } as const
    const remove = connections.selector.register({ ...binding, models: [model] })
    const selectedServiceId = connections.preview(requested).serviceId
    const input = { draft: { model }, origin, source: 'byok' as const, idempotencyKey: 'confirmed', selectedServiceId }
    const { id } = service.create(input)
    service.dispose()
    if (!available) remove()
    const other = newConnectionId()
    connections.selector.register({ ...binding, id: other, weight: 100, models: [model] })
    const submit = vi.fn<GenTaskDependencies['submit']>().mockResolvedValue({ status: 'succeeded', outputs: [{ mediaObjectId: media.id }] })
    const resumed = new GenTasksService({
      ...deps, selectConnection: request => connections.select(request), listConnections: kind => connections.list(kind), submit,
    })
    try {
      expect(resumed.create(input).id).toBe(id)
      expect(() => resumed.create({ ...input, selectedServiceId: other })).toThrow()
      await vi.waitFor(() => { expect(resumed.get(id)?.status).toBe(available ? 'succeeded' : 'failed') })
      expect(resumed.get(id)?.selectedServiceId).toBe(selectedServiceId)
      expect(submit).toHaveBeenCalledTimes(available ? 1 : 0)
      if (available) expect(submit.mock.calls[0]?.[1].connectionId).toBe(binding.id)
    } finally {
      resumed.dispose()
    }
  })

  it('deduplicates concurrent same-key creates and submits once', async () => {
    let release!: () => void
    const submission = new Promise<void>(resolve => { release = resolve })
    const submit = vi.fn(async () => { await submission; return { status: 'succeeded' as const, outputs: [] } })
    const { service } = await fixture(submit)
    const input = { draft: { model }, origin, source: 'byok' as const, idempotencyKey: 'same' }
    const first = service.create(input)
    const second = service.create(input)
    expect(second.id).toBe(first.id)
    await vi.waitFor(() => { expect(submit).toHaveBeenCalledOnce() })
    release()
    await vi.waitFor(() => { expect(service.get(first.id)?.status).toBe('failed') })
    expect(submit).toHaveBeenCalledOnce()
  })

  it('records send failures as unknown and aborts an in-flight submission on dispose', async () => {
    let started!: () => void
    const entered = new Promise<void>(resolve => { started = resolve })
    const submit = vi.fn((_task: ValidatedGeneration, route: ConnectionRoute) => new Promise<never>((_resolve, reject) => {
      started()
      route.signal?.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
    }))
    const { service, routeCalls } = await fixture(submit)
    const task = service.create({ draft: { model }, origin, source: 'byok', idempotencyKey: 'abort' })
    await entered
    service.dispose()
    await vi.waitFor(() => { expect(service.get(task.id)?.status).toBe('unknown') })
    expect(routeCalls[0]?.aborted).toBe(true)
    expect(service.get(task.id)?.errorCode).toBe('HUA_TASK_SUBMISSION_UNKNOWN')
  })

  it('marks route resolution failures failed before any provider request', async () => {
    const { service, deps } = await fixture()
    const submit = vi.fn(deps.submit)
    const beforeSend = new GenTasksService({ ...deps, submit, resolveRoute: () => { throw new Error('resolver unavailable') } })
    const task = beforeSend.create({ draft: { model }, origin, source: 'byok', idempotencyKey: 'before-send' })
    await vi.waitFor(() => { expect(beforeSend.get(task.id)?.status).toBe('failed') })
    expect(beforeSend.get(task.id)?.errorCode).toBe('HUA_TASK_ROUTE_UNAVAILABLE')
    expect(submit).not.toHaveBeenCalled()
    beforeSend.dispose()
    service.dispose()
  })

  it('keeps the database transaction atomic when adding result references fails', async () => {
    const { env, media, service } = await fixture(async () => ({ status: 'succeeded', outputs: [{ mediaObjectId: media.id }] }))
    const task = service.create({ draft: { model }, origin, source: 'byok', idempotencyKey: 'rollback' })
    env.database.transaction(db => { db.exec("CREATE TRIGGER fail_task_resource BEFORE INSERT ON gen_task_resources BEGIN SELECT RAISE(ABORT,'fixture failure'); END") })
    await vi.waitFor(() => { expect(service.get(task.id)?.status).toBe('failed') })
    expect(service.get(task.id)?.errorCode).toBe('HUA_TASK_DOWNLOAD_FAILED')
    expect(env.database.read(db => db.all('SELECT * FROM gen_task_resources'))).toHaveLength(0)
    expect(env.database.read(db => db.all("SELECT * FROM media_runtime_refs WHERE owner_kind='task'"))).toHaveLength(0)
    expect(env.database.read(db => db.get('SELECT status FROM gen_tasks WHERE id=?', [task.id])?.status)).toBe('failed')
  })

  it('records permanent Ark Seedream 400 rejections as failed while keeping retryable 500 submissions unknown', async () => {
    const { deps, service: baseService } = await fixture()
    baseService.dispose()
    const generation = new HuaGenerationService()
    generation.models.register(volcengineSeedreamProSpec)
    const caller = createVolcengineArkSeedreamProCaller()
    generation.registerCaller(VOLCENGINE_ARK_FORMAT, volcengineSeedreamProSpec.key, caller)

    const arkBinding = {
      ...binding,
      upstream: 'volcengine-ark',
      format: VOLCENGINE_ARK_FORMAT,
      baseUrl: seedreamRecordings.baseUrl,
      models: [String(volcengineSeedreamProSpec.key)],
    } as const
    const request = vi.fn<ConnectionRoute['transport']['request']>()
      .mockResolvedValueOnce(replaySeedreamResponse('invalidParameter400'))
      .mockResolvedValueOnce(replaySeedreamResponse('serverError500'))

    let token = 0
    const service = new GenTasksService({
      ...deps,
      createToken: () => `ark-submission-${++token}`,
      validate: draft => generation.validate(draft),
      estimate: task => generation.estimate(task),
      selectConnection: () => arkBinding,
      listConnections: () => [arkBinding],
      resolveRoute: async (connection, taskId, submissionToken, signal) => ({
        taskId,
        submissionToken,
        connectionId: connection.id,
        source: connection.source,
        format: connection.format,
        baseUrl: connection.baseUrl,
        transport: { request },
        signal,
      }),
      submit: (task, route) => generation.submit(task, route),
      resolveCaller: (format, key) => generation.callers.resolve(format, key),
    })
    try {
      const draft = {
        model: volcengineSeedreamProSpec.key,
        params: { prompt: seedreamRecordings.requests.proTextToImage.prompt },
      }
      const rejected = service.create({ draft, origin, source: 'byok', idempotencyKey: 'ark-400' })
      await vi.waitFor(() => {
        expect(service.get(rejected.id)?.status).toBe('failed')
      })
      expect(service.get(rejected.id)).toMatchObject({
        status: 'failed',
        errorCode: 'HUA_GEN_PROVIDER_FAILED',
        errorDetail: 'HUA_GEN_PROVIDER_FAILED',
      })

      const retryable = service.create({ draft, origin, source: 'byok', idempotencyKey: 'ark-500' })
      await vi.waitFor(() => {
        expect(service.get(retryable.id)?.status).toBe('unknown')
      })
      expect(service.get(retryable.id)).toMatchObject({
        status: 'unknown',
        errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN',
        errorDetail: 'HUA_GEN_PROVIDER_RETRYABLE',
      })
      expect(request).toHaveBeenCalledTimes(2)
    } finally {
      service.dispose()
      generation.dispose()
    }
  })

  it.each([
    [404, 'HUA_GEN_PROVIDER_FAILED'],
    [401, 'HUA_GEN_INVALID_KEY'],
    [402, 'HUA_GEN_INSUFFICIENT_BALANCE'],
  ] as const)('reports permanent polling HTTP %i as %s without retrying', async (statusCode, errorCode) => {
    const poll = vi.fn<NonNullable<ModelCaller['poll']>>().mockRejectedValue(
      new ProviderCallerError(`Provider returned HTTP ${statusCode}`, 'HUA_GEN_PROVIDER_FAILED', { statusCode }),
    )
    const { service, id } = await remote({ poll })
    await vi.advanceTimersByTimeAsync(10)
    expect(service.get(id)).toMatchObject({
      status: 'failed',
      errorCode,
    })
    expect(poll).toHaveBeenCalledOnce()
    service.dispose()
  })

  it('checks registration, task membership, original type and size before opening any file', async () => {
    const { store, media, service } = await fixture()
    service.dispose()
    const projectId = newProjectId()
    const canvas = {
      get: () => ({ id: origin.canvasId, title: 'c', projectId, createdAt: 1, updatedAt: 1 }),
      read: (): never => { throw new Error('unexpected standalone canvas') },
    }
    const item = { mediaObjectId: media.id, kind: 'image', metadata: { mimeType: 'image/png' } } as const
    const draft = { model, media: [item] }
    const validated = { ...validate(draft), media: draft.media }
    const signal = new AbortController().signal
    const open = vi.spyOn(store, 'open')
    const access = vi.spyOn(store, 'projectAccess').mockReturnValue(true)
    await expect(prepareMedia(undefined, canvas, { origin, draft }, validated, signal)).rejects.toThrow(/服务不可用/)
    await expect(prepareMedia(store, canvas, { origin, draft: { model } }, validated, signal)).rejects.toThrow(/无权/)
    expect(access).not.toHaveBeenCalled()
    const get = vi.spyOn(store, 'get')
    get.mockReturnValueOnce({ ...media, mime: 'image/gif' })
    await expect(prepareMedia(store, canvas, { origin, draft }, validated, signal)).rejects.toThrow(/PNG/)
    get.mockReturnValueOnce({ ...media, bytes: 10_000_000 })
    await expect(prepareMedia(store, canvas, { origin, draft }, validated, signal)).rejects.toThrow(/压缩/)
    expect(open).not.toHaveBeenCalled()
  })

  it.each(['image', 'video'] as const)('从独立画布连线到 %s 提交前按当前版本引用读取原图', async kind => {
    const { store, media: original, service } = await fixture()
    const generation = new HuaGenerationService()
    onTestFinished(() => { generation.dispose() })
    const spec = kind === 'image' ? volcengineSeedreamProSpec : volcengineSeedance20Spec
    generation.models.register(spec)
    const source = newNodeId()
    const frame = { position: { x: 0, y: 0 } }
    const marked = { kind: 'image' as const, mimeType: 'image/png', mediaObjectId: newMediaObjectId() }
    const item = { id: newSlotItemId(), order: 0, required: true, source: { type: 'node_output' as const, nodeId: source } }
    const snapshot: CanvasSnapshot = {
      id: origin.canvasId, seq: 1, edges: [],
      nodes: [
        { id: source, frame, createdBy: 'person', data: {
          nodeType: 'local_upload', title: '上传', media: marked,
          uploadHistory: { versions: [{ ...marked, mediaObjectId: original.id }, marked], selected: 1, annotations: [{
            index: 1, original: original.id, marks: [{ kind: 'text', size: 1, color: '#171717', text: '修改', points: [{ x: 0, y: 0 }] }],
          }] },
        } },
        { id: origin.nodeId, frame, createdBy: 'person', data: {
          nodeType: kind === 'image' ? 'image_generation' : 'video_generation',
          title: '下游', prompt: '海浪', model: spec.key, params: {}, mediaView: { versions: [] },
          mediaSlots: kind === 'image' ? { inputImages: [item] } : { firstFrame: [item] },
        } },
      ],
    }
    const media = await resolveNodeMediaInputs({ generation, mediaStore: store, mediaDerive: new Derivatives(store, () => {}) }, snapshot, origin.nodeId)
    expect(media).toEqual([{ kind: 'image', role: kind === 'image' ? 'reference' : 'first_frame', mediaObjectId: original.id }])
    const draft = { model: spec.key, params: { prompt: '海浪' }, media }
    const validated = generation.validate(draft)
    const { id } = service.create({ draft, origin, source: 'byok', idempotencyKey: 'annotated' })
    const task = service.get(id)!
    service.dispose()
    let live = snapshot
    const canvas = {
      get: () => ({ id: origin.canvasId, title: 'c', createdAt: 1, updatedAt: 1 }),
      read: () => live,
    }
    const signal = new AbortController().signal
    const prepare = () => prepareMedia(store, canvas, task, validated, signal)
    const cloud = cloudInputPreparer(store, canvas, task, validated)
    const input = media[0]!
    expect(await (await prepare())(input)).toMatch(/^data:image\/png;base64,/)
    const upload = await cloud(input, 0, signal)
    if (!(upload.body instanceof Uint8Array)) await upload.body.cancel()
    expect(upload.sha256).toBe(original.sha256)
    live = { ...snapshot, nodes: snapshot.nodes.slice(1) }
    await expect(prepare()).rejects.toThrow(/无权/)
    await expect(cloud(input, 0, signal)).rejects.toThrow(/无权/)
  })

  it('reopens originals on recovery and retry, and denies access after project ownership changes', async () => {
    vi.stubEnv('HUA_MODEL_MODE', 'real')
    onTestFinished(() => { vi.unstubAllEnvs() })
    const { deps, env, store, media, service } = await fixture()
    const projectId = newProjectId()
    const canvas = {
      get: () => ({ id: origin.canvasId, title: 'c', projectId, createdAt: 1, updatedAt: 1 }),
      read: (): never => { throw new Error('unexpected standalone canvas') },
    }
    store.registerOwnerScope('task', taskProjectScope(env.database, canvas))
    store.registerOwnerKind('canvas_node', 'backup')
    store.registerOwnerScope('canvas_node', () => projectId)
    const owner = { kind: 'canvas_node', id: origin.nodeId, role: 'source' }
    store.ref(media.id, owner)
    const open = vi.spyOn(store, 'open')
    const item = { mediaObjectId: media.id, kind: 'image' } as const
    const draft = { model, media: [item] }
    const { id } = service.create({ draft, origin, source: 'byok', idempotencyKey: 'recover-media' })
    service.dispose()
    const urls: string[] = []
    let token = 0
    const recovered = new GenTasksService({
      ...deps, canvas: () => canvas, createToken: () => String(++token),
      validate: input => ({ ...validate(input), media: input.media ?? [] }),
      async submit(_task, route) {
        const resolve = route.resolveMedia!
        urls.push(await resolve(item))
        expect(() => resolve({ ...item, mediaObjectId: '/tmp/arbitrary' })).toThrow()
        expect(() => resolve({ ...item, kind: 'audio' })).toThrow()
        throw new GenerationError('rejected', 'HUA_GEN_PROVIDER_FAILED', { submissionRejected: true })
      },
    })
    onTestFinished(() => { recovered.dispose() })
    const failed = () => vi.waitFor(() => { expect(recovered.get(id)?.status).toBe('failed') })
    await failed()
    recovered.retry(id)
    await failed()
    expect(urls).toEqual([expect.stringMatching(/^data:image\/png;base64,/), urls[0]])
    expect(JSON.stringify(env.database.read(db => db.all('SELECT * FROM gen_tasks')))).not.toContain('base64')
    store.unref(media.id, owner)
    recovered.retry(id)
    await failed()
    expect(recovered.get(id)?.errorDetail).toContain('无权')
    expect(open).toHaveBeenCalledTimes(2)
  })

  it.each(['project', 'standalone'])('rechecks continuation video access on %s canvas recovery and retry', async scope => {
    vi.stubEnv('HUA_MODEL_MODE', 'real')
    onTestFinished(() => { vi.unstubAllEnvs() })
    const { deps, env, store, media: unrelated, service } = await fixture()
    const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: 'blue' } }).png().toBuffer()
    store.ffmpeg = {
      async probe() {
        return { format: { format_name: 'mp4', duration: '1', start_time: '0' },
          streams: [{ codec_type: 'video', duration: '1', width: 40, height: 30 }] }
      },
      async run(args) {
        const path = args.at(-1)!
        await writeFile(path, path.endsWith('.gray') ? Buffer.alloc(128 * 128, 128) : png)
        return ''
      },
    }
    const projectId = newProjectId()
    const source = newNodeId()
    let visible = true
    store.registerOwnerKind('canvas_node', 'backup')
    store.registerOwnerScope('canvas_node', () => visible ? projectId : undefined)
    const video = await store.importStream(new ReadableStream({
      start(controller) { controller.enqueue(Buffer.from('0000ftypmp42')); controller.close() },
    }), { purpose: 'generation_output', owner: { kind: 'canvas_node', id: source, role: 'source' } })
    const generation = new HuaGenerationService()
    generation.models.register(volcengineSeedance20Spec)
    onTestFinished(() => { generation.dispose() })
    const data = { nodeType: 'video_generation' as const, title: 'Shot', prompt: '海浪', model: volcengineSeedance20Spec.key,
      params: {}, mediaSlots: {}, mediaView: { versions: [] } }
    const frame = { position: { x: 0, y: 0 } }
    const snapshot: CanvasSnapshot = {
      id: origin.canvasId, seq: 1,
      nodes: [
        { id: source, createdBy: 'person', frame, data: { ...data,
          mediaView: { versions: [{ taskId: newGenTaskId(), mediaIds: [video.id] }] } } },
        { id: origin.nodeId, createdBy: 'person', frame, data },
      ],
      edges: [{ id: newEdgeId(), kind: 'continuation', source, target: origin.nodeId }],
    }
    const canvas = {
      get: () => ({ id: origin.canvasId, title: 'c', createdAt: 1, updatedAt: 1, ...(scope === 'project' && { projectId }) }),
      read: () => visible ? snapshot : { ...snapshot, nodes: [], edges: [] },
    }
    store.registerOwnerScope('task', taskProjectScope(env.database, canvas))
    const media = await resolveNodeMediaInputs({
      generation, mediaStore: store, mediaDerive: new Derivatives(store, () => {}),
    }, snapshot, origin.nodeId)
    const item = media[0]!
    const draft = { model: data.model, params: { prompt: data.prompt }, media }
    const { id } = service.create({ draft, origin, source: 'byok', idempotencyKey: 'continuation' })
    service.dispose()
    expect(store.projectAccess(projectId, item.mediaObjectId)).toBe(false)
    const signal = new AbortController().signal
    const validated = generation.validate(draft)
    const reference = { ...item, role: 'reference' as const }
    await expect(prepareMedia(store, canvas, { origin, draft }, { ...validated, media: [reference] }, signal)).rejects.toThrow(/无权/)
    const other = [{ ...item, mediaObjectId: unrelated.id }]
    await expect(prepareMedia(store, canvas, { origin, draft: { ...draft, media: other } },
      { ...validated, media: other }, signal)).rejects.toThrow(/无权/)

    const urls: string[] = []
    let token = 0
    const recovered = new GenTasksService({
      ...deps, canvas: () => canvas, createToken: () => String(++token),
      validate: input => generation.validate(input),
      async submit(_task, route) {
        urls.push(await route.resolveMedia!(item))
        throw new GenerationError('rejected', 'HUA_GEN_PROVIDER_FAILED', { submissionRejected: true })
      },
    })
    onTestFinished(() => { recovered.dispose() })
    const failed = () => vi.waitFor(() => { expect(recovered.get(id)?.status).toBe('failed') })
    await failed()
    recovered.retry(id)
    await failed()
    const url = 'data:image/png;base64,' + png.toString('base64')
    expect(urls).toEqual([url, url])
    visible = false
    recovered.retry(id)
    await failed()
    expect(recovered.get(id)?.errorDetail).toContain('无权')
    expect(urls).toHaveLength(2)
  })

  it('resolves task media owners to the project of the origin canvas', async () => {
    const { env, service } = await fixture()
    const task = service.create({ draft: { model }, origin, source: 'byok', idempotencyKey: 'project-scope' })
    service.dispose()
    const projectId = newProjectId()
    const get = vi.fn((id: typeof origin.canvasId) => ({ id, title: 'c', projectId, createdAt: 1, updatedAt: 1 }))
    const scope = taskProjectScope(env.database, { get })
    expect(scope(task.id, 'input')).toBeUndefined()
    expect(scope(task.id, 'result')).toBe(projectId)
    expect(get).toHaveBeenCalledWith(origin.canvasId)
    expect(scope(newGenTaskId())).toBeUndefined()
    expect(taskProjectScope(env.database, { get() { throw new CanvasError('gone', 'HUA_CANVAS_NOT_FOUND') } })(task.id)).toBeUndefined()
  })
})
