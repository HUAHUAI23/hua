import { describe, expect, test } from 'bun:test'
import type { MediaReviewConnection } from '@mina/contracts/modules/media-review'
import type { AiUpstream } from '@mina/contracts/schemas/ai-upstreams'
import type { MediaInput, Task } from '@mina/contracts/modules/tasks'
import { z } from 'zod'

import { AesGcmSecretBox } from '../../lib/crypto/secret-box'
import { FakeMediaReviewRepository } from '../../test/doubles/media-review/fake-media-review.repository'
import { withTaskExecutionBinding, getTaskExecutionBinding } from '../tasks/execution-binding'
import type { ParsedTask } from '../tasks/models/model-spec'
import { ProviderRequestNotSentError } from '../tasks/providers/provider'
import type { ChannelAttempt, ConnectionFilter } from '../tasks/routing/channel-selector'
import { RealPersonAvailabilityService, type VideoPoolConnection } from './availability.service'
import { MediaReviewBindingsService } from './bindings.service'
import type { StoredReviewBinding } from './media-review.repository'
import { ReviewDriverRegistry, ReviewError, type ReviewContext, type ReviewDriver, type ReviewInspection } from './review-driver'
import { MediaReviewEngine } from './review-engine'
import { MediaReviewTaskPort } from './task-media-review'

const SEEDANCE = 'doubao-seedance-2-0-260128'
const secretBox = new AesGcmSecretBox({ currentVersion: 1, keys: new Map([[1, new Uint8Array(32).fill(3)]]) })

type Config = { project: string }
type Secret = { key: string }
type State = { group: string }

/** An upstream that keeps assets in memory; each test scripts its failures. */
class MemoryUpstream implements ReviewDriver<Config, Secret, State> {
  readonly upstream: AiUpstream = 'volcengine'
  readonly configSchema = z.object({ project: z.string().default('default') })
  readonly secretSchema = z.object({ key: z.string().min(1) })
  readonly stateSchema = z.object({ group: z.string() })
  readonly assets = new Map<string, { name: string; source: string; verdict: 'processing' | 'ready' | 'rejected' }>()
  readonly removed: string[] = []
  setupFailure?: ReviewError
  submitFailure: { error: ReviewError; afterCreating: boolean } | undefined
  /** Fails every lookup by name while set, the way a malformed ListAssets did on the canary. */
  findFailure: ReviewError | undefined
  finds = 0
  refusal: ReturnType<NonNullable<ReviewDriver['refuses']>>
  verdict: 'processing' | 'ready' | 'rejected' = 'ready'
  #sequence = 0

  secretPreview(secret: Secret) { return `${secret.key.slice(0, 2)}…` }
  spaceLabel(config: Config, state: State) { return `${state.group} · ${config.project}` }
  supports(model: string) { return model === SEEDANCE }
  reviews(model: string, input: { kind: string; role: string }) { return this.supports(model) && input.kind === 'image' }
  async setup(context: ReviewContext<Config, Secret, State | undefined>) {
    if (this.setupFailure) throw this.setupFailure
    return { spaceKey: `${context.config.project}/group-1`, state: { group: 'group-1' } }
  }
  async submit(_context: ReviewContext<Config, Secret, State>, input: { sourceUrl: string; clientRef: string }) {
    const failure = this.submitFailure
    const id = `asset-${++this.#sequence}`
    if (!failure || failure.afterCreating) this.assets.set(id, { name: input.clientRef, source: input.sourceUrl, verdict: this.verdict })
    if (failure) { this.submitFailure = undefined; throw failure.error }
    return id
  }
  async find(_context: unknown, clientRef: string) {
    this.finds += 1
    if (this.findFailure) throw this.findFailure
    return [...this.assets].find(([, asset]) => asset.name === clientRef)?.[0]
  }
  refuses() { return this.refusal }
  async inspect(_context: unknown, remoteId: string): Promise<ReviewInspection> {
    const verdict = this.assets.get(remoteId)?.verdict ?? 'rejected'
    return verdict === 'ready' ? { state: 'ready', ref: `asset://${remoteId}` } : { state: verdict }
  }
  async remove(_context: unknown, remoteId: string) { this.assets.delete(remoteId); this.removed.push(remoteId) }
}

