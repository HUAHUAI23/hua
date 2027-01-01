import { localS3, storageInput } from './local-s3.ts'
import { ReadableStream } from 'node:stream/web'
import { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import * as plugin from '../src/index.ts'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import * as connections from '@hua/connections'
import { ModelKeySchema } from '@hua/contracts'
import { openTestDatabase } from '@hua/db'
import * as ark from '@hua/generation-volcengine-ark'
import * as reviewArk from '@hua/media-review-volcengine'
import { relayAdapters } from '@hua/media-review-volcengine'
import { createGenerationRouteResolver } from '@hua/generation-route'
import { HuaGenerationService } from '@hua/generation'
import { newConnectionId, newGenTaskId, newMediaObjectId } from '@hua/ids'
import { MEDIA_REVIEW_MIGRATIONS, MediaReviewService, ReviewError, type Inspection, type MediaRelay, type ReviewAdapter, type ReviewHost, type ReviewRequest } from '../src/index.ts'

const model = 'video/test/demo'
const label = { en: 'Token', zh: '令牌' }
const limits = { image: { formats: ['image/png'], maxBytes: 32, width: [20, 100], height: [20, 100], aspectRatio: [0.5, 2] } } satisfies ReviewAdapter['limits']
const adapter: ReviewAdapter = {
  apiVersion: 1, id: 'file', name: 'File', helpUrl: 'https://help.invalid', credential: 'connection', source: 'file',
  settings: [], supports: [model], reviews: ['image'], limits,
  appliesTo: connection => connection.format === 'demo' && !('secretRef' in connection),
  setup: async () => 'space', submit: async () => 'remote', find: async () => undefined,
  inspect: async (_ctx, id) => ({ state: 'ready', ref: 'asset://' + id }),
}
const own: ReviewAdapter = {
  ...adapter, id: 'url', name: 'URL', credential: 'own', source: 'url',
  settings: [
    { type: 'secret', key: 'token', label },
    { type: 'text', key: 'group', label, default: 'default' },
    { type: 'select', key: 'region', label, options: [{ value: 'east', label }], default: 'east' },
  ],
  remove: async () => {},
}
const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()?.()
  vi.useRealTimers()
})

function fixture(config: plugin.Config = {}, size = 40) {
  const db = openTestDatabase()
  cleanup.push(db.cleanup)
  const { database } = db
  database.registerMigrations('media_review', MEDIA_REVIEW_MIGRATIONS)
  const connection = {
    id: newConnectionId(), kind: 'video', source: 'byok', upstream: 'demo', format: 'demo', baseUrl: 'https://video.invalid/api',
    secretRef: 'TEST_KEY', models: [model], weight: 1, enabled: true, health: 'healthy', healthScore: 1,
  } as const
  const mediaObjectId = newMediaObjectId()
  const file = {
    id: mediaObjectId, mime: 'image/png', status: 'ready', width: size, height: size, bytes: 1, sha256: '1'.repeat(64),
    fps: null, durationMs: null, hasAudio: false, purpose: 'upload', sourceKind: 'stream',
  } as const
  const vault = new Map([['TEST_KEY', 'connection-token']])
  const request = vi.fn<ReviewHost['transport']['request']>(async () => new Response())
  const host: ReviewHost = {
    database, connections: { list: () => [connection] }, transport: { request },
    mediaStore: {
      get: () => file,
      open: async () => ({ object: file, range: { start: 0, end: 0 }, stream: new ReadableStream({
        start(controller) { controller.enqueue(Uint8Array.of(42)); controller.close() },
      }) }),
    },
    credentials: {
      resolve: async ref => ({ value: vault.get(ref)!, source: 'keychain' }),
      set: async (ref, value) => { vault.set(ref, value) },
      unset: async ref => { vault.delete(ref) },
    },
  }
  const start = () => {
    const service = new MediaReviewService(host, { pollMs: 5, retryMs: 5, throttleMs: 5, ...config })
    cleanup.push(() => service.dispose())
    return service
  }
  const input: ReviewRequest = {
    taskId: newGenTaskId(), model, media: [{ mediaObjectId, kind: 'image', role: 'reference' }],
    candidates: () => host.connections.list(), signal: new AbortController().signal,
  }
  return { database, start, service: start(), input, host, connection, id: connection.id, request, vault, mediaObjectId }
}

it('rejects invalid declarations atomically, including duplicate fields, options, defaults and limits', () => {
  const { service, id } = fixture()
  for (const patch of [
    { apiVersion: 2 }, { id: '' }, { helpUrl: 'http://help.invalid' }, { submit: null }, { settings: [] },
    { settings: [...own.settings, own.settings[0]] }, { supports: [''] }, { limits: {} },
    { limits: { image: { ...limits.image, width: [40, 30] } } },
    { settings: [own.settings[0], { ...own.settings[2], default: 'missing' }] },
    { settings: [own.settings[0], { ...own.settings[2], options: [{ value: 'a', label }, { value: 'a', label }] }] },
  ]) expect(() => service.register({ ...own, ...patch } as ReviewAdapter)).toThrow(ReviewError)
  expect(service.settings(id).adapters).toEqual([])
  const unregister = service.register(own)
  expect(() => service.register(own)).toThrow(ReviewError)
  unregister()
  service.register(own)
  unregister()
  expect(service.settings(id).adapters).toHaveLength(1)
})

it('publishes only valid, independent relay labels and defaulted field keys', () => {
  const { service, id } = fixture()
  const relay = trackedRelay()
  const plugin: ReviewAdapter = { ...own, settings: [...own.settings, { type: 'text', key: 'project', label }] }
  for (const storage of [
    { label: { en: ' ', zh: '存储' }, fields: [] }, { fields: ['missing'] }, { fields: ['group', 'group'] },
    { fields: ['token'] }, { fields: ['project'] },
  ]) expect(() => service.register(plugin, { ...relay, storage })).toThrow(ReviewError)
  expect(service.settings(id).adapters).toEqual([])
  const storage = { label: { en: 'Studio storage', zh: '工作室存储' }, fields: ['group', 'region'] }
  const unregister = service.register(plugin, { ...relay, storage })
  storage.fields.push('token')
  const dedicated = service.settings(id).adapters[0]?.dedicated
  expect(dedicated).toEqual({ label: storage.label, fields: ['group', 'region'] })
  dedicated?.fields.push('token')
  expect(service.settings(id).adapters[0]?.dedicated?.fields).toEqual(['group', 'region'])
  unregister()
  service.register(plugin, relay)
  expect(service.settings(id).adapters[0]?.dedicated).toEqual({ fields: [] })
})

it('checks own settings, keeps secrets in the keychain and never publishes raw exceptions', async () => {
  const { service, id, database, vault, input } = fixture()
  const secret = 'private-value-12'
  const remove = vi.fn<NonNullable<ReviewAdapter['remove']>>().mockRejectedValueOnce(new ReviewError('transient')).mockResolvedValue(undefined)
  const dispose = vi.fn(async () => {})
  service.registerRelay(async () => ({ url: 'https://temporary.invalid/?signature=secret', dispose }))
  const submit = vi.fn<ReviewAdapter['submit']>(async (ctx, upload) => {
    expect(ctx.settings).toEqual({ token: secret, group: 'default', region: 'east' })
    expect(upload).toMatchObject({ source: 'url', url: 'https://temporary.invalid/?signature=secret' })
    return 'remote'
  })
  const stop = service.register({ ...own, submit, remove })
  for (const values of [{}, { token: '' }, { token: secret, region: 'bad' }, { token: secret, unknown: 'value' }]) {
    await expect(service.configure(id, own.id, values)).rejects.toThrow(ReviewError)
  }
  const saved = await service.configure(id, own.id, { token: secret })
  expect(saved.values).toEqual({ group: 'default', region: 'east' })
  expect([...vault.values()].join()).toContain(secret)
  await service.prepare(input)
  expect(dispose).toHaveBeenCalledOnce()
  expect(submit).toHaveBeenCalledOnce()
  expect(JSON.stringify([service.list(), saved, database.read(db => db.all('SELECT * FROM media_review_bindings'))])).not.toContain(secret)
  stop()
  expect(service.settings(id).available).toBe(false)
  service.register({ ...own, remove, setup: async () => { throw new Error(secret) } })
  const rejected = service.configure(id, own.id, { token: secret })
  await expect(rejected).rejects.toMatchObject({ failure: 'transient' })
  await expect(rejected).rejects.not.toHaveProperty('cause')
  await expect(rejected).rejects.not.toThrow(secret)
  expect(service.settings(id).available).toBe(true)
  vi.useFakeTimers()
  database.transaction(db => { service.release(db, input.taskId) })
  vi.setSystemTime(Date.now() + 599_999)
  await service.cleanup()
  expect(remove).not.toHaveBeenCalled()
  vi.setSystemTime(Date.now() + 1)
  await service.cleanup()
  expect(remove).toHaveBeenCalledOnce()
  expect(service.settings(id).available).toBe(true)
  vi.setSystemTime(Date.now() + 299_999)
  await service.cleanup()
  expect(remove).toHaveBeenCalledOnce()
  vi.setSystemTime(Date.now() + 1)
  await service.cleanup()
  expect(service.list()).toEqual([])
})

it('rechecks only the saved identity and keeps secrets on the Host', async () => {
  const { service, id } = fixture()
  const setup = vi.fn(own.setup)
  service.register({ ...own, setup })
  service.registerRelay(async () => ({ url: 'https://test.invalid', dispose: async () => {} }))
  service.register(adapter)
  await expect(service.configure(id, own.id)).rejects.toThrow(ReviewError)
  const saved = await service.configure(id, own.id, { token: 'private-token' })
  expect(saved.canRecheck).toBe(true)
  await expect(service.configure(id, adapter.id)).rejects.toThrow(ReviewError)
  setup.mockRejectedValueOnce(new ReviewError('permission_denied'))
  await expect(service.configure(id, own.id)).rejects.toThrow(ReviewError)
  expect(service.settings(id)).toMatchObject({ available: false, failure: 'permission_denied' })
  const result = await service.configure(id, own.id)
  expect(setup.mock.calls.at(-1)?.[0].settings.token).toBe('private-token')
  expect(JSON.stringify(result)).not.toContain('private-token')
  expect(result.available).toBe(true)
})

it.each(['own', 'connection'] as const)('resumes only shared key checks after restart with %s credentials', async credential => {
  const { service, start, id, connection, host, vault } = fixture()
  const spec = credential === 'own' ? own : adapter
  const setup = vi.fn(spec.setup)
  function register(target: MediaReviewService) {
    if (spec.source === 'url') {
      target.registerRelay(async () => ({ url: 'https://test.invalid', dispose: async () => {} }))
    }
    target.register({ ...spec, setup })
  }
  register(service)
  await service.configure(id, spec.id, credential === 'own' ? { token: 'separate-token' } : {})
  vault.set('ROTATED', 'latest-token')
  const rotated = { ...connection, secretRef: 'ROTATED' }
  host.connections = { list: () => [{ ...rotated, enabled: false }] }
  await service.recheckKey(connection)
  expect(setup).toHaveBeenCalledOnce()
  await service.dispose()
  host.connections = { list: () => [rotated] }
  const restarted = start()
  register(restarted)
  if (credential === 'own') {
    expect(restarted.settings(id)).toMatchObject({ available: false, canRecheck: false })
    expect(setup).toHaveBeenCalledOnce()
  } else {
    await vi.waitFor(() => { expect(restarted.settings(id).available).toBe(true) })
    expect(setup).toHaveBeenCalledTimes(2)
  }
})

it.each(['project', 'region'] as const)('isolates review, reuse and cleanup after changing only the connection %s', async field => {
  const { service, start, input, host, database, connection, mediaObjectId, id } = fixture()
  const original = { ...connection, settings: { project: 'A', region: 'east' } }
  let current = original
  host.connections = { list: () => [current] }
  const setup = vi.fn(adapter.setup)
  const submit = vi.fn<ReviewAdapter['submit']>().mockResolvedValueOnce('object-A').mockResolvedValueOnce('object-B')
  const remove = vi.fn<NonNullable<ReviewAdapter['remove']>>().mockResolvedValue(undefined)
  const plugin = { ...adapter, setup, submit, remove }
  service.register(plugin)
  await service.configure(id, adapter.id, {})
  const ready = await service.prepare(input)
  expect(ready.references.get(mediaObjectId)).toBe('asset://object-A')
  current = { ...connection, settings: { region: 'east', project: 'A' } }
  expect(ready.allows(current)).toBe(true)
  current = { ...connection, settings: { ...original.settings, [field]: 'other' } }
  expect(ready.allows(original)).toBe(false)
  expect(ready.allows(current)).toBe(false)
  await service.dispose()
  const restarted = start()
  restarted.register(plugin)
  expect(restarted.settings(id)).toMatchObject({ available: false, canRecheck: false })
  expect(restarted.imageStatus(model, [current])).toBe('missing')
  await expect(restarted.configure(id, adapter.id)).rejects.toMatchObject({ failure: 'space_unavailable' })
  const next = { ...input, taskId: newGenTaskId() }
  await expect(restarted.prepare(next)).rejects.toMatchObject({ failure: 'space_unavailable' })
  expect(setup).toHaveBeenCalledOnce()
  await restarted.configure(id, adapter.id, {})
  await expect(restarted.prepare(input)).rejects.toMatchObject({ failure: 'space_unavailable' })
  expect((await restarted.prepare(next)).references.get(mediaObjectId)).toBe('asset://object-B')
  expect(submit).toHaveBeenCalledTimes(2)
  expect(submit.mock.calls.map(([context]) => context.space)).toEqual(['space', 'space'])
  database.transaction(db => { restarted.release(db, input.taskId) })
  vi.useFakeTimers()
  vi.setSystemTime(Date.now() + 600_001)
  await restarted.cleanup()
  expect(remove).not.toHaveBeenCalled()
  current = original
  await restarted.configure(id, adapter.id, {})
  vi.setSystemTime(Date.now() + 300_001)
  await restarted.cleanup()
  expect(remove).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ space: 'space' }), 'object-A')
  expect(restarted.list().map(item => item.remote_id)).toEqual(['object-B'])
})

