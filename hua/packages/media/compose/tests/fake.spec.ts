import { Context } from '@deepseek-ai/cordis'
import { ComposeError, ComposeTaskIdSchema, createFakeCompose, type EditList } from '@hua/compose'
import { newMediaObjectId, newProjectId, uuidv7 } from '@hua/ids'
import { describe, expect, it, onTestFinished } from 'vitest'
import { composeContract } from './contract.ts'

const person = { author: 'person' } as const

function project() {
  const video = newMediaObjectId()
  const audio = newMediaObjectId()
  const edl: EditList = {
    version: 1,
    clips: [
      { mediaId: video, inMs: 1000, outMs: 6000, audio: 'keep', dissolveMs: 1000 },
      { mediaId: video, inMs: 0, outMs: 4000, audio: 'mute', dissolveMs: 0 },
    ],
    tracks: [{ mediaId: audio, inMs: 0, outMs: 5000, atMs: 5000, gain: 0.8 }],
    captions: [{ startMs: 0, endMs: 8000, text: '样片' }],
    output: { size: '1920x1080', fps: 30, format: 'mp4' },
  }
  return { projectId: newProjectId(), video, audio, edl }
}

function setup() {
  const primary = project()
  const other = project()
  const projects = new Map([primary, other].map(item => [item.projectId, item]))
  const fake = createFakeCompose({
    media(projectId, id) {
      const assets = projects.get(projectId)
      if (id === assets?.video) return { kind: 'video', durationMs: 6000 }
      if (id === assets?.audio) return { kind: 'audio', durationMs: 5000 }
      return undefined
    },
    estimateBytes: (_projectId, _edl, durationMs) => durationMs * 100,
  })
  return { fake, ...primary, other, projects }
}

describe('ctx.compose 内存服务契约', () => {
  composeContract(() => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const { fake, projectId, edl, other } = setup()
    ctx.provide('compose', fake)
    return {
      compose: ctx.compose, projectId, edl, otherProjectId: other.projectId, otherEdl: other.edl,
      start(id) { return fake.start(projectId, id) },
      finish(id, status) {
        fake.settle(projectId, id, status === 'succeeded'
          ? { status, outputMediaId: newMediaObjectId() }
          : { status, error: { stage: 'mix', code: 'HUA_COMPOSE_RENDER_FAILED', itemIndex: 0 } })
      },
    }
  })
})

it('原件丢失后重放已提交的请求不重新预检，新请求仍检查可读性', async () => {
  const { fake, projectId, edl, projects } = setup()
  const key = uuidv7()
  const queued = await fake.create(projectId, edl, person, key)
  projects.delete(projectId)
  expect(await fake.create(projectId, edl, person, key)).toEqual(queued)
  await expect(fake.create(projectId, edl, person, uuidv7())).rejects.toMatchObject({ code: 'HUA_COMPOSE_MEDIA_UNAVAILABLE' })
})

it('预检报告越界的片段或音轨，非法清单不产生任务', async () => {
  const { fake, projectId, edl } = setup()
  const clips = edl.clips.map((item, index) => index === 1 ? { ...item, outMs: 6001 } : item)
  const tracks = edl.tracks.map(item => ({ ...item, outMs: 5001 }))
  const error = { code: 'HUA_COMPOSE_INVALID_EDL', stage: 'check' }
  await expect(fake.validate(projectId, { ...edl, clips })).rejects.toMatchObject({ ...error, itemIndex: 1 })
  await expect(fake.validate(projectId, { ...edl, tracks })).rejects.toMatchObject({ ...error, itemIndex: 0 })
  const captions = edl.captions.map(item => ({ ...item, endMs: 8001 }))
  await expect(fake.create(projectId, { ...edl, captions }, person, uuidv7())).rejects.toMatchObject({ ...error, itemIndex: 0 })
  expect(fake.list(projectId, 20)).toEqual([])
})

it('拒绝项目外素材、错误媒体类型和缺失的编码能力', async () => {
  const { fake, projectId, edl, other } = setup()
  const unavailable = { code: 'HUA_COMPOSE_MEDIA_UNAVAILABLE', stage: 'check' }
  await expect(fake.validate(projectId, { ...edl, clips: other.edl.clips })).rejects.toMatchObject(unavailable)
  await expect(fake.validate(projectId, { ...edl, tracks: [{ ...edl.tracks[0]!, mediaId: edl.clips[0]!.mediaId }] }))
    .rejects.toMatchObject({ ...unavailable, itemIndex: 0 })

  const unsupported = createFakeCompose({
    media: () => ({ kind: 'video', durationMs: 6000 }),
    estimateBytes: () => { throw new ComposeError('HUA_COMPOSE_UNSUPPORTED', { stage: 'check' }) },
  })
  await expect(unsupported.validate(projectId, { ...edl, tracks: [] }))
    .rejects.toMatchObject({ code: 'HUA_COMPOSE_UNSUPPORTED', stage: 'check' })
})