const platformChannel = (id: string): MediaReviewConnection => ({ type: 'platform_channel', id })

const setup = () => {
  const repository = new FakeMediaReviewRepository()
  const driver = new MemoryUpstream()
  const drivers = new ReviewDriverRegistry([driver])
  const owners = new Map<string, string>([['platform_channel:official', 'volcengine'], ['platform_channel:second', 'volcengine'], ['platform_channel:mogu', 'mogu']])
  const bindings = new MediaReviewBindingsService(repository, drivers, {
    upstreamOf: async connection => owners.get(`${connection.type}:${connection.id}`) as never,
    keyOf: async () => undefined,
  }, secretBox)
  let pool: string[] = ['official', 'second']
  const selector = {
    async forSubmit(_task: Task, _parsed: ParsedTask<Record<string, unknown>>, accept?: ConnectionFilter): Promise<ChannelAttempt[]> {
      const able = pool.map(platformChannel).filter(connection => !accept || accept(connection))
      if (!able.length) throw new ProviderRequestNotSentError('PROVIDER_REQUEST_UNSUPPORTED')
      return able.map(connection => ({ connection }) as unknown as ChannelAttempt)
    },
  }
  let realPerson = true
  const facts = new Map<string, { mimeType?: string; byteSize?: number; width?: number; height?: number }>()
  const port = new MediaReviewTaskPort(repository, drivers, selector, {
    realPersonMode: async () => realPerson,
    mediaFacts: async (_account, ids) => new Map(ids.flatMap(id => facts.has(id) ? [[id, facts.get(id)!] as const] : [])),
  })
  const engine = new MediaReviewEngine(repository, bindings, { createReadUrl: async (_account, id) => `https://signed.example/${id}` }, { releaseGraceSeconds: () => 600 })
  const configure = (id: string) => bindings.save({ platform: true }, platformChannel(id), { upstream: 'volcengine', config: { project: 'default' } as never, secret: { key: 'k1' } as never })
  return {
    repository, driver, bindings, port, engine, configure, facts,
    setPool: (next: string[]) => { pool = next },
    setRealPerson: (value: boolean) => { realPerson = value },
  }
}

const image = (mediaObjectId: string, role: MediaInput['role'] = 'reference_image'): MediaInput => ({ kind: 'image', role, url: `s3://bucket/${mediaObjectId}`, mediaObjectId })

const videoTask = (id: string, model = SEEDANCE): Task => withTaskExecutionBinding({
  id, accountId: 'account_1', kind: 'video_generation', mode: 'async', provider: model === SEEDANCE ? 'volcengine' : 'google', model, status: 'queued',
  config: {
    kind: 'video_generation', provider: 'volcengine', model, prompt: '图片1里的人走过街道', params: {},
    media: {
      firstFrame: image('mo_face', 'first_frame'),
      inputImages: [],
      referenceImages: [image('mo_face'), { kind: 'image', role: 'reference_image', url: 'https://cdn.example/costume.png' }],
      referenceAudios: [{ kind: 'audio', role: 'reference_audio', url: 'https://cdn.example/voice.mp3' }],
      referenceVideos: [],
    },
  },
  cost: { estimatedCost: 1, usage: { amount: 5, metric: 'duration_second' } },
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
}, { source: 'system' })

const parsed = {} as ParsedTask<Record<string, unknown>>
const planned = (task: Task, space: string | undefined) => withTaskExecutionBinding({ ...task, status: 'preparing' }, { ...getTaskExecutionBinding(task), ...(space ? { reviewSpace: space } : {}) })
const tick = async (subject: ReturnType<typeof setup>, seconds = 0) => { subject.repository.at += seconds; await subject.engine.advance() }