it('keeps a reference video upload and cleanup valid across a successful recheck only', async () => {
  const { service, host, connection, id, input, mediaObjectId, vault } = fixture()
  const file = host.mediaStore.open
  host.mediaStore.open = async (...args) => {
    const opened = await file(...args)
    return { ...opened, object: { ...opened.object, mime: 'video/mp4' } }
  }
  const started = Promise.withResolvers<undefined>()
  const upload = Promise.withResolvers<string>()
  const setup = vi.fn(own.setup)
  const remove = vi.fn<MediaRelay['remove']>(async () => {})
  service.register({ ...own, setup, limits: { ...limits, video: { formats: ['video/mp4'], maxBytes: 32 } } }, {
    setup: async () => {}, remove, put: async () => { started.resolve(undefined); return upload.promise },
  })
  await service.configure(id, own.id, { token: 'first-token' })
  const before = [...vault.keys()]
  const relay = service.videoRelay(connection, model)!
  const pending = relay.put('key', mediaObjectId, input.signal)
  await started.promise
  await service.configure(id, own.id)
  expect([...vault.keys()]).toEqual(before)
  upload.resolve('https://relay.invalid/video')
  expect(await pending).toBe('https://relay.invalid/video')
  expect(relay.current()).toBe(true)
  await relay.remove('key')
  expect(remove).toHaveBeenCalledOnce()
  setup.mockRejectedValueOnce(new ReviewError('auth_failed'))
  await expect(service.configure(id, own.id)).rejects.toMatchObject({ failure: 'auth_failed' })
  expect(relay.current()).toBe(false)
  await expect(relay.remove('key')).rejects.toMatchObject({ failure: 'space_unavailable' })
  expect(remove).toHaveBeenCalledOnce()
  setup.mockResolvedValueOnce('new-space')
  await service.configure(id, own.id)
  expect(relay.current()).toBe(false)
  const next = service.videoRelay(connection, model)!
  host.connections = { list: () => [{ ...connection, secretRef: 'ROTATED' }] }
  expect(next.current()).toBe(false)
})

it.each([true, false])('selects the image-capable space regardless of candidate order (video first %s)', async videoFirst => {
  const { service, host, connection, id, input, mediaObjectId } = fixture()
  const other = { ...connection, id: newConnectionId() }
  const routes = videoFirst ? [other, connection] : [connection, other]
  host.connections = { list: () => routes }
  const video: ReviewAdapter = { ...adapter, id: 'video', name: 'Video', reviews: ['video'],
    limits: { video: { formats: ['video/mp4'], maxBytes: 32 } }, setup: async () => 'other' }
  service.register(video)
  service.register(adapter)
  await service.configure(other.id, video.id, {})
  expect(service.imageStatus(model, routes)).toBe('missing')
  expect(service.imageStatus('video/test/other', routes)).toBe('unsupported')
  await expect(service.prepare(input)).rejects.toMatchObject({ failure: 'space_unavailable' })
  expect(service.progress(input.taskId).total).toBe(0)
  await service.configure(id, adapter.id, {})
  expect(service.imageStatus(model, routes)).toBe('ready')
  const ready = await service.prepare(input)
  expect(ready.references.get(mediaObjectId)).toBe('asset://remote')
  expect(ready.allows(other)).toBe(false)
  await service.configure(other.id, adapter.id, {})
  await expect(service.prepare({ ...input, candidates: () => [other] })).resolves.toMatchObject({ references: ready.references })
  await service.configure(other.id, video.id, {})
  await expect(service.prepare({ ...input, candidates: () => [other] })).rejects.toMatchObject({ failure: 'space_unavailable' })
})

async function riverHost() {
  const { host, request, vault } = fixture()
  const { database, cleanup: dispose } = openTestDatabase()
  cleanup.push(dispose)
  const ctx = new Context()
  const vendor = await import(new URL('../../../agent/skills/model-plugin/template/index.js', import.meta.url).href) as {
    inject: string[]
    apply(ctx: Context): void
  }
  ctx.provide('huaDb', database)
  ctx.provide('generation', new HuaGenerationService())
  const resolve = vi.fn(host.credentials.resolve)
  ctx.provide('credentials', { ...host.credentials, resolve, describe: async () => ({ configured: true }) })
  ctx.provide('mediaStore', host.mediaStore)
  try {
    await ctx.plugin(connections, { failureThreshold: 1 })
    await ctx.plugin(vendor)
    await ctx.plugin(plugin)
    const remote: unknown = ctx.get('connectionsRemote')
    if (!(remote instanceof connections.ConnectionsRemoteController)) throw new Error('Missing connection controller')
    const baseUrl = 'https://video.invalid/api'
    const common = { upstream: 'River', baseUrl, vendor: 'river', format: 'river-v1', models: [], source: 'byok' } as const
    const image = { ...common, models: [], kind: 'image' as const }
    const saved = await remote.upsert({
      ...image, companion: { kind: 'video', format: common.format, models: [] }, secret: 'first-token',
    })
    const video = ctx.connections.list('video')[0]!
    const key = 'video/river/motion'
    const setup = vi.fn<ReviewAdapter['setup']>(async () => 'first-space')
    const register = () => ctx.mediaReview.register({ ...adapter, supports: [key], appliesTo: item => item.vendor === 'river', setup })
    const unregister = register()
    await ctx.mediaReview.configure(video.id, adapter.id, {})
    const select = (kind: 'image' | 'video') => ctx.connections.select({
      kind, source: 'byok', model: kind === 'image' ? 'image/river/still' : key,
    })
    const edit = (kind: 'image' | 'video', secret?: string, enabled = true) => remote.upsert({
      ...common, kind, models: [], id: kind === 'image' ? saved.id : video.id, enabled, ...(secret && { secret }),
    })
    const state = () => ctx.mediaReview.settings(video.id)
    const space = () => database.read(db => db.get('SELECT space FROM media_review_bindings')?.space)
    return { ctx, host, vault, request, resolve, setup, select, video, edit, state, space, register, unregister }
  } catch (error) {
    await ctx.fiber.dispose()
    throw error
  }
}

it('uses one key for image, video and review, isolates failures and rechecks the space on rotation', async () => {
  const { ctx, host, vault, request, resolve, setup, select, video, edit, space } = await riverHost()
  try {
    ctx.connections.selector.reportFailure(select('image'), 'HUA_GEN_CONNECTION_MISSING')
    expect(() => select('image')).toThrow()
    expect(select('video').health).toBe('healthy')
    expect(ctx.mediaReview.settings(video.id).available).toBe(true)
    setup.mockRejectedValueOnce(new ReviewError('permission_denied'))
    await expect(ctx.mediaReview.configure(video.id, adapter.id)).rejects.toThrow()
    expect(ctx.mediaReview.settings(video.id).available).toBe(false)
    expect(select('video').health).toBe('healthy')
    setup.mockResolvedValueOnce('new-space')
    resolve.mockClear()
    await edit('image', 'next-token')
    expect(vault.has(video.secretRef!)).toBe(false)
    expect(ctx.mediaReview.settings(video.id).available).toBe(true)
    expect(setup).toHaveBeenCalledTimes(3)
    expect(space()).toContain('new-space')
    const resolver = createGenerationRouteResolver(ctx.connections, ctx.credentials, host.transport, new AbortController().signal)
    for (const record of [select('image'), select('video')]) {
      const route = await resolver.resolve(record, newGenTaskId(), 'test', new AbortController().signal)
      await route.transport.request(record.baseUrl + '/test')
    }
    const current = select('video')
    expect(resolve.mock.calls.map(([ref]) => ref)).toEqual([video.secretRef, current.secretRef, current.secretRef, current.secretRef])
    expect(request.mock.calls.map(([input]) => new Request(input).headers.get('authorization'))).toEqual(['Bearer next-token', 'Bearer next-token'])
  } finally {
    await ctx.fiber.dispose()
  }
})

it.each(['rejected', 'overlapping', 'disabled', 'unregistered', 'reloaded'])('checks the latest shared key after rotation (%s)', async scenario => {
  const { ctx, edit, state, setup, space, unregister, register, video, select, resolve } = await riverHost()
  const pending = Promise.withResolvers<string>()
  const delayed = scenario === 'overlapping' || scenario === 'reloaded'
  let rotation: Promise<unknown> | undefined
  try {
    if (scenario === 'disabled') await edit('video', undefined, false)
    if (scenario === 'unregistered') unregister()
    if (scenario === 'rejected') setup.mockRejectedValueOnce(new ReviewError('permission_denied'))
    if (delayed) setup.mockReturnValueOnce(pending.promise)
    rotation = edit('image', 'second-key')
    if (delayed) await vi.waitFor(() => { expect(setup).toHaveBeenCalledTimes(2) })
    else await rotation
    expect(state().available).toBe(false)
    expect(ctx.mediaReview.imageStatus('video/river/motion', ctx.connections.list('video'))).not.toBe('ready')
    if (scenario === 'rejected') expect(state().canRecheck).toBe(true)
    setup.mockResolvedValueOnce('current-space')
    if (scenario === 'reloaded') unregister()
    if (scenario === 'unregistered' || scenario === 'reloaded') register()
    else await edit('video', scenario === 'disabled' ? undefined : 'third-key')
    await vi.waitFor(() => { expect(state().available).toBe(true) })
    pending.resolve('stale-space')
    await rotation
    expect(state()).toMatchObject({ available: true, canRecheck: true })
    expect(space()).toContain('current-space')
    expect(setup).toHaveBeenCalledTimes(scenario === 'disabled' || scenario === 'unregistered' ? 2 : 3)
    expect(resolve.mock.calls.at(-1)?.[0]).toBe(select('video').secretRef)
    expect(select('video').id).toBe(video.id)
  } finally {
    pending.resolve('stale-space')
    await rotation
    await ctx.fiber.dispose()
  }

})

it('shares a file review and applies connection authentication only to the allowed path', async () => {
  const { service, id, database, input, request, connection, mediaObjectId } = fixture()
  const submit = vi.fn<ReviewAdapter['submit']>(async (ctx, upload) => {
    if (upload.source !== 'file') throw new ReviewError('rejected')
    expect((await upload.stream.getReader().read()).value).toEqual(Uint8Array.of(42))
    await expect(ctx.transport.request('https://video.invalid/other')).rejects.toThrow()
    await ctx.transport.request(connection.baseUrl + '/upload')
    return 'shared'
  })
  service.register({ ...adapter, submit })
  await service.configure(id, adapter.id, {})
  const other = { ...input, taskId: newGenTaskId() }
  const [one, two] = await Promise.all([service.prepare(input), service.prepare(other)])
  expect(one.references.get(mediaObjectId)).toBe('asset://shared')
  expect(two.references).toEqual(one.references)
  expect(submit).toHaveBeenCalledOnce()
  expect(request).toHaveBeenCalledOnce()
  expect(new Request(request.mock.calls[0]![0]).headers.get('authorization')).toBe('Bearer connection-token')
  expect(one.allows({ ...connection, secretRef: 'CHANGED' })).toBe(false)
  database.transaction(db => { service.release(db, input.taskId) })
  expect(service.list()[0]?.release_at).toBeNull()
  database.transaction(db => { service.release(db, other.taskId) })
  vi.useFakeTimers()
  vi.setSystemTime(Date.now() + 600_001)
  await service.cleanup()
  expect(service.list()).toEqual([])
})

it.each(['failed', 'rejected'] as const)('starts a new review after %s while existing users keep the failure', async state => {
  const { database, service, input, id, mediaObjectId } = fixture()
  const failure = state === 'failed' ? 'transient' : 'rejected'
  const submit = vi.fn<ReviewAdapter['submit']>().mockRejectedValue(new ReviewError(failure))
  const find = vi.fn(adapter.find)
  const remove = vi.fn<NonNullable<ReviewAdapter['remove']>>()
  service.register({ ...adapter, submit, find, remove })
  await service.configure(id, adapter.id, {})
  const waiting = { ...input, taskId: newGenTaskId() }
  await Promise.all([input, waiting].map(request => expect(service.prepare(request)).rejects.toMatchObject({ failure })))
  const old = service.list()[0]!
  expect(old).toMatchObject({ state, attempts: state === 'failed' ? 5 : 0 })
  expect(submit).toHaveBeenCalledTimes(state === 'failed' ? 5 : 1)
  database.transaction(db => { service.release(db, input.taskId) })

  submit.mockClear().mockResolvedValue('new')
  find.mockClear()
  const next = { ...input, taskId: newGenTaskId() }
  const prepared = await service.prepare(next)
  expect(prepared.references.get(mediaObjectId)).toBe('asset://new')
  await expect(service.prepare(waiting)).rejects.toMatchObject({ failure })
  expect(submit).toHaveBeenCalledOnce()
  expect(submit.mock.calls[0]?.[1].name).not.toBe('hua-' + old.id)
  expect(service.list().find(row => row.id === old.id)?.tasks).toEqual([waiting.taskId])

  vi.useFakeTimers()
  database.transaction(db => { service.release(db, waiting.taskId) })
  vi.setSystemTime(Date.now() + 600_000)
  await service.cleanup()
  expect(find).toHaveBeenCalledTimes(state === 'failed' ? 1 : 0)
  expect(remove).not.toHaveBeenCalled()
  expect(service.list()).toMatchObject([{ state: 'ready', remote_id: 'new', tasks: [next.taskId] }])
})

