import { afterEach, describe, expect, test } from 'bun:test'
import { SystemProviderConfigSchema, type SystemProvider } from '@mina/contracts/modules/admin'
import type { Task } from '@mina/contracts/modules/tasks'

import { AesGcmSecretBox } from '../../../lib/crypto/secret-box'
import { FakePlatformChannelsRepository } from '../../../test/doubles/ai-routing/fake-platform-channels.repository'
import type { AiCredentialResolver } from '../../ai-credentials/credential-resolver'
import { ChannelHealth } from '../../ai-routing/channel-health'
import { channelSecretAad, PlatformChannelDirectory, type PlatformChannel } from '../../ai-routing/platform-channel-directory'
import { InMemoryRouteTelemetry } from '../../ai-routing/route-telemetry'
import { WeightedRotation } from '../../ai-routing/weighted-rotation'
import type { AiUpstream } from '@mina/contracts/schemas/ai-upstreams'
import { CallerRegistry } from '../api-formats/caller-registry'
import type { ModelCaller } from '../api-formats/model-caller'
import { registerModelCallers } from '../api-formats/register-callers'
import { withTaskExecutionBinding, withTaskRoute } from '../execution-binding'
import { GoogleVeoSpec } from '../models/google/veo.spec'
import { ModelRegistry } from '../models/model-registry'
import { VolcengineSeedanceSpec } from '../models/volcengine/seedance.spec'
import { VolcengineSeedance20MiniSpec } from '../models/volcengine/seedance-20-mini.spec'
import { VolcengineSeedance25FlashSpec } from '../models/volcengine/seedance-25-flash.spec'
import { VolcengineSeedreamProSpec } from '../models/volcengine/seedream-pro.spec'
import { ChannelSelector } from './channel-selector'
import { ProviderRouter } from './provider-router'
import type { TaskMediaReview } from '../task-media-review.port'

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

const secretBox = new AesGcmSecretBox({ currentVersion: 1, keys: new Map([[1, new Uint8Array(32).fill(7)]]) })
const media = { inputImages: [], referenceImages: [], referenceAudios: [], referenceVideos: [] }
const SEEDREAM = 'doubao-seedream-5-0-pro-260628'

const systemCredentials = {
  async resolveSystem(input: { capability: 'image' | 'video'; expectedProvider?: string }) {
    return { source: 'system', billingMode: 'platform_credit', capability: input.capability, ...(input.expectedProvider ? { provider: input.expectedProvider } : {}) }
  },
} as unknown as AiCredentialResolver

const setup = (environment: PlatformChannel[] = [], callers: CallerRegistry = registerModelCallers(new CallerRegistry()), review?: Pick<TaskMediaReview, 'accept'>) => {
  const repository = new FakePlatformChannelsRepository()
  const directory = new PlatformChannelDirectory(repository, secretBox, () => environment)
  const health = new ChannelHealth()
  const telemetry = new InMemoryRouteTelemetry()
  const runtime = { rotation: new WeightedRotation(), health, telemetry }
  const registry = new ModelRegistry()
  const seedream = new VolcengineSeedreamProSpec(); registry.register(seedream)
  const veo = new GoogleVeoSpec('veo-3.1-generate-preview'); registry.register(veo)
  registry.register(new VolcengineSeedanceSpec('doubao-seedance-2-0-260128'))
  registry.register(new VolcengineSeedance20MiniSpec())
  registry.register(new VolcengineSeedance25FlashSpec())
  const settings = { resolve: async (_provider: SystemProvider) => SystemProviderConfigSchema.parse({ timeoutMs: 30_000 }) }
  const router = new ProviderRouter(registry,
    new ChannelSelector({ callers, credentials: systemCredentials, channels: directory, settings, planner: runtime }), runtime, review)
  const addChannel = async (id: string, provider: SystemProvider, input: { weight?: number; baseUrl?: string; models?: string[]; upstream?: AiUpstream } = {}) => {
    const now = new Date().toISOString()
    const upstream = input.upstream ?? 'custom'
    await repository.create({
      id, provider, upstream, name: id, baseUrl: input.baseUrl ?? (upstream === 'custom' ? `https://${id}.example.com/api/v3` : ''), siteUrls: {}, secret: secretBox.seal(JSON.stringify({ apiKey: `key-${id}` }), channelSecretAad(id)),
      keyPreview: '••••', models: input.models ?? [], modelAliases: {}, endpoints: {}, weight: input.weight ?? 100, enabled: true, position: repository.channels.size,
      revision: 1, createdAt: now, updatedAt: now,
    })
    directory.invalidate()
  }
  const imageTask = (id = 'task'): Task => withTaskExecutionBinding({
    id, accountId: 'account', provider: 'volcengine', model: SEEDREAM, kind: 'image_generation', mode: 'sync', status: 'running',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), cost: { estimatedCost: 1, usage: { amount: 1, metric: 'image' } },
    config: seedream.prepareConfig({ draft: { kind: 'image_generation', provider: 'volcengine', model: SEEDREAM, prompt: 'waves', params: {} }, media }),
  }, { source: 'system' })
  const videoTask = (): Task => withTaskExecutionBinding({
    id: 'video', accountId: 'account', provider: 'google', model: veo.key.model, kind: 'video_generation', mode: 'async', status: 'running',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), cost: { estimatedCost: 1, usage: { amount: 8, metric: 'duration_second' } },
    config: veo.prepareConfig({ draft: { kind: 'video_generation', provider: 'google', model: veo.key.model, prompt: 'waves', params: {} }, media }),
  }, { source: 'system' })
  return { repository, directory, health, telemetry, router, addChannel, imageTask, videoTask }
}