describe('real-person tasks plan a review space', () => {
  test('outside real-person mode, or with nothing to register, a task needs no review', async () => {
    const subject = setup()
    await subject.configure('official')
    subject.setRealPerson(false)
    expect(await subject.port.plan(videoTask('t'), parsed, { workflowId: 'canvas' })).toBeUndefined()
    subject.setRealPerson(true)
    expect(await subject.port.plan(videoTask('t'), parsed, {})).toBeUndefined()
  })

  test('a model no upstream can review, or a pool without working review, cannot run in real-person mode', async () => {
    const subject = setup()
    await expect(subject.port.plan(videoTask('t', 'veo-3.1-generate-preview'), parsed, { workflowId: 'canvas' })).rejects.toMatchObject({ code: 'REAL_PERSON_MODEL_UNSUPPORTED' })
    await expect(subject.port.plan(videoTask('t'), parsed, { workflowId: 'canvas' })).rejects.toMatchObject({ code: 'REAL_PERSON_UNAVAILABLE' })
    subject.driver.setupFailure = new ReviewError('auth_failed', 'bad key')
    expect((await subject.configure('official')).status).toBe('unavailable')
    await expect(subject.port.plan(videoTask('t'), parsed, { workflowId: 'canvas' })).rejects.toMatchObject({ code: 'REAL_PERSON_UNAVAILABLE' })
  })

  test('picks the space of the first connection whose review is ready', async () => {
    const subject = setup()
    await subject.configure('second')
    expect(await subject.port.plan(videoTask('t'), parsed, { workflowId: 'canvas' })).toBe('volcengine:default/group-1')
  })
})