it.each(['auth_failed', 'permission_denied'] as const)('pauses %s across restarts until explicit deletion of the old copy', async failure => {
  const { database, service, input, id, mediaObjectId, start } = fixture()
  const submit = vi.fn<ReviewAdapter['submit']>().mockResolvedValueOnce('old').mockResolvedValue('new')
  const remove = vi.fn<NonNullable<ReviewAdapter['remove']>>()
    .mockRejectedValueOnce(new ReviewError(failure)).mockResolvedValue(undefined)
  service.register({ ...adapter, submit, remove })
  await service.configure(id, adapter.id, {})
  await service.prepare(input)
  vi.useFakeTimers()
  database.transaction(db => { service.release(db, input.taskId) })
  vi.setSystemTime(Date.now() + 600_000)
  await service.cleanup()
  const old = service.list()[0]!
  expect(old).toMatchObject({ state: 'deleting', failure })
  const next = { ...input, taskId: newGenTaskId() }
  const prepared = await service.prepare(next)
  expect(prepared.references.get(mediaObjectId)).toBe('asset://new')
  expect(service.list().find(row => row.id === old.id)).toEqual(old)
  vi.setSystemTime(Date.now() + 300_000)
  await service.dispose()
  const restarted = start()
  restarted.register({ ...adapter, submit, remove })
  await restarted.cleanup()
  expect(remove).toHaveBeenCalledOnce()
  expect(restarted.registrations().find(row => row.id === old.id)).toMatchObject({
    deletionRefusal: failure, cleanupPaused: true, remoteDeletion: true, canDelete: true,
  })
  await restarted.remove(old.id, failure === 'permission_denied')
  expect(remove.mock.calls.map(([, remote]) => remote)).toEqual(failure === 'permission_denied' ? ['old', 'old'] : ['old'])
  expect(restarted.list()).toMatchObject([{ state: 'ready', remote_id: 'new', tasks: [next.taskId] }])
})

it.each(['source_unreachable', 'permission_denied', 'rejected'] as const)('preserves %s on terminal rejection and keeps the copy for cleanup', async failure => {
  const { database, service, input, id } = fixture()
  const remove = vi.fn<NonNullable<ReviewAdapter['remove']>>().mockResolvedValue(undefined)
  service.register({ ...adapter, remove, inspect: async () => ({ state: 'rejected', failure }) })
  await service.configure(id, adapter.id, {})
  await expect(service.prepare(input)).rejects.toMatchObject({ failure, imageIndex: 1 })
  expect(service.registrations()).toMatchObject([{ state: 'rejected', failure }])
  expect(service.list()).toMatchObject([{ state: 'rejected', attempts: 1, remote_id: 'remote' }])
  vi.useFakeTimers()
  database.transaction(db => { service.release(db, input.taskId) })
  vi.setSystemTime(Date.now() + 600_000)
  await service.cleanup()
  expect(remove).toHaveBeenCalledWith(expect.anything(), 'remote')
})

it('pauses on unload, reopens a submitting record after restart and finds its stable name before any upload', async () => {
  const { service, start, input, id } = fixture()
  const sent = Promise.withResolvers<string>()
  const submit = vi.fn<ReviewAdapter['submit']>(async (_ctx, upload) => {
    sent.resolve(upload.name)
    return new Promise<string>(() => {})
  })
  const stop = service.register({ ...adapter, submit })
  await service.configure(id, adapter.id, {})
  const pending = service.prepare(input)
  const name = await sent.promise
  stop()
  expect(service.list()[0]?.state).toBe('submitting')
  await service.dispose()
  await expect(pending).rejects.toThrow()
  const next = start()
  const resumed = next.prepare(input)
  const find = vi.fn<ReviewAdapter['find']>(async () => 'recovered')
  next.register({ ...adapter, submit, find })
  await resumed
  expect(find).toHaveBeenCalledWith(expect.anything(), name)
  expect(submit).toHaveBeenCalledOnce()
  expect(next.progress(input.taskId)).toEqual({ total: 1, ready: 1 })
})

it('rejects out-of-range inputs before acquiring or uploading any material', async () => {
  const { service, input, id, host } = fixture()
  const submit = vi.fn(adapter.submit)
  service.register({ ...adapter, submit })
  await service.configure(id, adapter.id, {})
  const file = host.mediaStore.get(input.media[0]!.mediaObjectId)!
  for (const patch of [{ mime: 'image/jpeg' as const }, { width: null }, { height: 10 }, { width: 100 }, { bytes: 33 }]) {
    host.mediaStore.get = () => ({ ...file, ...patch })
    await expect(service.prepare(input)).rejects.toMatchObject({ failure: 'rejected' })
  }
  expect(submit).not.toHaveBeenCalled()
  expect(service.list()).toEqual([])
})

it.each([true, false])('recovers an interrupted submit when the plugin also owns the route: %s', async ownsRoute => {
  const { service, input, id } = fixture()
  const sent = Promise.withResolvers<undefined>()
  const late = Promise.withResolvers<string>()
  const submit = vi.fn<ReviewAdapter['submit']>(() => {
    sent.resolve(undefined)
    return late.promise
  })
  const disable = service.register({ ...adapter, submit })
  await service.configure(id, adapter.id, {})
  let enabled = true
  const work = service.prepare({ ...input, candidates: () => ownsRoute && !enabled ? [] : input.candidates() })
  await sent.promise
  enabled = false
  disable()
  late.resolve('late')
  await new Promise(resolve => setImmediate(resolve))
  expect(service.progress(input.taskId).ready).toBe(0)
  enabled = true
  service.register({ ...adapter, submit, find: async () => 'found' })
  expect([...(await work).references.values()]).toEqual(['asset://found'])
  expect(submit).toHaveBeenCalledOnce()
})

it.each(['channel only', 'restart', 'adapter first', 'channel first', 'deleted', 'disabled', 'invalid', 'unhealthy'])(
  'rechecks the pinned space with a separate video channel: %s', async scenario => {
    const { host, input, connection, id, mediaObjectId } = fixture()
    const db = openTestDatabase()
    const ctx = new Context()
    const generation = new HuaGenerationService()
    const key = ModelKeySchema.parse(model)
    generation.models.register({
      key, kind: 'video', displayName: 'Demo', apiFormats: ['direct'], paramsSchema: z.object({}),
      capabilities: { outputKind: 'video' },
      pricingProfile: { currency: 'USD', estimate: () => ({ currency: 'USD', amount: 1, metrics: {} }) },
      prepareConfig: () => ({}), parseConfig: config => config, getTaskMode: () => 'sync',
      getPricingInput: () => ({}), collectInputResources: () => [],
    })
    ctx.provide('huaDb', db.database)
    ctx.provide('generation', generation)
    ctx.provide('credentials', host.credentials)
    ctx.provide('mediaStore', host.mediaStore)
    const { format, baseUrl } = connection
    const enableChannel = () => ctx.connections.registerGenerationVendor({
      apiVersion: 1, id: 'relay', name: 'Relay', keyUrl: baseUrl, models: [],
      offers: { video: { format, families: 'Video', baseUrl } }, channels: [{ key, format, start: vi.fn() }],
    })
    const candidates = () => ctx.connections.selector.candidates({ model, kind: 'video', source: 'byok' })
    const inspecting = Promise.withResolvers<undefined>()
    const result = Promise.withResolvers<Inspection>()
    const submit = vi.fn(adapter.submit)
    const setup = vi.fn(adapter.setup)
    const inspect = vi.fn(adapter.inspect).mockImplementationOnce(() => {
      inspecting.resolve(undefined)
      return result.promise
    })
    const enableAdapter = () => ctx.mediaReview.register({ ...adapter, setup, submit, inspect })
    let paused = Promise.withResolvers<undefined>()
    const prepare = () => ctx.mediaReview.prepare({ ...input, candidates, onPause: () => { paused.resolve(undefined) } })
    try {
      await ctx.plugin(connections)
      const review = await ctx.plugin(plugin, { pollMs: 5 })
      const disableChannel = enableChannel()
      const record = { ...connection, models: [model], vendor: 'relay' }
      ctx.connections.upsert(record)
      const disableAdapter = enableAdapter()
      await ctx.mediaReview.configure(id, adapter.id, {})
      let work = prepare()
      await Promise.race([inspecting.promise, work])
      expect(ctx.mediaReview.list()[0]?.state).toBe('processing')
      if (scenario === 'unhealthy') {
        ctx.connections.upsert({ ...record, health: 'half_open' })
        result.resolve({ state: 'processing' })
        await expect(work).rejects.toMatchObject({ failure: 'space_unavailable' })
        return
      }
      disableChannel()
      expect(candidates()).toEqual([])
      if (scenario === 'adapter first' || scenario === 'channel first') disableAdapter()
      result.resolve({ state: 'processing' })
      if (scenario === 'restart') {
        const stopped = expect(work).rejects.toThrow()
        await review.dispose()
        await stopped
        await ctx.plugin(plugin, { pollMs: 5 })
        enableAdapter()
        work = prepare()
      }
      await Promise.race([paused.promise, work])
      if (scenario === 'adapter first' || scenario === 'channel first') {
        paused = Promise.withResolvers<undefined>()
        if (scenario === 'adapter first') enableAdapter()
        else enableChannel()
        await Promise.race([paused.promise, work])
      }
      expect(ctx.mediaReview.progress(input.taskId)).toEqual({ total: 1, ready: 0 })
      expect(inspect).toHaveBeenCalledOnce()
      if (scenario === 'deleted' || scenario === 'disabled' || scenario === 'invalid') {
        const failed = expect(work).rejects.toMatchObject({ failure: 'space_unavailable' })
        if (scenario === 'deleted') ctx.connections.remove(id)
        if (scenario === 'disabled') {
          enableChannel()
          ctx.connections.upsert({ ...record, enabled: false })
        }
        if (scenario === 'invalid') {
          setup.mockRejectedValueOnce(new ReviewError('permission_denied'))
          await expect(ctx.mediaReview.configure(id, adapter.id)).rejects.toThrow(ReviewError)
        }
        await failed
      } else {
        if (scenario === 'channel first') enableAdapter()
        else enableChannel()
        expect((await work).references.get(mediaObjectId)).toBe('asset://remote')
      }
      expect(submit).toHaveBeenCalledOnce()
    } finally {
      await ctx.fiber.dispose()
      db.cleanup()
    }
  },
)

it('distinguishes throttling, a lost response and a pending inspection', async () => {
  const { service, input, id } = fixture()
  const submit = vi.fn<ReviewAdapter['submit']>()
    .mockRejectedValueOnce(new ReviewError('transient', true))
    .mockRejectedValueOnce(new Error('private-provider-message'))
  const find = vi.fn<ReviewAdapter['find']>().mockResolvedValueOnce('found')
  const inspect = vi.fn<ReviewAdapter['inspect']>()
    .mockResolvedValueOnce({ state: 'processing' }).mockResolvedValueOnce({ state: 'ready', ref: 'asset://found' })
  service.register({ ...adapter, submit, find, inspect })
  await service.configure(id, adapter.id, {})
  await service.prepare(input)
  expect(submit).toHaveBeenCalledTimes(2)
  expect(find).toHaveBeenCalledOnce()
  expect(inspect).toHaveBeenCalledTimes(2)
  expect(service.list()[0]).toMatchObject({ state: 'ready', failure: null, attempts: 1 })
})

it('waits for every distinct medium and keeps the same local file separate in two account spaces', async () => {
  const { service, host, connection, id, input, mediaObjectId } = fixture()
  const other = { ...connection, id: newConnectionId() }
  const second = newMediaObjectId()
  const file = host.mediaStore.get(mediaObjectId)!
  host.connections = { list: () => [connection, other] }
  host.mediaStore.get = key => ({ ...file, id: key })
  const wait = Promise.withResolvers<Inspection>()
  const last = Promise.withResolvers<undefined>()
  let serial = 0
  const submit = vi.fn<ReviewAdapter['submit']>(async () => String(++serial))
  service.register({
    ...adapter, submit, setup: async ctx => ctx.connection.id,
    inspect: async (_ctx, remote) => {
      if (remote === '2') {
        last.resolve(undefined)
        return wait.promise
      }
      return { state: 'ready', ref: 'asset://' + remote }
    },
  })
  await service.configure(id, adapter.id, {})
  await service.configure(other.id, adapter.id, {})
  const onProgress = vi.fn()
  const work = service.prepare({ ...input, onProgress, media: [...input.media, { mediaObjectId: second, kind: 'image', role: 'last_frame' }] })
  await last.promise
  expect(service.progress(input.taskId)).toEqual({ total: 2, ready: 1 })
  wait.resolve({ state: 'ready', ref: 'asset://2' })
  const ready = await work
  expect(ready.references.size).toBe(2)
  expect(onProgress.mock.calls).toEqual([[0, 2], [1, 2], [2, 2]])
  expect(ready.allows(other)).toBe(false)
  const next = await service.prepare({ ...input, taskId: newGenTaskId(), candidates: () => [other] })
  expect(next.references.get(mediaObjectId)).toBe('asset://3')
  expect(submit).toHaveBeenCalledTimes(3)
})

it('identifies the input whose upload lost access before the connection became unavailable', async () => {
  const { service, input, id, host, connection, vault } = fixture()
  vault.set('ROTATED', 'replacement-token')
  const states: boolean[] = []
  host.changed = () => { states.push(service.settings(id).available === true) }
  service.register({ ...adapter, submit: async () => { throw new ReviewError('permission_denied') } })
  await service.configure(id, adapter.id, {})
  await expect(service.prepare(input)).rejects.toMatchObject({ failure: 'permission_denied', imageIndex: 1 })
  expect(service.settings(id).available).toBe(false)
  await service.configure(id, adapter.id)
  expect(states.slice(-3)).toEqual([true, false, true])
  for (const change of [{ secretRef: 'ROTATED' }, { secretRef: 'ROTATED', upstream: 'Renamed' }]) {
    host.connections = { list: () => [{ ...connection, ...change }] }
    expect(service.settings(id)).toMatchObject({ available: false, canRecheck: false })
    await expect(service.configure(id, adapter.id)).rejects.toMatchObject({ failure: 'space_unavailable' })
    await expect(service.configure(id, adapter.id, {})).resolves.toMatchObject({ available: true, canRecheck: true })
  }
})