it('资源预检失败不入队，释放空间后可用同键重试', async () => {
  const { projectId, edl } = project()
  let available = false
  const fake = createFakeCompose({
    media: () => ({ kind: 'video', durationMs: 6000 }),
    estimateBytes() {
      if (!available) throw new ComposeError('HUA_COMPOSE_NO_SPACE', { stage: 'check' })
      return 800_000
    },
  })
  const key = uuidv7()
  const silent = { ...edl, tracks: [] }
  await expect(fake.create(projectId, silent, person, key)).rejects.toMatchObject({ code: 'HUA_COMPOSE_NO_SPACE' })
  expect(fake.list(projectId, 1)).toEqual([])
  available = true
  expect(await fake.validate(projectId, silent)).toEqual({ durationMs: 8000, requiredBytes: 800_000 })
  await expect(fake.create(projectId, silent, person, key)).resolves.toMatchObject({ status: 'queued' })
})

it('预检执行 Host 限额、素材状态和可用空间检查', async () => {
  const { projectId, edl } = project()
  const base = {
    media: (_projectId: typeof projectId, id: typeof edl.clips[number]['mediaId']) =>
      id === edl.clips[0]!.mediaId ? { kind: 'video' as const, durationMs: 6000, status: 'ready' as const, readable: true }
        : { kind: 'audio' as const, durationMs: 5000, status: 'ready' as const, readable: true },
    estimateBytes: () => 500,
  }
  const limited = createFakeCompose({ ...base, config: { maxDurationMs: 7999 } })
  await expect(limited.validate(projectId, edl)).rejects.toMatchObject({ code: 'HUA_COMPOSE_INVALID_EDL' })
  const unreadable = createFakeCompose({ ...base, media: () => ({ kind: 'video', durationMs: 6000, status: 'trashed' }) })
  await expect(unreadable.validate(projectId, { ...edl, tracks: [] })).rejects.toMatchObject({ code: 'HUA_COMPOSE_MEDIA_UNAVAILABLE' })
  const noSpace = createFakeCompose({ ...base, availableBytes: 499 })
  await expect(noSpace.validate(projectId, edl)).rejects.toMatchObject({ code: 'HUA_COMPOSE_NO_SPACE' })
})

it('预检按清单需要调用 CMP-2a 的叠化和字幕能力探测', async () => {
  const fixture = setup()
  const { projectId, edl } = fixture
  const media = (currentProjectId: typeof projectId, id: typeof edl.clips[number]['mediaId']) => {
    const assets = fixture.projects.get(currentProjectId)
    if (id === assets?.video) return { kind: 'video' as const, durationMs: 6000 }
    if (id === assets?.audio) return { kind: 'audio' as const, durationMs: 5000 }
    return undefined
  }
  const calls: string[][] = []
  const ffmpeg = {
    resolve: () => ({ ffmpeg: '/tmp/ffmpeg', ffprobe: '/tmp/ffprobe', version: 'test' }),
    async run(args: readonly string[]) { calls.push([...args]); return '' },
    async probe() { return { streams: [{ codec_name: 'h264' }, { codec_name: 'aac' }] } },
  }
  const withCapability = createFakeCompose({
    media, ffmpeg,
    estimateBytes: (_projectId, _edl, durationMs) => durationMs,
  })
  await withCapability.validate(projectId, { ...edl, captions: [] })
  expect(calls).toHaveLength(1)
  expect(calls[0]?.join(' ')).toContain('xfade=transition=fade:duration=0.2:offset=0.1')
  await expect(createFakeCompose({
    media,
    ffmpeg: { ...ffmpeg, async run() { throw new Error('encoder missing') } },
    estimateBytes: () => 1,
  }).validate(projectId, { ...edl, captions: [] })).rejects.toMatchObject({ code: 'HUA_COMPOSE_UNSUPPORTED' })
})

it('开工前再次检查空间，空间变化时不启动任务', async () => {
  const { projectId, edl } = project()
  let available = 1000
  const fake = createFakeCompose({
    media: () => ({ kind: 'video', durationMs: 6000 }),
    estimateBytes: () => 1000,
    availableBytes: () => available,
  })
  const queued = await fake.create(projectId, { ...edl, tracks: [] }, person, uuidv7())
  available = 999
  await fake.start(projectId, queued.taskId)
  expect(fake.get(projectId, queued.taskId)).toMatchObject({
    status: 'failed', error: { code: 'HUA_COMPOSE_NO_SPACE', stage: 'check' },
  })
})

it('独立实例不共享任务，列表按创建毫秒和 ID 倒序截取', async () => {
  const { fake, projectId, edl } = setup()
  const tasks = await Promise.all(Array.from({ length: 21 }, () => fake.create(projectId, edl, person, uuidv7())))
  const ordered = tasks.map(view => view.taskId).sort().reverse()
  expect(fake.list(projectId, 20).map(view => view.taskId)).toEqual(ordered.slice(0, 20))
  expect(fake.list(projectId, 1).map(view => view.taskId)).toEqual(ordered.slice(0, 1))
  expect(setup().fake.list(projectId, 20)).toEqual([])
  const missing = ComposeTaskIdSchema.parse(uuidv7())
  expect(() => fake.get(projectId, missing)).toThrow(expect.objectContaining({ code: 'HUA_COMPOSE_NOT_FOUND' }))
  await expect(fake.cancel(projectId, missing)).rejects.toMatchObject({ code: 'HUA_COMPOSE_NOT_FOUND' })
})