describe('registering a real-person task’s media', () => {
  test('registers each reviewed medium once, then sends the registered references and never the originals', async () => {
    const subject = setup()
    await subject.configure('official')
    const task = planned(videoTask('task_1'), await subject.port.plan(videoTask('task_1'), parsed, { workflowId: 'canvas' }))
    await subject.port.attach(task)
    // The face is both the first frame and a reference: one registration, two uses. Audio is not reviewed.
    expect(subject.repository.reviews.size).toBe(2)
    expect(await subject.port.check(task)).toEqual({ state: 'pending', total: 3, ready: 0 })
    await expect(subject.port.resolve(task)).rejects.toMatchObject({ code: 'MEDIA_REVIEW_NOT_READY' })

    await tick(subject)
    expect([...subject.driver.assets.values()].map(asset => asset.source).sort()).toEqual(['https://cdn.example/costume.png', 'https://signed.example/mo_face'])
    await tick(subject, 5)
    expect(await subject.port.check(task)).toEqual({ state: 'ready' })
    expect(await subject.port.progress(task)).toEqual({ total: 3, ready: 3 })

    const sent = await subject.port.resolve(task)
    const refs = [sent.config.media.firstFrame!.url, ...sent.config.media.referenceImages.map(input => input.url)]
    expect(refs.every(url => url.startsWith('asset://'))).toBe(true)
    expect(sent.config.media.referenceAudios[0]!.url).toBe('https://cdn.example/voice.mp3')

    // The next shot with the same face reuses the registration without asking the upstream again.
    const next = planned(videoTask('task_2'), 'volcengine:default/group-1')
    await subject.port.attach(next)
    expect(subject.repository.reviews.size).toBe(2)
    expect(await subject.port.check(next)).toEqual({ state: 'ready' })
  })

  test('registration settlement wakes each waiting task once per medium, even with a repeated slot', async () => {
    const subject = setup()
    await subject.configure('official')
    for (const id of ['waiting', 'ended']) {
      await subject.port.attach(planned(videoTask(id), 'volcengine:default/group-1'))
    }
    subject.repository.taskStatuses.set('ended', 'succeeded')
    const wakes: string[][] = []
    const notify = async (ids: string[]) => { wakes.push(ids) }
    await subject.engine.advance(notify)
    expect(wakes).toHaveLength(0)
    subject.repository.at += 5
    await subject.engine.advance(notify)
    await subject.engine.advance(notify)
    expect(wakes).toEqual([['waiting'], ['waiting']])
  })

  test('removes the upstream copies once no task uses them and the grace has passed', async () => {
    const subject = setup()
    await subject.configure('official')
    const task = planned(videoTask('task_1'), 'volcengine:default/group-1')
    await subject.port.attach(task)
    await tick(subject); await tick(subject, 5)
    subject.repository.taskStatuses.set('task_1', 'succeeded')
    await tick(subject, 1)
    expect(subject.driver.removed).toEqual([])
    await tick(subject, 601)
    expect(subject.driver.removed.sort()).toEqual(['asset-1', 'asset-2'])
    expect(subject.repository.reviews.size).toBe(0)
  })

  test('a medium the upstream refuses fails the task with how many were refused', async () => {
    const subject = setup()
    await subject.configure('official')
    subject.driver.verdict = 'rejected'
    const task = planned(videoTask('task_1'), 'volcengine:default/group-1')
    await subject.port.attach(task)
    await tick(subject); await tick(subject, 5)
    expect(await subject.port.check(task)).toMatchObject({ state: 'failed', code: 'MEDIA_REVIEW_REJECTED', params: { count: 3 } })
  })

  test('a submission whose answer was lost is found again instead of registered twice', async () => {
    const subject = setup()
    await subject.configure('official')
    subject.driver.submitFailure = { error: new ReviewError('transient', 'socket hang up'), afterCreating: true }
    const task = planned({ ...videoTask('task_1'), config: { ...videoTask('task_1').config, media: { ...videoTask('task_1').config.media, firstFrame: undefined, referenceImages: [image('mo_face')] } } }, 'volcengine:default/group-1')
    await subject.port.attach(task)
    await tick(subject)
    await tick(subject, 60)
    expect(subject.driver.assets.size).toBe(1)
    await tick(subject, 5)
    expect(await subject.port.check(task)).toEqual({ state: 'ready' })
  })

  test('review settings that stop working end the wait instead of hanging until the timeout', async () => {
    const subject = setup()
    await subject.configure('official')
    subject.driver.submitFailure = { error: new ReviewError('auth_failed', 'key revoked'), afterCreating: false }
    const task = planned(videoTask('task_1'), 'volcengine:default/group-1')
    await subject.port.attach(task)
    await tick(subject)
    expect((await subject.repository.findBinding(platformChannel('official')))?.status).toBe('unavailable')
    expect(await subject.port.check(task)).toMatchObject({ state: 'failed', code: 'MEDIA_REVIEW_UNAVAILABLE' })
    await expect(subject.port.accept(task)).rejects.toMatchObject({ code: 'MEDIA_REVIEW_UNAVAILABLE' })
  })

  test('a lookup that fails while removing an unused copy never disables the settings, and is retried later', async () => {
    const subject = setup()
    await subject.configure('official')
    const task = planned(videoTask('task_1'), 'volcengine:default/group-1')
    await subject.port.attach(task)
    await tick(subject); await tick(subject, 5)
    subject.repository.taskStatuses.set('task_1', 'succeeded')
    // The canary loop: every release try hit a malformed lookup that read as "the space is gone".
    subject.driver.findFailure = new ReviewError('space_unavailable', 'The required parameter Filter.GroupType is missing.', { action: 'ListAssets', httpStatus: 400, upstreamCode: 'MissingParameter.Filter.GroupType' })
    const lost = [...subject.repository.reviews.values()][0]!
    delete lost.remoteId
    await tick(subject, 1)
    await tick(subject, 601)
    await tick(subject, 301)
    expect(subject.driver.finds).toBe(2)
    expect((await subject.repository.findBinding(platformChannel('official')))?.status).toBe('ready')
    expect(subject.repository.failures).toEqual([])
    expect(lost.errorDetail).toContain('Filter.GroupType')
    subject.driver.findFailure = undefined
    await tick(subject, 301)
    expect(subject.repository.reviews.size).toBe(0)
  })

  test('a file the upstream refused at upload left no copy: removing it asks nothing', async () => {
    const subject = setup()
    await subject.configure('official')
    subject.driver.submitFailure = { error: new ReviewError('rejected', 'Width must be between 300px and 6000px.', { action: 'CreateAsset', httpStatus: 400, upstreamCode: 'InvalidParameter.Width' }), afterCreating: false }
    const task = planned({ ...videoTask('task_1'), config: { ...videoTask('task_1').config, media: { ...videoTask('task_1').config.media, firstFrame: undefined, referenceImages: [image('mo_small')] } } }, 'volcengine:default/group-1')
    await subject.port.attach(task)
    await tick(subject)
    expect(await subject.port.check(task)).toMatchObject({ state: 'failed', code: 'MEDIA_REVIEW_REJECTED' })
    subject.repository.taskStatuses.set('task_1', 'failed')
    subject.driver.findFailure = new ReviewError('transient', 'should not be asked')
    await tick(subject, 1); await tick(subject, 601)
    expect(subject.driver.finds).toBe(0)
    expect(subject.repository.reviews.size).toBe(0)
  })

  test('being asked to slow down costs no try and never fails the registration', async () => {
    const subject = setup()
    await subject.configure('official')
    const task = planned({ ...videoTask('task_1'), config: { ...videoTask('task_1').config, media: { ...videoTask('task_1').config.media, firstFrame: undefined, referenceImages: [image('mo_face')] } } }, 'volcengine:default/group-1')
    await subject.port.attach(task)
    for (let index = 0; index < 8; index += 1) {
      subject.driver.submitFailure = { error: new ReviewError('transient', 'flow limit', { action: 'CreateAsset', httpStatus: 429, upstreamCode: 'AccountFlowLimitExceeded', throttled: true }), afterCreating: false }
      await tick(subject, 31)
    }
    const review = [...subject.repository.reviews.values()][0]!
    expect(review.status).toBe('submitting')
    expect(review.attempts).toBe(0)
    expect(subject.driver.finds).toBe(0)
    await tick(subject, 31); await tick(subject, 5)
    expect(await subject.port.check(task)).toEqual({ state: 'ready' })
  })

  test('settings that stop working keep what the upstream answered', async () => {
    const subject = setup()
    await subject.configure('official')
    subject.driver.submitFailure = { error: new ReviewError('permission_denied', 'User is not authorized to perform: ark:CreateAsset', { action: 'CreateAsset', httpStatus: 403, upstreamCode: 'AccessDenied', requestId: 'req-1' }), afterCreating: false }
    await subject.port.attach(planned(videoTask('task_1'), 'volcengine:default/group-1'))
    await tick(subject)
    const binding = await subject.repository.findBinding(platformChannel('official'))
    expect(binding).toMatchObject({ status: 'unavailable', errorCode: 'permission_denied',
      errorDetail: { action: 'CreateAsset', httpStatus: 403, upstreamCode: 'AccessDenied', requestId: 'req-1', message: 'User is not authorized to perform: ark:CreateAsset' } })
    expect(subject.bindings.view(binding!)?.errorDetail?.upstreamCode).toBe('AccessDenied')
    await subject.bindings.check({ platform: true }, platformChannel('official'))
    const rechecked = await subject.repository.findBinding(platformChannel('official'))
    expect(rechecked?.status).toBe('ready')
    expect(rechecked?.errorDetail).toBeUndefined()
  })

  test('an image the upstream\'s published limits rule out fails the task when it is created, naming which image and the limit', async () => {
    const subject = setup()
    await subject.configure('official')
    subject.facts.set('mo_face', { mimeType: 'image/png', byteSize: 2048, width: 256, height: 640 })
    subject.driver.refusal = { reason: 'dimensions', params: { width: 256, height: 640, min: 300, max: 6000 } }
    await expect(subject.port.plan(videoTask('task_1'), parsed, { workflowId: 'wf' }))
      .rejects.toMatchObject({ status: 422, code: 'MEDIA_REVIEW_IMAGE_DIMENSIONS', params: { position: 1, width: 256, height: 640, min: 300, max: 6000 } })
    subject.driver.refusal = undefined
    expect(await subject.port.plan(videoTask('task_1'), parsed, { workflowId: 'wf' })).toBe('volcengine:default/group-1')
  })

  test('only connections that see the task’s space may carry it', async () => {
    const subject = setup()
    await subject.configure('official')
    const accept = await subject.port.accept(planned(videoTask('task_1'), 'volcengine:default/group-1'))
    expect(accept?.(platformChannel('official'))).toBe(true)
    expect(accept?.(platformChannel('second'))).toBe(false)
    expect(await subject.port.accept(videoTask('plain'))).toBeUndefined()
  })
})