it('does not send an unreviewed image when a reactivated plugin no longer supports the connection', async () => {
  const { service, input, id } = fixture()
  const disable = service.register(adapter)
  await service.configure(id, adapter.id, {})
  await service.prepare(input)
  disable()
  service.register({ ...adapter, appliesTo: () => false })
  await expect(service.prepare(input)).rejects.toMatchObject({ failure: 'space_unavailable' })
  expect(service.settings(id).available).toBe(false)
})

it('installs the Host service twice and applies each migration once and preserves the binding', async () => {
  const { host, id } = fixture()
  const db = openTestDatabase()
  cleanup.push(db.cleanup)
  for (const first of [true, false]) {
    const ctx = new Context()
    ctx.provide('huaDb', db.database)
    ctx.provide('connections', host.connections)
    ctx.provide('credentials', host.credentials)
    ctx.provide('mediaStore', host.mediaStore)
    try {
      await ctx.plugin(plugin)
      const disable = ctx.mediaReview.register(adapter)
      if (first) await ctx.mediaReview.configure(id, adapter.id, {})
      expect(ctx.mediaReview.settings(id).available).toBe(true)
      disable()
      expect(ctx.mediaReview.settings(id).available).toBe(false)
    } finally {
      await ctx.fiber.dispose()
    }
  }
  expect(db.database.read(tx => tx.all("SELECT version FROM hua_migrations WHERE module='media_review' ORDER BY version"))).toEqual([{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }])
})

it.each([0, -1, 1.5, 2_147_483_648, null])('rejects an invalid upload timeout %s', uploadTimeoutMs => {
  expect(plugin.Config.safeParse({ uploadTimeoutMs }).success).toBe(false)
})

it.each(['scoped', 'global'] as const)('allows a slow %s relay and gives CreateAsset a fresh request timeout', async scope => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { service, input, id } = fixture({ requestTimeoutMs: 100, uploadTimeoutMs: 500 })
  const transfer = Promise.withResolvers<string>()
  const receipt = Promise.withResolvers<string>()
  const submit = vi.fn<ReviewAdapter['submit']>(() => receipt.promise)
  const put = vi.fn(() => transfer.promise)
  const remove = vi.fn(async () => {})
  if (scope === 'scoped') service.register({ ...own, submit }, { setup: async () => {}, put, remove })
  else {
    service.register({ ...own, submit })
    service.registerRelay(async () => ({ url: await put(), dispose: remove }))
  }
  await service.configure(id, own.id, { token: 'private-value-12' })
  const work = service.prepare(input)
  await vi.advanceTimersByTimeAsync(400)
  expect(put).toHaveBeenCalledOnce()
  expect(submit).not.toHaveBeenCalled()
  transfer.resolve('https://private.invalid/source')
  await vi.advanceTimersByTimeAsync(90)
  expect(submit).toHaveBeenCalledOnce()
  expect(submit.mock.calls[0]![0].signal.aborted).toBe(false)
  receipt.resolve('remote')
  await work
  expect(remove).toHaveBeenCalledOnce()
})

it('reports an image upload timeout and cleans the relay key after restart without a submission', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const { service, input, id, database, start } = fixture()
  const transfer = Promise.withResolvers<string>()
  const put = vi.fn<MediaRelay['put']>(() => transfer.promise)
  const submit = vi.fn(own.submit)
  const relay = { setup: async () => {}, put, remove: vi.fn<MediaRelay['remove']>().mockResolvedValue(undefined) }
  service.register({ ...own, submit }, relay)
  await service.configure(id, own.id, { token: 'private-value-12' })
  const failure = expect(service.prepare(input)).rejects.toMatchObject({ code: 'HUA_MEDIA_REVIEW_UPLOAD_TIMEOUT' })
  await vi.advanceTimersByTimeAsync(600_000)
  await failure
  expect(put.mock.calls[0]![0].signal.aborted).toBe(true)
  expect(service.settings(id).available).toBe(true)
  expect(service.list()[0]).toMatchObject({ state: 'failed', failure: 'upload_timeout', attempts: 0 })
  expect(service.registrations()).toMatchObject([{ state: 'failed', failure: 'upload_timeout' }])
  transfer.resolve('https://private.invalid/?signature=private')
  await vi.advanceTimersByTimeAsync(0)
  expect(submit).not.toHaveBeenCalled()
  database.transaction(db => { service.release(db, input.taskId) })
  await service.dispose()
  const resumed = start()
  const find = vi.fn(own.find)
  resumed.register({ ...own, find }, relay)
  vi.setSystemTime(Date.now() + 600_001)
  await resumed.cleanup()
  expect(find).not.toHaveBeenCalled()
  expect(relay.remove).toHaveBeenCalledExactlyOnceWith(expect.anything(), put.mock.calls[0]![1])
  expect(resumed.list()).toEqual([])
})

it('allows a slow reference video upload beyond the ordinary request timeout', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { service, host, connection, id, mediaObjectId } = fixture()
  const transfer = Promise.withResolvers<string>()
  const put = vi.fn<MediaRelay['put']>(() => transfer.promise)
  const file = host.mediaStore.get(mediaObjectId)!
  const open = host.mediaStore.open
  host.mediaStore.open = async (...args) => ({
    ...await open(...args), object: { ...file, mime: 'video/mp4', bytes: 200 * 1024 * 1024 },
  })
  service.register({ ...own, limits: { ...limits, video: { formats: ['video/mp4'], maxBytes: 200 * 1024 * 1024 } } },
    { setup: async () => {}, put, remove: async () => {} })
  await service.configure(id, own.id, { token: 'private-value-12' })
  const work = service.videoRelay(connection, model)!.put('video', mediaObjectId, new AbortController().signal)
  await vi.advanceTimersByTimeAsync(300_000)
  expect(put.mock.calls[0]![0].signal.aborted).toBe(false)
  transfer.resolve('https://private.invalid/file')
  await expect(work).resolves.toBe('https://private.invalid/file')
})

it('stops a shared upload only when its last waiting task is cancelled', async () => {
  const { service, input, id } = fixture()
  const transfer = Promise.withResolvers<string>()
  const put = vi.fn<MediaRelay['put']>(() => transfer.promise)
  const submit = vi.fn(own.submit)
  service.register({ ...own, submit }, { setup: async () => {}, put, remove: async () => {} })
  await service.configure(id, own.id, { token: 'private-value-12' })
  const first = new AbortController()
  const second = new AbortController()
  const a = service.prepare({ ...input, signal: first.signal })
  const b = service.prepare({ ...input, taskId: newGenTaskId(), signal: second.signal })
  await vi.waitFor(() => { expect(put).toHaveBeenCalledOnce() })
  const { signal } = put.mock.calls[0]![0]
  first.abort()
  await expect(a).rejects.toThrow()
  expect(signal.aborted).toBe(false)
  second.abort()
  await expect(b).rejects.toThrow()
  expect(signal.aborted).toBe(true)
  transfer.resolve('https://private.invalid/file')
  await new Promise(resolve => setImmediate(resolve))
  expect(submit).not.toHaveBeenCalled()
})

it('retains the scoped relay source until async inspection completes and reuses its key on recovery', async () => {
  const { service, start, id, input } = fixture()
  const put = vi.fn(async () => 'https://private.invalid/file?signature=secret')
  const remove = vi.fn<MediaRelay['remove']>(async () => {})
  const relay = { setup: vi.fn(async () => {}), put, remove }
  const inspect = vi.fn<ReviewAdapter['inspect']>().mockResolvedValueOnce({ state: 'processing' })
    .mockResolvedValue({ state: 'ready', ref: 'asset://remote' })
  const submit = vi.fn<ReviewAdapter['submit']>(async () => 'remote')
  service.register({ ...own, submit, inspect }, relay)
  await service.configure(id, own.id, { token: 'private-value-12' })
  const controller = new AbortController()
  const pending = service.prepare({ ...input, signal: controller.signal }).catch(() => undefined)
  inspect.mockImplementationOnce(async () => {
    controller.abort()
    return { state: 'processing' }
  })
  await pending
  expect(remove).not.toHaveBeenCalled()
  await service.dispose()
  const resumed = start()
  resumed.register({ ...own, submit, inspect }, relay)
  await resumed.prepare(input)
  expect(put).toHaveBeenCalledOnce()
  expect(submit).toHaveBeenCalledOnce()
  expect(remove).toHaveBeenCalledOnce()
  expect(remove.mock.calls[0]![0].settings.token).toBe('private-value-12')
  expect(remove.mock.calls[0]![1]).toBe(submit.mock.calls[0]![1].name)
  expect(JSON.stringify(resumed.list())).not.toContain('signature')
})

it('preflights only configured eligible video routes and invalidates prior settings without reading credentials', async () => {
  const { host, id, connection } = fixture()
  const db = openTestDatabase()
  cleanup.push(db.cleanup)
  const ctx = new Context()
  const key = ModelKeySchema.parse(model)
  let source = 'byok'
  ctx.provide('huaDb', db.database)
  ctx.provide('connections', {
    ...host.connections, sourceFor: () => source, selector: { candidates: () => [connection] },
  })
  ctx.provide('credentials', host.credentials)
  ctx.provide('mediaStore', host.mediaStore)
  try {
    await ctx.plugin(plugin)
    const service = ctx.mediaReview
    const disable = service.register({ ...own, limits: { ...limits, video: { formats: ['video/mp4'], maxBytes: 30 } } },
      { setup: async () => {}, put: vi.fn(), remove: vi.fn() })
    const canRelay = () => ctx.bail('hua/generation/can-relay-video', key)
    expect(canRelay()).toBeUndefined()
    await service.configure(id, own.id, { token: 'private-value-12' })
    const read = vi.spyOn(host.credentials, 'resolve')
    expect(canRelay()).toBe(true)
    expect(read).not.toHaveBeenCalled()
    const relay = service.videoRelay(connection, key)!
    expect(relay.current()).toBe(true)
    expect(service.videoRelay(connection, 'video/test/unsupported')).toBeUndefined()
    source = 'cloud'
    expect(canRelay()).toBeUndefined()
    source = 'byok'
    await service.configure(id, own.id, { token: 'private-value-34' })
    expect(relay.current()).toBe(false)
    disable()
    expect(canRelay()).toBeUndefined()
  } finally {
    await ctx.fiber.dispose()
  }
})

it('requires fresh consent when a private relay bucket disappears on recheck', async () => {
  const { service, id } = fixture()
  const setup = vi.fn<ReviewAdapter['setup']>(async ({ settings }) => {
    if (settings.consent !== 'yes') throw new ReviewError('bucket_missing')
    return 'space'
  })
  service.register({ ...adapter, setup, settings: [
    { type: 'select', key: 'consent', label, default: 'no', createBucket: 'yes',
      options: [{ value: 'no', label }, { value: 'yes', label }] },
  ] })
  await expect(service.configure(id, adapter.id, {})).rejects.toMatchObject({ failure: 'bucket_missing' })
  await expect(service.configure(id, adapter.id, {}, true)).resolves.toMatchObject({ values: { consent: 'no' } })
  await expect(service.configure(id, adapter.id)).rejects.toMatchObject({ failure: 'bucket_missing' })
  await expect(service.configure(id, adapter.id, undefined, true)).resolves.toMatchObject({ available: true, values: { consent: 'no' } })
})

it('manages only released registrations, never exposing provider references or deleting a reused copy', async () => {
  const { service, id, input, database } = fixture()
  const remove = vi.fn<NonNullable<ReviewAdapter['remove']>>().mockRejectedValueOnce(new ReviewError('transient')).mockResolvedValue(undefined)
  service.register({ ...adapter, remove })
  await service.configure(id, adapter.id, {})
  await service.prepare(input)
  const row = service.registrations()[0]!
  expect(row).toMatchObject({ state: 'ready', accounts: [{ name: 'demo', id }], tasks: [input.taskId], cleanupAt: null, canDelete: false })
  expect(JSON.stringify(row)).not.toContain('asset://')
  expect(() => service.retry(row.id)).toThrow(ReviewError)
  await expect(service.remove(row.id, true)).rejects.toThrow(ReviewError)
  expect(remove).not.toHaveBeenCalled()
  database.transaction(db => { service.release(db, input.taskId) })
  expect(service.registrations()[0]?.canDelete).toBe(true)
  const other = { ...input, taskId: newGenTaskId() }
  await service.prepare(other)
  await expect(service.remove(row.id, true)).rejects.toThrow(ReviewError)
  database.transaction(db => { service.release(db, other.taskId) })
  const deleting = service.remove(row.id, true)
  await expect(service.remove(row.id, true)).rejects.toThrow(ReviewError)
  await expect(deleting).rejects.toThrow(ReviewError)
  expect(service.registrations()[0]).toMatchObject({ state: 'deleting', canDelete: true })
  await service.remove(row.id, true)
  expect(remove).toHaveBeenCalledTimes(2)
  expect(service.registrations()).toEqual([])
  expect(() => service.retry('')).toThrow(ReviewError)
})

it.each(['deleted', 'uninstalled', 'invalid', 'missing-key'])('pauses cleanup and requires local confirmation when %s', async reason => {
  const { service, id, host, input, database } = fixture()
  const remove = vi.fn<NonNullable<ReviewAdapter['remove']>>().mockRejectedValue(new ReviewError('auth_failed'))
  const setup = vi.fn(adapter.setup)
  const uninstall = service.register({ ...adapter, setup, remove })
  await service.configure(id, adapter.id, {})
  await service.prepare(input)
  const row = service.registrations()[0]!
  if (reason === 'missing-key') host.credentials.resolve = async () => { throw new Error('Missing key') }
  if (reason === 'deleted') host.connections = { list: () => [] }
  if (reason === 'uninstalled') uninstall()
  if (reason === 'invalid') {
    setup.mockRejectedValueOnce(new ReviewError('permission_denied'))
    await expect(service.configure(id, adapter.id)).rejects.toThrow(ReviewError)
  }
  await expect(service.remove(row.id, false)).rejects.toThrow(ReviewError)
  database.transaction(db => { service.release(db, input.taskId) })
  vi.useFakeTimers()
  vi.setSystemTime(Date.now() + 600_001)
  await service.cleanup()
  const paused = service.registrations()[0]!
  expect(paused).toMatchObject({ cleanupPaused: true, canDelete: true, remoteDeletion: false, canRetry: false })
  vi.setSystemTime(Date.now() + 600_001)
  await service.cleanup()
  expect(service.registrations()).toEqual([paused])
  await expect(service.remove(row.id, true)).rejects.toThrow(ReviewError)
  if (reason === 'uninstalled') {
    const disable = service.register({ ...adapter, remove })
    await expect(service.remove(row.id, false)).rejects.toThrow(ReviewError)
    disable()
  }
  await service.remove(row.id, false)
  expect(service.list()).toEqual([])
  expect(remove).not.toHaveBeenCalled()
})