/** Answers per channel key: a status for keys listed in `failing`, an image otherwise. */
const imageUpstream = (failing: Record<string, number> = {}) => {
  const keys: string[] = []
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const key = new Headers(init?.headers).get('authorization')!.replace('Bearer ', '')
    keys.push(key)
    const status = failing[key]
    if (status) return Response.json({ error: { code: status === 400 ? 'InputTextSensitiveContentDetected' : 'ServiceUnavailable', message: 'no' } }, { status })
    return Response.json({ data: [{ url: 'https://media.example/image.png' }] })
  }) as typeof fetch
  return keys
}

describe('platform channel pools for media tasks', () => {
  test('splits a model’s traffic by the channels’ weights and records the channel on each result', async () => {
    const subject = setup()
    await subject.addChannel('relay-a', 'volcengine', { weight: 60 })
    await subject.addChannel('relay-b', 'volcengine', { weight: 20 })
    await subject.addChannel('official', 'volcengine', { weight: 20 })
    const keys = imageUpstream()
    const routes: unknown[] = []
    for (let index = 0; index < 10; index += 1) routes.push((await subject.router.start(subject.imageTask())).route)
    expect(keys.filter(key => key === 'key-relay-a')).toHaveLength(6)
    expect(keys.filter(key => key === 'key-relay-b')).toHaveLength(2)
    expect(keys.filter(key => key === 'key-official')).toHaveLength(2)
    expect(routes[0]).toEqual({ source: 'system', channelId: 'relay-a' })
    const traffic = await subject.telemetry.summary(['p:relay-a', 'p:relay-b'])
    expect(traffic.channels).toEqual({ 'p:relay-a': { success: 6, failure: 0 }, 'p:relay-b': { success: 2, failure: 0 } })
  })

  test('fails over when a channel answers without accepting the request, then skips it while it cools down', async () => {
    const subject = setup()
    await subject.addChannel('busy', 'volcengine', { weight: 900 })
    await subject.addChannel('spare', 'volcengine', { weight: 100 })
    const keys = imageUpstream({ 'key-busy': 503 })
    const result = await subject.router.start(subject.imageTask())
    expect(result).toMatchObject({ status: 'succeeded', route: { source: 'system', channelId: 'spare' } })
    expect(keys).toEqual(['key-busy', 'key-spare'])
    expect(subject.health.snapshot('p:busy')).toMatchObject({ state: 'cooling', fault: 'unavailable' })
    keys.length = 0
    await subject.router.start(subject.imageTask())
    expect(keys).toEqual(['key-spare'])
  })

  test('never fails over a request the upstream refused for its content', async () => {
    const subject = setup()
    await subject.addChannel('first', 'volcengine', { weight: 900 })
    await subject.addChannel('second', 'volcengine', { weight: 100 })
    const keys = imageUpstream({ 'key-first': 400 })
    await expect(subject.router.start(subject.imageTask())).rejects.toMatchObject({ statusCode: 400, route: { channel: 'p:first', failovers: 0 } })
    expect(keys).toEqual(['key-first'])
    expect(subject.health.snapshot('p:first').state).toBe('healthy')
  })

  test('never fails over a timeout: the first channel may already be generating', async () => {
    const subject = setup()
    await subject.addChannel('slow', 'volcengine', { weight: 900 })
    await subject.addChannel('other', 'volcengine', { weight: 100 })
    const keys: string[] = []
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      keys.push(new Headers(init?.headers).get('authorization')!)
      throw Object.assign(new Error('The operation timed out.'), { name: 'TimeoutError' })
    }) as unknown as typeof fetch
    await expect(subject.router.start(subject.imageTask())).rejects.toThrow('operation timed out')
    expect(keys).toHaveLength(1)
  })

  test('a model’s own split overrides the channel weights, and a channel it leaves out becomes its standby', async () => {
    const subject = setup()
    await subject.addChannel('heavy', 'volcengine', { weight: 900 })
    await subject.addChannel('light', 'volcengine', { weight: 100 })
    await subject.repository.saveModelRoute('volcengine', SEEDREAM, { light: 100 })
    subject.directory.invalidate()
    const keys = imageUpstream()
    for (let index = 0; index < 3; index += 1) await subject.router.start(subject.imageTask())
    expect(keys).toEqual(['key-light', 'key-light', 'key-light'])
    keys.length = 0
    imageUpstream({ 'key-light': 429 })
    const fallback = await subject.router.start(subject.imageTask())
    expect(fallback.route).toEqual({ source: 'system', channelId: 'heavy' })
  })

  test('a channel that lists models only serves those', async () => {
    const subject = setup()
    await subject.addChannel('seedance-only', 'volcengine', { models: ['doubao-seedance-2-0-260128'] })
    await subject.addChannel('everything', 'volcengine', { weight: 1 })
    const keys = imageUpstream()
    await subject.router.start(subject.imageTask())
    expect(keys).toEqual(['key-everything'])
  })

  test('polls a submitted video on the channel that accepted it, whatever the rotation would pick now', async () => {
    const subject = setup()
    await subject.addChannel('first', 'google', { weight: 100, baseUrl: 'https://first.example.com' })
    await subject.addChannel('second', 'google', { weight: 100, baseUrl: 'https://second.example.com' })
    const calls: string[] = []
    globalThis.fetch = (async (url: unknown) => {
      calls.push(new URL(String(url)).host)
      return Response.json({ name: 'operations/video-1', done: false })
    }) as typeof fetch
    const started = await subject.router.start(subject.videoTask())
    expect(started).toMatchObject({ status: 'submitted', route: { source: 'system', channelId: 'first' } })
    const submitted = withTaskRoute({ ...subject.videoTask(), externalTaskId: 'operations/video-1' }, started.route)
    for (let index = 0; index < 3; index += 1) await subject.router.poll(submitted)
    expect(calls).toEqual(['first.example.com', 'first.example.com', 'first.example.com', 'first.example.com'])
    // Deleting the channel keeps it reachable for tasks it already holds.
    await subject.repository.softDelete('first', 1)
    subject.directory.invalidate()
    await subject.router.poll(submitted)
    expect(calls.at(-1)).toBe('first.example.com')
  })

  test('uses the environment’s channel until the first channel is saved', async () => {
    const environment: PlatformChannel = { id: 'env:volcengine', provider: 'volcengine', name: 'Volcengine', baseUrl: 'https://env.example.com/api/v3', siteUrls: {},
      apiKey: 'key-env', models: [], modelAliases: {}, endpoints: {}, weight: 100, enabled: true, position: 0, origin: 'env' }
    const subject = setup([environment])
    const keys = imageUpstream()
    expect((await subject.router.start(subject.imageTask())).route).toEqual({ source: 'system', channelId: 'env:volcengine' })
    await subject.addChannel('saved', 'volcengine')
    await subject.router.start(subject.imageTask())
    expect(keys).toEqual(['key-env', 'key-saved'])
  })

  test('an empty pool fails the submission as not configured, without a request', async () => {
    const subject = setup()
    const keys = imageUpstream()
    await expect(subject.router.start(subject.imageTask())).rejects.toMatchObject({ code: 'PROVIDER_NOT_CONFIGURED' })
    expect(keys).toEqual([])
  })

  test('the vendor and a relay serving the same model share one split, each at its own address with its own model name', async () => {
    const subject = setup()
    await subject.addChannel('official', 'volcengine', { upstream: 'volcengine', weight: 300 })
    await subject.addChannel('mogu', 'volcengine', { upstream: 'mogu', weight: 100 })
    await subject.repository.update('mogu', 1, { modelAliases: { [SEEDREAM]: 'seedream-pro-alias' } })
    subject.directory.invalidate()
    const calls: { host: string; model: unknown }[] = []
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
      calls.push({ host: new URL(String(url)).host, model: JSON.parse(String(init?.body)).model })
      return Response.json({ data: [{ url: 'https://media.example/image.png' }] })
    }) as typeof fetch
    for (let index = 0; index < 4; index += 1) await subject.router.start(subject.imageTask())
    expect(calls.filter(call => call.host === 'ark.cn-beijing.volces.com')).toHaveLength(3)
    expect(calls.filter(call => call.host === '751855.wengaocloud.com')).toEqual([{ host: '751855.wengaocloud.com', model: 'seedream-pro-alias' }])
    expect(calls.filter(call => call.host === 'ark.cn-beijing.volces.com').every(call => call.model === SEEDREAM)).toBe(true)
  })

  test('a relay that cannot serve the model, or this request, is left out without upsetting the others’ shares', async () => {
    const callers = registerModelCallers(new CallerRegistry())
    const seedream = callers.find('volcengine-ark', { kind: 'image_generation', provider: 'volcengine', model: SEEDREAM })!
    // A format that carries only single-image requests, to stand in for a relay with fewer features.
    const narrow: ModelCaller = { ...seedream, format: 'volcengine-ark', key: seedream.key,
      start: (task, context, control) => seedream.start(task, context, control),
      unsupported: task => task.config.params.watermark === true ? 'watermark unsupported' : undefined }
    const restricted = new CallerRegistry()
    restricted.register(narrow)
    const subject = setup([], restricted)
    await subject.addChannel('a', 'volcengine', { weight: 100 })
    await subject.addChannel('b', 'volcengine', { weight: 100 })
    const keys = imageUpstream()
    await subject.router.start(subject.imageTask())
    await expect(subject.router.start({ ...subject.imageTask(), config: { ...subject.imageTask().config, params: { ...subject.imageTask().config.params, watermark: true } } }))
      .rejects.toMatchObject({ code: 'PROVIDER_REQUEST_UNSUPPORTED' })
    expect(keys).toHaveLength(1)
  })

  test('a 蘑菇云 channel sends images and videos to the relay’s own sites, with no address of its own', async () => {
    const subject = setup()
    await subject.addChannel('mogu', 'volcengine', { upstream: 'mogu' })
    await subject.repository.update('mogu', 1, { modelAliases: { [SEEDREAM]: 'relay-seedream-pro' } })
    subject.directory.invalidate()
    const urls: string[] = []
    const models: unknown[] = []
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
      urls.push(String(url))
      models.push(JSON.parse(String(init?.body ?? '{}')).model)
      return String(url).includes('/images/') ? Response.json({ data: [{ url: 'https://media.example/image.png' }] }) : Response.json({ id: 'cgt-1' })
    }) as typeof fetch
    await subject.router.start(subject.imageTask())
    const seedance = new VolcengineSeedanceSpec('doubao-seedance-2-0-260128')
    const video = withTaskExecutionBinding({
      id: 'video', accountId: 'account', provider: 'volcengine', model: seedance.key.model, kind: 'video_generation', mode: 'async', status: 'running',
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), cost: { estimatedCost: 1, usage: { amount: 5, metric: 'duration_second' } },
      config: seedance.prepareConfig({ draft: { kind: 'video_generation', provider: 'volcengine', model: seedance.key.model, prompt: 'waves', params: {} }, media }),
    }, { source: 'system' })
    expect(await subject.router.start(video)).toMatchObject({ status: 'submitted', route: { source: 'system', channelId: 'mogu' } })
    expect(urls).toEqual([
      'https://751855.wengaocloud.com/volcengine/v3/images/generations',
      'https://751855.wengaocloud.com/v1/videos/generations',
    ])
    // Seedance goes by 蘑菇云's own name, which its caller knows.
    expect(models).toEqual(['relay-seedream-pro', 'doubao-seedance-2-0'])
  })

  test('mini and Flash submit on 蘑菇云 and poll the assigned channel for actual seconds and last frame', async () => {
    for (const spec of [new VolcengineSeedance20MiniSpec(), new VolcengineSeedance25FlashSpec()]) {
      const subject = setup()
      await subject.addChannel('mogu', 'volcengine', { upstream: 'mogu' })
      const calls: { url: string; method: string; authorization: string | null; body?: Record<string, unknown> }[] = []
      globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
        calls.push({ url: String(url), method: init?.method ?? 'GET', authorization: new Headers(init?.headers).get('authorization'),
          ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) })
        return init?.method === 'POST'
          ? Response.json({ id: 'vidtask_new', status: 'queued' }, { status: 202 })
          : Response.json({ id: 'vidtask_new', status: 'succeeded', duration: '6.5', content: {
            video_url: 'https://media.example/video.mp4', last_frame_url: 'https://media.example/last.png',
          }, usage: { total_tokens: 123 } })
      }) as typeof fetch
      const video = withTaskExecutionBinding({
        id: 'video-new', accountId: 'account', ...spec.key, mode: 'async', status: 'running',
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        cost: { estimatedCost: 1, usage: { amount: 5, metric: 'duration_second' } },
        config: spec.prepareConfig({ draft: { ...spec.key, prompt: 'waves', params: { returnLastFrame: true } }, media }),
      }, { source: 'system' })
      const started = await subject.router.start(video)
      expect(started).toMatchObject({ status: 'submitted', externalTaskId: 'vidtask_new', route: { source: 'system', channelId: 'mogu' } })
      // A new higher-weight channel must not take over the already submitted task.
      await subject.addChannel('official', 'volcengine', { upstream: 'volcengine', weight: 900 })
      const polled = await subject.router.poll(withTaskRoute({ ...video, externalTaskId: 'vidtask_new' }, started.route))
      expect(polled).toMatchObject({ status: 'succeeded', actualUsage: { metric: 'duration_second', amount: 6.5 },
        output: { variables: { videoUrls: ['https://media.example/video.mp4'], lastFrameUrls: ['https://media.example/last.png'] } } })
      expect(calls).toEqual([
        { url: 'https://751855.wengaocloud.com/v1/videos/generations', method: 'POST', authorization: 'Bearer key-mogu',
          body: expect.objectContaining({ model: spec.key.model.replace(/-\d{6}$/, ''), return_last_frame: true }) },
        { url: 'https://751855.wengaocloud.com/v1/videos/generations/vidtask_new', method: 'GET', authorization: 'Bearer key-mogu' },
      ])
    }
  })

  test('蘑菇云 does not serve Seedream 5.5, so its channel is left out of that model', async () => {
    const subject = setup()
    await subject.addChannel('mogu', 'volcengine', { upstream: 'mogu', weight: 900 })
    await subject.addChannel('official', 'volcengine', { upstream: 'volcengine', weight: 100 })
    expect((await subject.directory.candidates('volcengine', 'doubao-seedream-5-5-261028')).map(candidate => candidate.channel.id)).toEqual(['official'])
  })

  test('a real-person task only goes to connections that see its review space, which keep their shares', async () => {
    const review = { accept: async () => (connection: { id: string }) => connection.id !== 'other-account' }
    const subject = setup([], undefined, review)
    await subject.addChannel('reviewed-a', 'volcengine', { weight: 60 })
    await subject.addChannel('other-account', 'volcengine', { weight: 300 })
    await subject.addChannel('reviewed-b', 'volcengine', { weight: 20 })
    const keys = imageUpstream()
    for (let index = 0; index < 8; index += 1) await subject.router.start(subject.imageTask())
    expect(keys.filter(key => key === 'key-reviewed-a')).toHaveLength(6)
    expect(keys.filter(key => key === 'key-reviewed-b')).toHaveLength(2)
    expect(keys).not.toContain('key-other-account')
  })

  test('a real-person task no connection may carry is not sent at all', async () => {
    const subject = setup([], undefined, { accept: async () => () => false })
    await subject.addChannel('elsewhere', 'volcengine')
    const keys = imageUpstream()
    await expect(subject.router.start(subject.imageTask())).rejects.toMatchObject({ code: 'PROVIDER_REQUEST_UNSUPPORTED' })
    expect(keys).toEqual([])
  })
})