describe('connection review settings', () => {
  test('saving runs the setup at once and shows where registrations go; leaving the secret out keeps it', async () => {
    const subject = setup()
    const saved = await subject.configure('official')
    expect(saved).toMatchObject({ status: 'ready', spaceLabel: 'group-1 · default', keyPreview: 'k1…' })
    const again = await subject.bindings.save({ platform: true }, platformChannel('official'), { upstream: 'volcengine', config: { project: 'other' } as never })
    expect(again).toMatchObject({ status: 'ready', spaceLabel: 'group-1 · other' })
    expect((await subject.repository.findBinding(platformChannel('official')))?.spaceKey).toBe('other/group-1')
  })

  test('refuses connections it cannot review and the first save without a secret', async () => {
    const subject = setup()
    await expect(subject.bindings.save({ platform: true }, platformChannel('mogu'), { upstream: 'volcengine', config: {} as never, secret: { key: 'k' } as never }))
      .rejects.toMatchObject({ code: 'MEDIA_REVIEW_UPSTREAM_UNSUPPORTED' })
    await expect(subject.bindings.save({ platform: true }, platformChannel('official'), { upstream: 'volcengine', config: {} as never }))
      .rejects.toMatchObject({ code: 'MEDIA_REVIEW_SECRET_REQUIRED' })
    await expect(subject.bindings.save({ accountId: 'account_1' }, platformChannel('official'), { upstream: 'volcengine', config: {} as never, secret: { key: 'k' } as never }))
      .rejects.toMatchObject({ code: 'MEDIA_REVIEW_CONNECTION_NOT_FOUND' })
  })
})