it('cancels an in-flight manual retry without warning on shutdown', async () => {
  const { service, id, input, database } = fixture()
  const started = Promise.withResolvers<AbortSignal>()
  const submit = vi.fn<ReviewAdapter['submit']>().mockResolvedValueOnce('first').mockImplementation(async context => {
    started.resolve(context.signal)
    await new Promise<void>(resolve => { context.signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    throw new ReviewError('transient')
  })
  service.register({ ...adapter, submit, inspect: async () => ({ state: 'rejected' }) })
  await service.configure(id, adapter.id, {})
  await expect(service.prepare(input)).rejects.toThrow(ReviewError)
  database.transaction(db => { service.release(db, input.taskId) })
  service.retry(service.list()[0]!.id)
  const signal = await started.promise
  using warning = vi.spyOn(process, 'emitWarning')
  await service.dispose()
  await new Promise(resolve => setImmediate(resolve))
  expect(signal.aborted).toBe(true)
  expect(warning).not.toHaveBeenCalledWith(expect.anything(), { code: 'HUA_MEDIA_REVIEW_RETRY' })
})

it('resumes a single manual retry after restart and shares the new reference with the next task', async () => {
  const { service, id, input, database, start } = fixture()
  const submit = vi.fn<ReviewAdapter['submit']>(async (_ctx, file) => file.name)
  const remove = vi.fn<NonNullable<ReviewAdapter['remove']>>(async () => {})
  service.register({ ...adapter, submit, remove, inspect: async () => ({ state: 'rejected' }) })
  await service.configure(id, adapter.id, {})
  await expect(service.prepare(input)).rejects.toMatchObject({ failure: 'unspecified' })
  expect(service.registrations()).toMatchObject([{ state: 'rejected', failure: 'unspecified' }])
  database.transaction(db => { service.release(db, input.taskId) })
  const row = service.registrations()[0]!
  expect(row.canRetry).toBe(true)
  const next = service.retry(row.id)
  expect(() => service.retry(row.id)).toThrow(ReviewError)
  await service.dispose()
  const restarted = start()
  restarted.register({ ...adapter, submit, remove })
  await restarted.cleanup()
  await vi.waitFor(() => { expect(restarted.registrations()).toMatchObject([{ id: next, state: 'ready', tasks: [] }]) })
  expect(remove).toHaveBeenCalledWith(expect.anything(), 'hua-' + row.id)
  await restarted.prepare({ ...input, taskId: newGenTaskId() })
  expect(submit).toHaveBeenCalledTimes(2)
})

it('recovers an unknown upload by name on manual retry without submitting twice', async () => {
  const { service, id, input, database } = fixture()
  const submit = vi.fn<ReviewAdapter['submit']>().mockRejectedValue(new ReviewError('upload_timeout'))
  service.register({ ...adapter, submit, find: async () => 'found' })
  await service.configure(id, adapter.id, {})
  await expect(service.prepare(input)).rejects.toMatchObject({ failure: 'upload_timeout' })
  database.transaction(db => { service.release(db, input.taskId) })
  const row = service.registrations()[0]!
  expect(service.retry(row.id)).toBe(row.id)
  await vi.waitFor(() => { expect(service.registrations()[0]?.state).toBe('ready') })
  expect(submit).toHaveBeenCalledTimes(1)
})

it('uses the same relay plugin and saved connection for Seedance and media registration', async () => {
  const { service, host, connection, id, input, request, mediaObjectId } = fixture()
  const video = 'video/volcengine/doubao-seedance-2-0-260128'
  const format = 'mogu-volcengine'
  const record = { ...connection, format, vendor: 'mogu', models: [video], baseUrl: 'https://relay.example.invalid/v1' }
  host.connections = { list: () => [record] }
  const dispose = vi.fn()
  const registerGenerationVendor = vi.fn((_vendor: import('@hua/connections').GenerationVendor) => dispose)
  const relay = await import(new URL('../../../../e2e/fixtures/mogu-relay/index.js', import.meta.url).href) as {
    apply(ctx: {
      connections: { registerGenerationVendor: typeof registerGenerationVendor }
      mediaReview: MediaReviewService
      effect(register: () => () => void): void
    }): void
  }
  const register = vi.spyOn(service, 'register')
  const undo: Array<() => void> = []
  relay.apply({ connections: { registerGenerationVendor }, mediaReview: service, effect: register => { undo.push(register()) } })
  const vendor = registerGenerationVendor.mock.calls[0]![0]
  expect(vendor.models).toEqual([])
  expect(vendor.channels).toContainEqual(expect.objectContaining({ key: video, format }))
  const sent: Request[] = []
  request.mockImplementation(async (url, init) => {
    const req = new Request(url, init)
    sent.push(req)
    if (req.method === 'POST') return Response.json({ id: 'asset-1' })
    if (req.url.endsWith('/asset-1')) return Response.json({ status: 'active' })
    return Response.json({ items: [] })
  })
  service.registerRelay(async () => ({ url: 'https://temporary.invalid/picture', dispose: async () => {} }))
  await service.configure(id, 'mogu', {})
  const ready = await service.prepare({ ...input, model: video })
  expect(ready.references.get(mediaObjectId)).toBe('asset://asset-1')
  expect(sent.every(req => req.headers.get('authorization') === 'Bearer connection-token')).toBe(true)
  const posts = sent.filter(req => req.method === 'POST')
  expect(posts).toHaveLength(1)
  expect(posts[0]!.url).toBe(record.baseUrl + '/assets')
  expect(await posts[0]!.json()).toMatchObject({ asset_type: 'image', source_url: 'https://temporary.invalid/picture' })
  const review = register.mock.calls[0]![0]
  const context = {
    connection: record, settings: {}, transport: host.transport, space: id, signal: input.signal,
  }
  const other = { id: 'wrong', name: 'same-more' }
  const match = { id: 'ours', name: 'same' }
  request.mockResolvedValueOnce(Response.json({ items: [other, match] }))
  expect(await review.find(context, 'same')).toBe('ours')
  for (const items of [[match, { ...match, id: 'other' }], [{ ...match, id: ' ' }]]) {
    request.mockResolvedValueOnce(Response.json({ items }))
    await expect(review.find(context, 'same')).rejects.toThrow()
  }
  request.mockResolvedValueOnce(Response.json({ items: [other], total: 2 }))
  await expect(review.find(context, 'same')).rejects.toThrow()
  request.mockResolvedValueOnce(new Response(null, { status: 404 }))
  await expect(review.inspect(context, 'missing')).resolves.toEqual({ state: 'rejected' })
  for (const remove of undo.reverse()) remove()
  expect(service.settings(id).adapters).toEqual([])
  expect(dispose).toHaveBeenCalledOnce()
})

it('uploads a file with the bundled review template and recovers a lost response by exact name', async () => {
  const { service, id, host, connection, input, request, mediaObjectId } = fixture()
  const video = 'video/river/motion'
  host.connections = { list: () => [{ ...connection, format: 'river-v1', vendor: 'river', models: [video] }] }
  const template = await import(new URL('../../../agent/skills/model-plugin/template/review.js', import.meta.url).href) as {
    apply(ctx: { mediaReview: MediaReviewService; effect(register: () => () => void): void }): void
  }
  template.apply({ mediaReview: service, effect: register => { cleanup.push(register()) } })
  const uploads: Request[] = []
  let name = ''
  request.mockImplementation(async (url, init) => {
    const req = new Request(url, init)
    const { pathname, searchParams } = new URL(req.url)
    if (pathname.endsWith('/space')) return Response.json({ space: 'river-1' })
    if (req.method === 'POST') {
      name = searchParams.get('name') ?? ''
      uploads.push(req)
      throw new Error('lost response')
    }
    if (pathname.endsWith('/assets')) return Response.json({ items: [{ id: 'other', name: name + '-other' }, { id: 'one', name }] })
    return Response.json({ id: 'one', status: 'active' })
  })
  await service.configure(id, 'river-assets', {})
  const ready = await service.prepare({ ...input, model: video })
  expect(ready.references.get(mediaObjectId)).toBe('asset://one')
  expect(name).toMatch(/^hua-/)
  expect(uploads).toHaveLength(1)
  expect(uploads[0]?.headers.get('content-type')).toBe('image/png')
  expect(await uploads[0]?.bytes()).toEqual(Uint8Array.of(42))
})

it('shows review for the vendors an adapter declares it applies to, and keeps it with a disabled plugin', async () => {
  const template = (file: string) => import(new URL(`../../../agent/skills/model-plugin/template/${file}`, import.meta.url).href) as Promise<{
    inject: string[]
    apply(ctx: Context): void
  }>
  const vendorPlugin = await template('index.js')
  const reviewPlugin = await template('review.js')
  const db = openTestDatabase()
  const ctx = new Context()
  cleanup.push(db.cleanup)
  const generation = new HuaGenerationService(undefined, undefined, undefined, ctx)
  ctx.provide('huaDb', db.database)
  ctx.provide('generation', generation)
  ctx.provide('credentials', {} as never)
  ctx.provide('mediaStore', {} as never)
  await ctx.plugin(connections)
  await ctx.plugin(plugin)
  /** 以一个配置条目的身份挂载，`fiber.entry` 在产品中由配置加载器写入。 */
  const mount = (module: string, ...parts: { apply(ctx: Context): void }[]) => ctx.plugin({
    inject: ['connections', 'generation', 'mediaReview'],
    apply(child: Context) {
      Object.assign(child.fiber, { entry: { options: { name: module } } })
      for (const part of parts) part.apply(child)
    },
  })
  const river = [{ module: '@local/river', id: 'river' }]

  const bundled = await mount('@local/river', vendorPlugin, reviewPlugin)
  expect(ctx.mediaReview.reviewedVendors()).toEqual(river)
  await bundled.dispose()
  expect(ctx.connections.vendorPlugins()).toMatchObject([{ id: 'river', active: false }])
  expect(ctx.mediaReview.reviewedVendors()).toEqual(river)

  // 独立安装的备案插件：厂商启用时跟随适配器，停用后仍适用时照常列出。
  const vendor = await mount('@local/river', vendorPlugin)
  expect(ctx.mediaReview.reviewedVendors()).toEqual([])
  const review = await mount('@local/river-review', reviewPlugin)
  expect(ctx.mediaReview.reviewedVendors()).toEqual(river)
  await review.dispose()
  expect(ctx.mediaReview.reviewedVendors()).toEqual([])
  await vendor.dispose()
  expect(ctx.mediaReview.reviewedVendors()).toEqual([])
  await mount('@local/river-review', reviewPlugin)
  expect(ctx.mediaReview.reviewedVendors()).toEqual(river)
  await ctx.fiber.dispose()
})

it.each(['virtual', 'path'] as const)('checks a private %s bucket through a signed GET without credentials', async style => {
  const { service, id, host, vault, database } = fixture()
  const mock = await localS3(host)
  cleanup.push(mock.close)
  service.register(adapter)
  expect(service.settings(id)).not.toHaveProperty('storage')
  service.register(own)
  expect(service.settings(id).storage?.presets.map(item => item.id)).toEqual(['oss', 'cos', 'r2', 'tos', 'minio', 'custom'])
  await expect(service.configure(id, own.id, { token: 'test' })).rejects.toMatchObject({ failure: 'source_unreachable' })
  mock.state.error = 'lifecycle'
  const pending = service.configureRelay({ ...storageInput, style })
  expect(await service.configureRelay(storageInput)).toEqual({ ok: false, failure: 'busy' })
  expect(await pending).toMatchObject({ ok: true, settings: { warnings: ['private_network', 'no_expiration'], saved: { style } } })
  const prefix = style === 'virtual' ? 'pictures.objects.local:9000/' : 'objects.local:9000/pictures/'
  expect(mock.calls.some(call => call.startsWith('PUT ' + prefix + 'hua-relay/') && call.includes('/check-'))).toBe(true)
  expect(mock.state.reads).toBe(1)
  expect([...mock.objects]).toEqual([['user-file', 'untouched']])
  const data = JSON.stringify([service.settings(id), database.read(db => db.all('SELECT * FROM media_review_storage'))])
  expect(data).not.toContain(storageInput.accessKeyId)
  expect(data).not.toContain(storageInput.secretAccessKey)
  expect(vault.size).toBe(2)
})

it('keeps the last checked destination on invalid settings, wrong credentials, unreadable or undeletable probes', async () => {
  const { service, id, host, vault } = fixture()
  const mock = await localS3(host)
  cleanup.push(mock.close)
  service.register(own)
  expect(await service.configureRelay(storageInput)).toMatchObject({ ok: true })
  const previous = service.settings(id)
  for (const [field, value, failure] of [
    ['endpoint', 'https://user:pass@example.org', 'endpoint'], ['region', '', 'endpoint'], ['bucket', '../bucket', 'bucket'],
    ['accessKeyId', ' ', 'credentials'], ['secretAccessKey', 'incorrect', 'credentials'],
  ] as const) {
    expect(await service.configureRelay({ ...storageInput, [field]: value })).toEqual({ ok: false, failure })
  }
  for (const [error, failure] of [['bucket', 'bucket'], ['permission', 'permission'], ['read', 'read'], ['public', 'permission'],
    ['wrong-endpoint', 'endpoint'], ['public-acl', 'permission'], ['versioning', 'bucket'], ['conflict', 'endpoint'], ['delete', 'delete']] as const) {
    mock.state.error = error
    expect(await service.configureRelay({ ...storageInput, bucket: 'other' })).toEqual({ ok: false, failure })
    if (error !== 'delete') expect(mock.objects.size).toBe(1)
    if (error === 'conflict') expect(mock.calls.at(-1)).toMatch(/^PUT /)
  }
  expect(service.settings(id)).toEqual(previous)
  expect(vault.size).toBe(2)
})

it.each([true, false])('recovers the original shared bucket across replacement and restart (dedicated relay %s)', async dedicated => {
  const { service, input, id, host, start, vault } = fixture()
  const mock = await localS3(host)
  cleanup.push(mock.close)
  mock.state.error = 'unsupported'
  expect(await service.configureRelay(storageInput)).toMatchObject({ ok: true })
  const scoped = dedicated ? { setup: vi.fn<MediaRelay['setup']>().mockRejectedValue(new Error('unused')), put: vi.fn(), remove: vi.fn() } : undefined
  const submit = vi.fn(own.submit)
  const controller = new AbortController()
  const inspect = vi.fn(own.inspect).mockImplementationOnce(async () => {
    controller.abort()
    return { state: 'processing' }
  })
  const plugin = { ...own, submit, inspect }
  service.register(plugin, scoped)
  expect(await service.configure(id, own.id, { token: 'adapter-key' }, false, dedicated)).toMatchObject({ shared: true })
  await service.prepare({ ...input, signal: controller.signal }).catch(() => undefined)
  expect(submit).toHaveBeenCalledOnce()
  const upload = submit.mock.calls[0]![1]
  expect(upload.source === 'url' && upload.url).toContain('X-Amz-Signature=')
  expect(mock.objects.size).toBe(2)
  expect(await service.configureRelay({ ...storageInput, bucket: 'replacement' })).toMatchObject({ ok: true })
  expect(vault.size).toBe(4)
  await service.dispose()
  const resumed = start()
  resumed.register(plugin, scoped)
  await resumed.prepare(input)
  expect(submit).toHaveBeenCalledOnce()
  expect(mock.calls.at(-1)).toMatch(/^DELETE pictures\.objects\.local/)
  expect(mock.objects.size).toBe(1)
  expect(vault.size).toBe(3)
  expect(JSON.stringify(resumed.list())).not.toContain('X-Amz')
  if (scoped) expect(scoped.setup).not.toHaveBeenCalled()
})

it('retries a failed shared object deletion after restart without submitting again', async () => {
  const { service, start, id, input, host, database } = fixture({ cleanupMs: 60_000 })
  const mock = await localS3(host)
  cleanup.push(mock.close)
  const submit = vi.fn(own.submit)
  const warn = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
  cleanup.push(() => { warn.mockRestore() })
  service.register({ ...own, submit })
  expect(await service.configureRelay(storageInput)).toMatchObject({ ok: true })
  await service.configure(id, own.id, { token: 'adapter-key' })
  mock.state.error = 'delete'
  await service.prepare(input)
  expect(service.list()[0]?.state).toBe('ready')
  expect(mock.objects.size).toBe(2)
  expect(JSON.stringify(warn.mock.calls)).not.toContain(storageInput.secretAccessKey)
  await service.dispose()
  mock.state.error = ''
  await start().cleanup()
  expect(mock.objects.size).toBe(1)
  expect(submit).toHaveBeenCalledOnce()
  expect(database.read(db => db.all('SELECT * FROM media_review_objects'))).toEqual([])
})

it('shares the checked store with reference videos and leaves direct file adapters independent', async () => {
  const { service, connection, id, mediaObjectId, host, input } = fixture()
  const mock = await localS3(host)
  cleanup.push(mock.close)
  service.register({ ...own, limits: { ...limits, video: { formats: ['image/png'], maxBytes: 32 } } })
  expect(await service.configureRelay({ ...storageInput, style: 'path' })).toMatchObject({ ok: true })
  await service.configure(id, own.id, { token: 'adapter-key' })
  const relay = service.videoRelay(connection, model)!
  expect(await relay.put('video-test', mediaObjectId, input.signal)).toContain('/pictures/hua-relay/')
  await service.configureRelay({ ...storageInput, bucket: 'another' })
  await relay.remove('video-test')
  expect(mock.calls.at(-1)).toMatch(/^DELETE objects\.local:9000\/pictures\//)
  service.register(adapter)
  await expect(service.configure(id, adapter.id, {}, false, true)).rejects.toThrow(ReviewError)
  const before = mock.calls.length
  await service.configure(id, adapter.id, {})
  await service.prepare(input)
  expect(mock.calls).toHaveLength(before)
})

function trackedRelay() {
  return {
    setup: vi.fn<MediaRelay['setup']>(async () => {}),
    put: vi.fn<MediaRelay['put']>(async () => 'https://relay.invalid/source'),
    remove: vi.fn<MediaRelay['remove']>(async () => {}),
  }
}

it.each([true, false])('checks the current candidate by name and reuses the original relay after changing bucket, mode and candidate (shared %s)', async shared => {
  const { service, input, connection, id, host, start, vault } = fixture()
  const other = { ...connection, id: newConnectionId() }
  host.connections = { list: () => [connection, other] }
  const mock = await localS3(host)
  cleanup.push(mock.close)
  const dedicated = trackedRelay()
  const controller = new AbortController()
  const find = vi.fn(own.find)
  const submit = vi.fn(own.submit).mockImplementationOnce(async () => {
    controller.abort()
    throw new ReviewError('transient')
  })
  const plugin = { ...own, submit, find }
  service.register(plugin, dedicated)
  expect(await service.configureRelay(storageInput)).toMatchObject({ ok: true })
  await service.configure(id, own.id, { token: 'original-token', group: 'original' }, false, shared)
  await service.configure(other.id, own.id, { token: 'other-token' }, false, !shared)
  await expect(service.prepare({ ...input, signal: controller.signal })).rejects.toThrow()
  expect(service.list()[0]?.state).toBe('submitting')
  await service.configure(id, own.id, { token: 'new-token', group: 'replacement' }, false, !shared)
  expect(await service.configureRelay({ ...storageInput, bucket: 'replacement' })).toMatchObject({ ok: true })
  await service.dispose()
  const resumed = start()
  resumed.register(plugin, dedicated)
  await resumed.prepare({ ...input, candidates: () => [other] })
  expect(find).toHaveBeenCalledExactlyOnceWith(expect.anything(), submit.mock.calls[0]![1].name)
  expect(find.mock.calls[0]![0].settings.token).toBe('other-token')
  expect(submit.mock.calls[1]![0].settings.token).toBe('other-token')
  expect(submit).toHaveBeenCalledTimes(2)
  expect(submit.mock.calls[1]![1]).toMatchObject({ name: submit.mock.calls[0]![1].name })
  if (shared) {
    expect(dedicated.put).not.toHaveBeenCalled()
    expect(dedicated.remove).not.toHaveBeenCalled()
    const uploads = mock.calls.filter(call => call.startsWith('PUT ') && call.includes('/hua-relay/') && !call.includes('/check-'))
    expect(uploads).toHaveLength(2)
    expect(uploads.every(call => call.startsWith('PUT pictures.'))).toBe(true)
  } else {
    expect(dedicated.put).toHaveBeenCalledTimes(2)
    expect(dedicated.put.mock.calls[1]![0].settings).toMatchObject({ token: 'original-token', group: 'original' })
    expect(dedicated.remove).toHaveBeenCalledExactlyOnceWith(expect.anything(), submit.mock.calls[0]![1].name)
    expect(dedicated.remove.mock.calls[0]![0].settings).toMatchObject({ token: 'original-token', group: 'original' })
  }
  expect(mock.objects.size).toBe(1)
  expect([...vault.values()].join()).not.toContain('original-token')
  expect(vault.size).toBe(4)
})

it.each(['disabled', 'refused'] as const)('reclaims the original bucket independently of provider deletion (%s)', async mode => {
  const { service, host, input, id, database, start, vault } = fixture()
  const mock = await localS3(host)
  cleanup.push(mock.close)
  mock.state.error = 'lifecycle'
  const controller = new AbortController()
  const remove = vi.fn<NonNullable<ReviewAdapter['remove']>>().mockRejectedValue(new ReviewError('permission_denied'))
  const disable = service.register({ ...own, remove, inspect: async () => {
    controller.abort()
    return { state: 'processing' }
  } })
  expect(await service.configureRelay(storageInput)).toMatchObject({ ok: true })
  await service.configure(id, own.id, { token: 'adapter-token' })
  await expect(service.prepare({ ...input, signal: controller.signal })).rejects.toThrow()
  database.transaction(db => { service.release(db, input.taskId) })
  const item = service.list()[0]!
  expect(item.state).toBe('processing')
  mock.state.error = 'delete'
  using warning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
  if (mode === 'disabled') disable()
  else await expect(service.remove(item.id, true)).rejects.toMatchObject({ failure: 'permission_denied' })
  const deletion = service.remove(item.id, false)
  // 中转删除尚未返回时退出也不能在下次启动时删除厂商副本。
  expect(service.list()).toEqual([])
  await deletion
  expect(warning).toHaveBeenCalled()
  expect(service.list()).toEqual([])
  expect(remove).toHaveBeenCalledTimes(mode === 'disabled' ? 0 : 1)
  mock.state.error = ''
  expect(await service.configureRelay({ ...storageInput, bucket: 'replacement' })).toMatchObject({ ok: true })
  expect(vault.size).toBe(4)
  await service.dispose()
  const resumed = start()
  resumed.register({ ...own, remove })
  await resumed.cleanup()
  expect(remove).toHaveBeenCalledTimes(mode === 'disabled' ? 0 : 1)
  expect(mock.calls.at(-1)).toMatch(/^DELETE pictures\./)
  expect([...mock.objects]).toEqual([['user-file', 'untouched']])
  expect(database.read(db => db.all('SELECT * FROM media_review_objects'))).toEqual([])
  expect(database.read(db => db.all('SELECT * FROM media_review_routes'))).toEqual([])
  expect(vault.size).toBe(3)
})

it.each([true, false])('isolates a shared 403 from the verified binding and preserves real review errors (late %s)', async late => {
  const { service, host, input, id } = fixture()
  const mock = await localS3(host)
  cleanup.push(mock.close)
  const dedicated = trackedRelay()
  const submit = vi.fn(own.submit)
  service.register({ ...own, submit }, dedicated)
  expect(await service.configureRelay(storageInput)).toMatchObject({ ok: true })
  await service.configure(id, own.id, { token: 'adapter-token' }, false, true)
  const blocked = Promise.withResolvers<Response>()
  const started = Promise.withResolvers<undefined>()
  const request = host.transport.request
  host.transport = { request: vi.fn(request).mockImplementationOnce(() => {
    started.resolve(undefined)
    return blocked.promise
  }) }
  const failure = expect(service.prepare(input)).rejects.toMatchObject({ failure: 'permission_denied' })
  await started.promise
  if (late) await service.configure(id, own.id, undefined, false, false)
  blocked.resolve(new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 }))
  await failure
  expect(await service.configureRelay({ ...storageInput, bucket: 'replacement' })).toMatchObject({ ok: true })
  expect(service.settings(id)).toMatchObject({ available: true, failure: null })
  await service.prepare({ ...input, taskId: newGenTaskId() })
  expect(submit).toHaveBeenCalledOnce()
  expect(dedicated.put).toHaveBeenCalledTimes(Number(late))
  submit.mockRejectedValueOnce(new ReviewError('auth_failed'))
  await expect(service.prepare({ ...input, taskId: newGenTaskId(), media: [
    { ...input.media[0]!, mediaObjectId: newMediaObjectId() },
  ] })).rejects.toMatchObject({ failure: 'auth_failed' })
  expect(await service.configureRelay(storageInput)).toMatchObject({ ok: true })
  expect(service.settings(id)).toMatchObject({ available: false, failure: 'auth_failed' })
})

it.each([true, false])('recovers reference video cleanup by key after switching relay and disabling the adapter (shared %s)', async shared => {
  const { service, host, input, id, connection, mediaObjectId, start, vault, database } = fixture()
  const mock = await localS3(host)
  cleanup.push(mock.close)
  const dedicated = trackedRelay()
  const plugin = { ...own, limits: { ...limits, video: { formats: ['image/png'], maxBytes: 32 } } }
  service.register(plugin, dedicated)
  expect(await service.configureRelay(storageInput)).toMatchObject({ ok: true })
  await service.configure(id, own.id, { token: 'original-token' }, false, shared)
  await service.videoRelay(connection, model)!.put('video-original', mediaObjectId, input.signal)
  await service.configure(id, own.id, { token: 'new-token' }, false, !shared)
  expect(await service.configureRelay({ ...storageInput, bucket: 'replacement' })).toMatchObject({ ok: true })
  await service.dispose()
  const resumed = start()
  expect(resumed.videoRelay(connection, model)).toBeUndefined()
  await resumed.removeVideoRelay('video-original')
  if (shared) {
    expect(mock.calls.at(-1)).toMatch(/^DELETE pictures\./)
    expect([...mock.objects]).toEqual([['user-file', 'untouched']])
  }
  resumed.register(plugin, dedicated)
  await resumed.cleanup()
  expect(dedicated.remove).toHaveBeenCalledTimes(shared ? 0 : 1)
  if (!shared) expect(dedicated.remove.mock.calls[0]![0].settings.token).toBe('original-token')
  expect(database.read(db => db.all('SELECT * FROM media_review_objects'))).toEqual([])
  expect(database.read(db => db.all('SELECT * FROM media_review_routes'))).toEqual([])
  expect(vault.size).toBe(3)
})

it('joins overlapping cleanup, cancels DELETE and waits for settlement before shutdown', async () => {
  const { service, host, input, id, start, database } = fixture()
  const mock = await localS3(host)
  cleanup.push(mock.close)
  service.register(own)
  expect(await service.configureRelay(storageInput)).toMatchObject({ ok: true })
  await service.configure(id, own.id, { token: 'adapter-token' })
  mock.state.error = 'delete'
  using warning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
  await service.prepare(input)
  expect(warning).toHaveBeenCalled()
  const blocked = Promise.withResolvers<Response>()
  const started = Promise.withResolvers<AbortSignal>()
  const request = host.transport.request
  const remove = vi.fn<ReviewHost['transport']['request']>((_input, init) => {
    started.resolve(init!.signal!)
    return blocked.promise
  })
  host.transport = { request: remove }
  const first = service.cleanup()
  const signal = await started.promise
  const second = service.cleanup()
  const stopped = vi.fn()
  const disposal = service.dispose().then(stopped)
  try {
    await new Promise(resolve => setImmediate(resolve))
    expect(remove).toHaveBeenCalledOnce()
    expect(signal.aborted).toBe(true)
    expect(stopped).not.toHaveBeenCalled()
  } finally {
    blocked.resolve(new Response())
    await Promise.all([first, second, disposal])
  }
  expect(database.read(db => db.all('SELECT cleanup FROM media_review_objects'))).toEqual([{ cleanup: 1 }])
  host.transport = { request }
  mock.state.error = ''
  await start().cleanup()
  expect(mock.objects.size).toBe(1)
  expect(database.read(db => db.all('SELECT * FROM media_review_objects'))).toEqual([])
})

it('cleans the original dedicated source after a processing review switches to shared storage', async () => {
  const { service, input, id, host, start } = fixture()
  const mock = await localS3(host)
  cleanup.push(mock.close)
  const dedicated = trackedRelay()
  const submit = vi.fn(own.submit)
  const controller = new AbortController()
  service.register({ ...own, submit, inspect: async () => {
    controller.abort()
    return { state: 'processing' }
  } }, dedicated)
  await service.configure(id, own.id, { token: 'first-token' })
  await expect(service.prepare({ ...input, signal: controller.signal })).rejects.toThrow()
  expect(service.list()[0]?.state).toBe('processing')
  expect(await service.configureRelay(storageInput)).toMatchObject({ ok: true })
  await service.configure(id, own.id, undefined, false, true)
  await service.dispose()
  const resumed = start()
  resumed.register({ ...own, submit }, dedicated)
  await resumed.prepare(input)
  expect(submit).toHaveBeenCalledOnce()
  expect(dedicated.remove).toHaveBeenCalledExactlyOnceWith(expect.anything(), submit.mock.calls[0]![1].name)
})

it('checks acceptance before failing a retry when the original dedicated relay is missing', async () => {
  const { service, input, id, start } = fixture()
  const controller = new AbortController()
  const submit = vi.fn(own.submit).mockImplementationOnce(async () => {
    controller.abort()
    throw new ReviewError('transient')
  })
  service.register({ ...own, submit }, trackedRelay())
  await service.configure(id, own.id, { token: 'first-token' })
  await expect(service.prepare({ ...input, signal: controller.signal })).rejects.toThrow()
  await service.dispose()
  const resumed = start()
  const find = vi.fn(own.find)
  const fallback = vi.fn<plugin.ReviewRelay>()
  resumed.register({ ...own, submit, find })
  resumed.registerRelay(fallback)
  await expect(resumed.prepare(input)).rejects.toMatchObject({ failure: 'source_unreachable' })
  expect(find).toHaveBeenCalledExactlyOnceWith(expect.anything(), submit.mock.calls[0]![1].name)
  expect(submit).toHaveBeenCalledOnce()
  expect(fallback).not.toHaveBeenCalled()
})

it.each(['dedicated', 'shared', 'fallback'])('uses repaired credentials on manual retry with %s relay', async mode => {
  const { service, host, database, input, id, vault, start } = fixture()
  const dedicated = trackedRelay()
  const relay = mode === 'dedicated' ? dedicated : undefined
  const fallback: plugin.ReviewRelay = async () => ({ url: 'https://temporary.invalid/file', dispose: async () => {} })
  if (mode === 'shared') {
    const mock = await localS3(host)
    cleanup.push(mock.close)
    expect(await service.configureRelay(storageInput)).toMatchObject({ ok: true })
  }
  const find = vi.fn(own.find)
  const submit = vi.fn<ReviewAdapter['submit']>(async context => {
    if (context.settings.token !== 'repaired-token') throw new ReviewError('auth_failed')
    return 'remote'
  })
  const plugin = { ...own, find, submit }
  service.register(plugin, relay)
  if (mode === 'fallback') service.registerRelay(fallback)
  await service.configure(id, own.id, { token: 'bad-token' })
  await expect(service.prepare(input)).rejects.toMatchObject({ failure: 'auth_failed' })
  database.transaction(db => { service.release(db, input.taskId) })
  await service.configure(id, own.id, { token: 'repaired-token' })
  const row = service.registrations()[0]!
  expect(row.canRetry).toBe(true)
  service.retry(row.id)
  await service.dispose()
  const resumed = start()
  resumed.register(plugin, relay)
  if (mode === 'fallback') resumed.registerRelay(fallback)
  await vi.waitFor(() => { expect(resumed.list()[0]?.state).toBe('ready') })
  const name = submit.mock.calls[0]![1].name
  expect(find).toHaveBeenCalledExactlyOnceWith(expect.anything(), name)
  expect(find.mock.calls[0]![0].settings.token).toBe('repaired-token')
  expect(submit).toHaveBeenCalledTimes(2)
  expect(submit.mock.calls[1]![1].name).toBe(name)
  if (relay) {
    const second = dedicated.put.mock.calls[1]!
    expect(second[0].settings.token).toBe('repaired-token')
    expect(second[1]).not.toBe(name)
    expect(dedicated.remove.mock.calls.map(call => call[1])).toEqual([second[1]])
  }
  await resumed.cleanup()
  if (relay) expect(dedicated.remove.mock.calls[1]![1]).toBe(name)
  expect(database.read(db => db.all('SELECT * FROM media_review_routes'))).toEqual([])
  expect([...vault.values()].join()).not.toContain('bad-token')
})

it('checks the name then uploads to the repaired bucket after a shared 403 before submission', async () => {
  const { service, host, input, database, id } = fixture()
  const mock = await localS3(host)
  cleanup.push(mock.close)
  const find = vi.fn(own.find)
  const submit = vi.fn(own.submit)
  service.register({ ...own, find, submit })
  expect(await service.configureRelay(storageInput)).toMatchObject({ ok: true })
  await service.configure(id, own.id, { token: 'review-token' })
  mock.state.error = 'permission'
  await expect(service.prepare(input)).rejects.toMatchObject({ failure: 'permission_denied' })
  database.transaction(db => { service.release(db, input.taskId) })
  const item = service.list()[0]!
  expect(item.attempts).toBe(0)
  mock.state.error = ''
  expect(await service.configureRelay({ ...storageInput, bucket: 'repaired' })).toMatchObject({ ok: true })
  mock.calls.length = 0
  service.retry(item.id)
  await vi.waitFor(() => { expect(service.list()[0]?.state).toBe('ready') })
  expect(find).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'hua-' + item.id)
  expect(submit).toHaveBeenCalledOnce()
  expect(mock.calls.every(call => !call.includes('pictures.'))).toBe(true)
  expect(mock.calls.some(call => call.startsWith('PUT repaired.'))).toBe(true)
})