describe('real-person availability', () => {
  const pool = (connections: VideoPoolConnection[]) => ({ videoPool: async () => ({ source: 'platform' as const, connections }) })
  const connection = (id: string, upstream: VideoPoolConnection['upstream'], models = [SEEDANCE]): VideoPoolConnection =>
    ({ connection: platformChannel(id), upstream, provider: 'volcengine', models })
  const binding = (id: string, status: StoredReviewBinding['status']): StoredReviewBinding => ({
    id: `b_${id}`, connection: platformChannel(id), upstream: 'volcengine', config: {}, status, revision: 1,
    ...(status === 'ready' ? { spaceKey: 'space' } : { errorCode: 'permission_denied' as const }),
  })

  test('tells apart a pool that cannot review, one never configured, one broken, and one that works', async () => {
    const repository = new FakeMediaReviewRepository()
    const drivers = new ReviewDriverRegistry([new MemoryUpstream()])
    expect(await new RealPersonAvailabilityService(repository, drivers, pool([connection('relay', 'custom')])).forAccount('a'))
      .toMatchObject({ available: false, reason: 'unsupported' })
    const official = pool([connection('official', 'volcengine'), connection('relay', 'custom')])
    expect(await new RealPersonAvailabilityService(repository, drivers, official).forAccount('a')).toMatchObject({ available: false, reason: 'not_configured' })
    repository.seedBinding(binding('official', 'unavailable'))
    expect(await new RealPersonAvailabilityService(repository, drivers, official).forAccount('a'))
      .toMatchObject({ available: false, reason: 'unavailable', errorCode: 'permission_denied', errorUpstream: 'volcengine' })
    repository.seedBinding(binding('official', 'ready'))
    expect(await new RealPersonAvailabilityService(repository, drivers, official).forAccount('a'))
      .toEqual({ available: true, source: 'platform', models: [{ provider: 'volcengine', model: SEEDANCE }] })
  })
})