it.each(['processing', 'unknown'])('keeps an accepted %s review across token rotation', async state => {
  const { service, input, id } = fixture()
  const controller = new AbortController()
  const submit = vi.fn<ReviewAdapter['submit']>(async () => {
    if (state === 'unknown') {
      controller.abort()
      throw new ReviewError('transient')
    }
    return 'accepted'
  })
  const find = vi.fn<ReviewAdapter['find']>(async context => {
    if (context.settings.token !== 'new-token') throw new ReviewError('auth_failed')
    return 'accepted'
  })
  const inspect = vi.fn<ReviewAdapter['inspect']>(async (context, remote) => {
    if (state === 'processing' && !controller.signal.aborted) {
      controller.abort()
      return { state: 'processing' }
    }
    if (context.settings.token !== 'new-token') throw new ReviewError('auth_failed')
    return { state: 'ready', ref: 'asset://' + remote }
  })
  const dedicated = trackedRelay()
  service.register({ ...own, submit, inspect, find }, dedicated)
  await service.configure(id, own.id, { token: 'old-token' })
  await expect(service.prepare({ ...input, signal: controller.signal })).rejects.toThrow()
  await service.configure(id, own.id, { token: 'new-token' })
  await service.prepare(input)
  expect(service.list()[0]).toMatchObject({ state: 'ready', ref: 'asset://accepted' })
  expect(find).toHaveBeenCalledTimes(Number(state === 'unknown'))
  expect(submit).toHaveBeenCalledOnce()
  expect(dedicated.put).toHaveBeenCalledOnce()
})