describe('upstreams that register with the connection’s own key', () => {
  /** Remembers which key each call used; the binding itself must never hold one. */
  class KeyedUpstream extends MemoryUpstream {
    override readonly upstream: AiUpstream = 'mogu'
    readonly usesConnectionKey = true
    override readonly configSchema = z.object({}) as never
    override readonly secretSchema = z.object({ apiKey: z.string(), baseUrl: z.string() }) as never
    readonly keysSeen: string[] = []
    override async setup(context: ReviewContext<Config, Secret, State | undefined>) {
      this.keysSeen.push((context.secret as unknown as { apiKey: string }).apiKey)
      return super.setup(context)
    }
  }

  test('saving needs no secret, and every use reads the key the connection has now', async () => {
    const repository = new FakeMediaReviewRepository()
    const driver = new KeyedUpstream()
    let key: { apiKey: string; baseUrl: string } | undefined = { apiKey: 'sk-first', baseUrl: 'https://relay.example/api/v3' }
    const bindings = new MediaReviewBindingsService(repository, new ReviewDriverRegistry([driver]), {
      upstreamOf: async () => 'mogu',
      keyOf: async () => key,
    }, secretBox)
    const saved = await bindings.save({ platform: true }, platformChannel('mogu'), { upstream: 'mogu', config: {} })
    expect(saved.status).toBe('ready')
    const stored = (await repository.findBinding(platformChannel('mogu')))!
    expect(stored.secret).toBeUndefined()
    key = { apiKey: 'sk-rotated', baseUrl: 'https://relay.example/api/v3' }
    expect(((await bindings.context(stored))!.context.secret as { apiKey: string }).apiKey).toBe('sk-rotated')
    expect(driver.keysSeen).toEqual(['sk-first'])
    // A connection without a key cannot register anything.
    key = undefined
    expect(await bindings.context(stored)).toBeUndefined()
  })
})

describe('a continuation’s opening frame (design 37 §4)', () => {
  const tailInput = (mediaObjectId: string): MediaInput => ({ ...image(mediaObjectId), metadata: { sourceLastFrameVideoResourceId: 'task_prev:video:0', tailFramesFromEnd: 0 },
    source: { type: 'workflow_current_media', workflowId: 'canvas', nodeId: 'node_prev', taskId: 'task_prev' } })
  const continuation = (id: string): Task => {
    const task = videoTask(id)
    return { ...task, config: { ...task.config, media: { ...task.config.media, firstFrame: undefined, referenceImages: [tailInput('mo_tail'), image('mo_face')], referenceAudios: [] } } }
  }

  test('the finished shot’s last frame is registered ahead, and the continuation finds it ready', async () => {
    const subject = setup()
    await subject.configure('official')
    const previous = planned(videoTask('task_prev'), 'volcengine:default/group-1')
    expect(await subject.port.preregister({ task: previous, workflowId: 'canvas', mediaObjectIds: ['mo_tail'] })).toBe(true)
    // Unused while pending, it is still submitted; its grace starts once it settles.
    await tick(subject); await tick(subject, 5)
    expect([...subject.repository.reviews.values()].find(review => review.subjectKey === 'mo:mo_tail')?.status).toBe('ready')
    const next = planned(continuation('task_next'), 'volcengine:default/group-1')
    await subject.port.attach(next)
    const tail = (await subject.repository.usesOf('task_next')).find(use => use.slot === 'referenceImages' && use.slotIndex === 0)
    expect(tail?.review.status).toBe('ready')
  })

  test('outside real-person mode nothing is registered', async () => {
    const subject = setup()
    await subject.configure('official')
    subject.setRealPerson(false)
    expect(await subject.port.preregister({ task: planned(videoTask('task_prev'), 'volcengine:default/group-1'), workflowId: 'canvas', mediaObjectIds: ['mo_tail'] })).toBe(false)
    expect(subject.repository.reviews.size).toBe(0)
  })

  test('a refused opening frame is named as the continued shot’s last frame, with its position', async () => {
    const subject = setup()
    await subject.configure('official')
    subject.driver.verdict = 'rejected'
    const task = planned(continuation('task_next'), 'volcengine:default/group-1')
    await subject.port.attach(task)
    await tick(subject); await tick(subject, 5)
    expect(await subject.port.check(task)).toMatchObject({ state: 'failed', code: 'MEDIA_REVIEW_TAIL_REJECTED',
      params: { count: 2, positions: '1, 2', continuedNodeId: 'node_prev', tailPosition: 1 } })
  })
})