it.each(['rotated', 'deleted', 'revoked'])('reclaims dedicated review and video files after the connection is %s', async mode => {
  const { service, input, id, connection, host, mediaObjectId, database, vault, request } = fixture()
  const controller = new AbortController()
  const dedicated = trackedRelay()
  service.register({ ...own, limits: { ...limits, video: { formats: ['image/png'], maxBytes: 32 } }, inspect: async () => {
    controller.abort()
    return { state: 'processing' }
  } }, dedicated)
  await service.configure(id, own.id, { token: 'first-token', group: 'first' })
  await service.videoRelay(connection, model)!.put('video-original', mediaObjectId, input.signal)
  await expect(service.prepare({ ...input, signal: controller.signal })).rejects.toThrow()
  database.transaction(db => { service.release(db, input.taskId) })
  const row = service.list()[0]!
  host.connections = { list: () => mode === 'deleted' ? [] : [{ ...connection, secretRef: 'REPLACED' }] }
  vault.delete('TEST_KEY')
  if (mode !== 'deleted') await service.configure(id, own.id, { token: 'new-token', group: 'replacement' })
  if (mode === 'deleted') {
    dedicated.remove.mockImplementation(async context => {
      await context.transport.request('https://relay.invalid/files', { method: 'DELETE' })
    })
  }
  if (mode === 'revoked') {
    dedicated.remove.mockImplementation(async context => {
      if (context.settings.token === 'first-token') throw new ReviewError('auth_failed')
    })
  }
  using warning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
  await service.remove(row.id, mode !== 'deleted')
  await service.removeVideoRelay('video-original')
  await service.cleanup()
  const removed = dedicated.remove.mock.calls.filter(([context]) => context.settings.token === (mode === 'revoked' ? 'new-token' : 'first-token'))
  expect(removed.map(([, key]) => key)).toEqual(['hua-' + row.id, 'video-original'])
  expect(removed.every(([context]) => context.settings.group === 'first')).toBe(true)
  expect(warning).not.toHaveBeenCalled()
  expect(database.read(db => db.all('SELECT * FROM media_review_routes'))).toEqual([])
  if (mode === 'deleted') {
    expect(request).toHaveBeenCalledTimes(2)
    for (const [input] of request.mock.calls) {
      expect(input).toMatchObject({ method: 'DELETE', redirect: 'error' })
      expect(input instanceof Request && input.headers.has('authorization')).toBe(false)
    }
  } else expect([...vault.values()].join()).not.toContain('first-token')
})

it.each(['network', '503'])('backs off on shared relay %s interruption without a second submission', async fault => {
  const { service, input, host, id } = fixture()
  const mock = await localS3(host)
  cleanup.push(mock.close)
  const submit = vi.fn(own.submit)
  service.register({ ...own, submit })
  expect(await service.configureRelay(storageInput)).toMatchObject({ ok: true })
  await service.configure(id, own.id, { token: 'review-token' })
  const request = vi.fn(host.transport.request)
  host.transport = { request }
  if (fault === 'network') request.mockRejectedValueOnce(new TypeError('fetch failed'))
  else request.mockResolvedValueOnce(new Response('', { status: 503 }))
  await service.prepare(input)
  expect(service.list()[0]).toMatchObject({ state: 'ready', attempts: 1 })
  expect(submit).toHaveBeenCalledOnce()
  expect(service.settings(id).available).toBe(true)
})

it.each([true, false])('checks acceptance before changing relay and retries old bucket deletion independently (accepted %s)', async accepted => {
  const { service, host, database, input, id, start } = fixture()
  const mock = await localS3(host)
  cleanup.push(mock.close)
  const dedicated = trackedRelay()
  const submit = vi.fn(own.submit).mockRejectedValueOnce(new ReviewError('upload_timeout'))
  const find = vi.fn<ReviewAdapter['find']>(async () => accepted ? 'accepted' : undefined)
  const plugin = { ...own, find, submit }
  service.register(plugin, dedicated)
  expect(await service.configureRelay(storageInput)).toMatchObject({ ok: true })
  await service.configure(id, own.id, { token: 'original-token' }, false, true)
  await expect(service.prepare(input)).rejects.toMatchObject({ failure: 'upload_timeout' })
  database.transaction(db => { service.release(db, input.taskId) })
  await service.configure(id, own.id, { token: 'repaired-token' }, false, false)
  mock.state.error = 'delete'
  using warning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
  service.retry(service.list()[0]!.id)
  await vi.waitFor(() => { expect(service.list()[0]?.state).toBe('ready') })
  await service.cleanup()
  expect(warning).toHaveBeenCalledWith(expect.anything(), { code: 'HUA_MEDIA_REVIEW_RELAY' })
  expect(find.mock.calls[0]![0].settings.token).toBe('repaired-token')
  expect(submit).toHaveBeenCalledTimes(accepted ? 1 : 2)
  expect(dedicated.put).toHaveBeenCalledTimes(accepted ? 0 : 1)
  expect(mock.objects.size).toBe(2)
  await service.dispose()
  mock.state.error = ''
  await start().cleanup()
  expect([...mock.objects]).toEqual([['user-file', 'untouched']])
  expect(database.read(db => db.all('SELECT * FROM media_review_routes'))).toEqual([])
})

it.each([own, adapter])('resumes an accepted review when the $credential keychain stops before the Host', async plugin => {
  const { service, id, host, input, start, mediaObjectId } = fixture()
  const lookup = vi.spyOn(host.credentials, 'resolve')
  const submit = vi.fn(async () => {
    lookup.mockRejectedValue(new HarnessError('storage unavailable', 'HUA_KEYCHAIN_STORAGE_UNAVAILABLE'))
    return 'accepted'
  })
  const registration = { ...plugin, source: 'file' as const, submit }
  service.register(registration)
  await service.configure(id, plugin.id, plugin === own ? { token: 'own-key' } : {})
  const work = expect(service.prepare(input)).rejects.toBeInstanceOf(Error)
  await vi.waitFor(() => { expect(service.list()[0]?.failure).toBeTruthy() })
  expect(service.list()).toMatchObject([{ state: 'processing', remote_id: 'accepted', failure: 'transient', tasks: [input.taskId] }])
  expect(service.settings(id).available).toBe(true)
  await service.dispose()
  await work
  lookup.mockRestore()
  const restarted = start()
  restarted.register(registration)
  expect((await restarted.prepare(input)).references.get(mediaObjectId)).toBe('asset://accepted')
  expect(submit).toHaveBeenCalledOnce()
})

it.each([own, adapter])('fails a review with a missing $credential key', async plugin => {
  const { service, id, host, input } = fixture()
  const submit = vi.fn(plugin.submit)
  service.register({ ...plugin, source: 'file', submit })
  await service.configure(id, plugin.id, plugin === own ? { token: 'own-key' } : {})
  host.credentials.resolve = async () => undefined
  await expect(service.prepare(input)).rejects.toMatchObject({ failure: 'auth_failed' })
  expect(service.settings(id)).toMatchObject({ available: false, failure: 'auth_failed' })
  expect(submit).not.toHaveBeenCalled()
})

it('retries shared relay keychain unavailability before the first submission', async () => {
  const { service, id, host, input } = fixture()
  const mock = await localS3(host)
  cleanup.push(mock.close)
  const submit = vi.fn(own.submit)
  service.register({ ...own, submit })
  expect(await service.configureRelay(storageInput)).toMatchObject({ ok: true })
  await service.configure(id, own.id, { token: 'own-key' })
  const resolve = host.credentials.resolve
  let interrupted = false
  host.credentials.resolve = async ref => {
    if (!interrupted && ref.startsWith('HUA_RELAY_')) {
      interrupted = true
      throw new HarnessError('storage unavailable', 'HUA_KEYCHAIN_STORAGE_UNAVAILABLE')
    }
    return resolve(ref)
  }
  await service.prepare(input)
  expect(interrupted).toBe(true)
  expect(submit).toHaveBeenCalledOnce()
})

it('polls an accepted review with the repaired token when the previous query fails late', async () => {
  const { service, id, input } = fixture()
  const pending = Promise.withResolvers<Inspection>()
  const started = Promise.withResolvers<undefined>()
  const inspect = vi.fn(own.inspect).mockImplementationOnce(() => {
    started.resolve(undefined)
    return pending.promise
  })
  const submit = vi.fn(own.submit)
  service.register({ ...own, inspect, submit }, trackedRelay())
  await service.configure(id, own.id, { token: 'old-token' })
  const work = service.prepare(input)
  await started.promise
  await service.configure(id, own.id, { token: 'new-token' })
  pending.reject(new ReviewError('auth_failed'))
  await work
  expect(inspect.mock.calls[1]![0].settings.token).toBe('new-token')
  expect(submit).toHaveBeenCalledOnce()
  expect(service.settings(id).available).toBe(true)
})

it.each(relayAdapters)('resumes a $credential Ark relay binding without resubmitting a reviewed image', async relay => {
  const { service, start, id, input, connection, host, request, mediaObjectId, vault } = fixture({}, 512)
  const model = 'video/volcengine/doubao-seedance-2-0-260128'
  const record = { ...connection, vendor: 'volcengine', format: 'volcengine-ark', models: [model] }
  host.connections = { list: () => [record] }
  const sent: Request[] = []
  request.mockImplementation(async (url, init) => {
    const call = new Request(url, init)
    sent.push(call)
    switch (new URL(call.url).searchParams.get('Action')) {
      case 'ListAssetGroups': return Response.json({ Result: { Items: [{ Name: 'hua-assets', Id: 'group' }] } })
      case 'CreateAsset': return Response.json({ Result: { Id: 'registered' } })
      case 'GetAsset': return Response.json({ Result: { Status: 'Active' } })
      default: return new Response(null, { status: 404 })
    }
  })
  const ownKey = relay.credential === 'own'
  const fields = { reviewPath: '/review', ...(ownKey && { reviewSecret: 'registration-token' }) }
  service.register(relay)
  service.registerRelay(async () => ({ url: 'https://temporary.invalid/image', dispose: async () => {} }))
  const result = await service.configure(id, relay.id, fields)
  expect(result.available).toBe(true)
  expect(JSON.stringify(result)).not.toContain('registration-token')
  expect(vault.size).toBe(ownKey ? 2 : 1)
  await service.dispose()
  const restarted = start()
  restarted.register(relay)
  restarted.registerRelay(async () => ({ url: 'https://temporary.invalid/image', dispose: async () => {} }))
  await restarted.configure(id, relay.id)
  const prepared = await restarted.prepare({ ...input, model })
  expect(prepared.references.get(mediaObjectId)).toBe('asset://registered')
  await restarted.prepare({ ...input, model, taskId: newGenTaskId() })
  expect(sent.filter(call => call.url.includes('Action=CreateAsset'))).toHaveLength(1)
  for (const call of sent) {
    expect(call.url.startsWith(record.baseUrl + '/review?Action=')).toBe(true)
    expect(call.headers.get('authorization')).toBe('Bearer ' + (ownKey ? 'registration-token' : 'connection-token'))
    expect(call.redirect).toBe('error')
  }
})

it('shares the built-in Ark callers and registration across relay disablement and a Host restart', async () => {
  const { host, request, input, vault, mediaObjectId } = fixture({}, 512)
  const db = openTestDatabase()
  cleanup.push(db.cleanup)
  vi.stubEnv('HUA_MODEL_MODE', 'real')
  vi.stubGlobal('fetch', request)
  cleanup.push(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })
  const baseUrl = 'https://mirror.example.test/api/v3'
  const declaration = { apiVersion: 1, id: 'mirror', name: 'Mirror', protocol: 'volcengine', baseUrl } as const
  const format = ark.VOLCENGINE_ARK_FORMAT
  const image = ark.volcengineSeedreamProSpec.key
  const video = ark.volcengineSeedance20Spec.key
  const builtIn = { id: 'volcengine', name: 'Volcengine · 火山方舟', module: '@hua/generation-volcengine-ark' }
  const reviewModule = '@hua/media-review-volcengine'
  const relay = relayAdapters[0]
  const start = async () => {
    const ctx = new Context()
    cleanup.push(() => ctx.fiber.dispose())
    ctx.provide('huaDb', db.database)
    ctx.provide('generation', new HuaGenerationService())
    ctx.provide('credentials', { ...host.credentials, describe: async () => ({ configured: true }) })
    ctx.provide('mediaStore', host.mediaStore)
    await ctx.plugin(connections, { reservedVendors: [builtIn] })
    await ctx.plugin(plugin, { reservedAdapters: [{ module: reviewModule, id: relay.id, name: relay.name }] })
    const mount = (module: string, apply: (child: Context) => void) => ctx.plugin({
      inject: ['connections', 'generation', 'mediaReview'],
      apply(child: Context) {
        Object.assign(child.fiber, { entry: { options: { name: module } } })
        apply(child)
      },
    })
    for (const change of [{ id: builtIn.id }, { name: '  VOLCENGINE · 火山方舟  ' }]) {
      expect(() => ctx.connections.registerGenerationVendor({ ...declaration, ...change })).toThrow()
    }
    for (const change of [{ id: relay.id }, { name: relay.name }, { id: relay.id, name: relay.name }]) {
      expect(() => ctx.mediaReview.register({ ...adapter, ...change })).toThrow(ReviewError)
    }
    await mount(builtIn.module, ark.apply)
    await mount(reviewModule, reviewArk.apply)
    ctx.mediaReview.registerRelay(async () => ({ url: 'https://temporary.invalid/image', dispose: async () => {} }))
    const enable = () => mount('@local/mirror', child => {
      child.effect(() => child.connections.registerGenerationVendor(declaration), 'mirror')
    })
    const mounted = await enable()
    const remote: unknown = ctx.get('connectionsRemote')
    if (!(remote instanceof connections.ConnectionsRemoteController)) throw new Error('Missing connection controller')
    const select = (kind: 'image' | 'video') => ctx.connections.select({
      kind, source: 'byok', model: kind === 'image' ? image : video,
    })
    return { ctx, remote, select, mounted, enable }
  }
  const { ctx, remote, select, mounted, enable } = await start()
  expect(ctx.mediaReview.reviewedVendors()).toContainEqual({ module: '@local/mirror', id: 'mirror' })
  const offers = remote.vendors().find(item => item.id === 'mirror')!.offers
  expect(offers.map(item => [item.kind, item.baseUrl])).toEqual([['image', baseUrl], ['video', baseUrl]])
  const saved = await remote.upsert({
    vendor: 'mirror', upstream: 'Mirror', kind: 'image', format, models: [], source: 'byok', baseUrl, secret: 'relay-key',
    companion: { kind: 'video', format, models: [] },
  })
  expect(saved.channel).toBe('relay')
  const record = select('video')
  expect(record.secretRef).toBe(select('image').secretRef)
  const sent: Request[] = []
  request.mockImplementation(async (url, init) => {
    const req = new Request(url, init)
    sent.push(req)
    const target = new URL(req.url)
    switch (target.searchParams.get('Action')) {
      case 'ListAssetGroups': return Response.json({ Result: { Items: [{ Name: 'hua-assets', Id: 'group' }] } })
      case 'CreateAsset': return Response.json({ Result: { Id: 'registered' } })
      case 'GetAsset': return Response.json({ Result: { Status: 'Active' } })
    }
    if (target.pathname.endsWith('/images/generations')) return Response.json({
      data: [{ url: 'https://media.example.test/output.png', size: '2048x2048' }],
      usage: { generated_images: 1, output_tokens: 100, total_tokens: 100 },
    })
    if (target.pathname.endsWith('/tasks')) return Response.json({ id: 'cgt-video' })
    if (target.pathname.endsWith('/tasks/cgt-video')) return Response.json({ id: 'cgt-video', status: 'running' })
    return new Response(null, { status: 404 })
  })
  const resolver = createGenerationRouteResolver(ctx.connections, ctx.credentials, host.transport, input.signal)
  for (const kind of ['image', 'video'] as const) {
    const route = await resolver.resolve(select(kind), newGenTaskId(), 'attempt', input.signal)
    const task = ctx.generation.validate({ model: kind === 'image' ? image : video, params: { prompt: 'sunrise' } })
    const result = await ctx.generation.submit(task, route)
    if (kind === 'image') expect(result.status).toBe('succeeded')
    else {
      expect(result).toMatchObject({ status: 'running', providerTaskId: 'cgt-video' })
      const caller = ctx.generation.callers.resolve(format, video)
      await expect(caller.poll!({ ...task, config: task.parsedConfig }, { ...route, providerTaskId: 'cgt-video' }))
        .resolves.toMatchObject({ status: 'running' })
    }
  }
  expect(sent.map(item => item.url)).toEqual(['/images/generations', '/contents/generations/tasks', '/contents/generations/tasks/cgt-video']
    .map(path => baseUrl + path))
  await ctx.mediaReview.configure(record.id, relay.id, {})
  const prepare = (current: Context) => current.mediaReview.prepare({
    ...input, model: video, candidates: () => current.connections.list('video').filter(item => item.id === record.id),
  })
  expect((await prepare(ctx)).references.get(mediaObjectId)).toBe('asset://registered')
  expect(sent.slice(3).every(call => call.url.startsWith(baseUrl + '/?Action='))).toBe(true)
  expect(sent.every(call => call.headers.get('authorization') === 'Bearer relay-key')).toBe(true)
  const official = ctx.connections.upsert({
    id: newConnectionId(), kind: 'video', source: 'byok', format, models: [], enabled: true, weight: 1,
    health: 'healthy', healthScore: 1, vendor: 'volcengine', upstream: 'Direct',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', secretRef: 'TEST_KEY',
  })
  const extra = await ctx.plugin({
    inject: ['mediaReview'],
    apply(child: Context) {
      child.effect(() => child.mediaReview.register({ ...adapter, supports: [video], appliesTo: item => item.format === format }), 'additional review')
    },
  })
  for (const id of [record.id, official.id]) expect(ctx.mediaReview.settings(id).adapters.map(item => item.id)).toContain(adapter.id)
  await extra.dispose()
  expect(ctx.mediaReview.settings(record.id).adapters.map(item => item.id)).not.toContain(adapter.id)
  await mounted.dispose()
  expect(select('video').id).toBe(official.id)
  expect(ctx.mediaReview.settings(record.id).available).toBe(false)
  expect(ctx.mediaReview.settings(official.id).adapters.map(item => item.id)).toContain('volcengine')
  expect(ctx.generation.listModels()).toHaveLength(ark.VOLCENGINE_ARK_MODEL_SPECS.length)
  await enable()
  expect(ctx.mediaReview.settings(record.id).available).toBe(true)
  await ctx.fiber.dispose()
  const restarted = await start()
  expect(restarted.select('image').id).toBe(saved.id)
  expect(restarted.select('video').id).toBe(record.id)
  expect(vault.get(record.secretRef!)).toBe('relay-key')
  expect((await prepare(restarted.ctx)).references.get(mediaObjectId)).toBe('asset://registered')
  expect(sent.filter(call => call.url.includes('Action=CreateAsset'))).toHaveLength(1)
})
