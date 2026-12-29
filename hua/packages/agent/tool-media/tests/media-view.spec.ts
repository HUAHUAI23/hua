import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import LocalAttachmentStore from '@deepseek-ai/dsh-attachment-local'
import { createUserMessage, LlmAdapter, ToolCallId, type LlmResolvedModelInfo, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { toPiContext } from '@deepseek-ai/dsh-llm-pi-ai/src/context.ts'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as kit from '@hua/agent-kit'
import * as db from '@hua/db'
import * as media from '@hua/media-store'
import sharp from 'sharp'
import { assert, expect, it, onTestFinished, vi } from 'vitest'
import { managed } from '../../../media/ffmpeg/tests/managed.ts'
import * as plugin from '../src/index.ts'

const sessionId = SessionId('view-image')
const callId = ToolCallId('view-1')
const missingId = '018f2f4e-7a50-7cc0-8a13-000000000001'
const route = { provider: 'mock', model: 'vision' }

class ViewAdapter extends LlmAdapter {
  request?: { mediaId: string; frameTimesMs?: number[] }

  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return { provider, id: model, name: model, inputModalities: model === 'vision' ? ['text', 'image'] : ['text'] }
  }

  async * stream(): AsyncIterable<StreamChunk> {
    if (this.request) {
      const args = JSON.stringify(this.request)
      delete this.request
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: callId, name: 'media_view', arguments: args } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Done' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function host(home: string) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(jsonl, { root: join(home, 'sessions') })
  await ctx.plugin(LocalAttachmentStore, { dshHome: home })
  const adapter = new ViewAdapter()
  ctx.llm.registerAdapter([route.provider], adapter)
  await mountAgentLoopTestHarness(ctx)
  return { ctx, adapter }
}

async function setup(model = route.model) {
  const home = await mkdtemp(join(tmpdir(), 'hua-view-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  vi.stubEnv('HUA_HOME', home)
  onTestFinished(() => { vi.unstubAllEnvs() })
  const { ctx, adapter } = await host(home)
  await ctx.plugin(db)
  await ctx.plugin(media)
  await ctx.plugin(kit)
  const registration = ctx.plugin(plugin)
  await registration
  const { agent } = await ctx.agents.create({ sessionId, agentOptions: { ...route, model } })
  const get = vi.spyOn(ctx.mediaStore, 'get')
  const open = vi.spyOn(ctx.mediaStore, 'open')
  const save = vi.spyOn(ctx.attachments, 'saveImages')
  const invoke = (args: object, signal = new AbortController().signal) => executeModelToolFixture(ctx, {
    name: 'media_view', callId, arguments: args, agent, signal,
  })
  async function view(request: NonNullable<ViewAdapter['request']>) {
    adapter.request = request
    const idle = new Promise<void>(resolve => {
      const dispose = ctx.on('agent/status', event => {
        if (event.agent === agent && event.status === 'idle') { dispose(); resolve() }
      })
    })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'View the media.' }], source: { kind: 'user' } }))
    await idle
  }
  return { ctx, view, registration, home, get, open, save, invoke }
}

it('persists the image before tool/result and projects the reopened attachment into a pi-ai tool result', async () => {
  const { ctx, view, home, get, open, save } = await setup()
  const file = join(home, 'original.png')
  const bytes = await sharp({ create: { width: 23, height: 17, channels: 3, background: 'red' } }).png().toBuffer()
  await writeFile(file, bytes)
  const { id: mediaId } = await ctx.mediaStore.importFile(file, { purpose: 'upload' })
  await view({ mediaId })
  expect(open).toHaveBeenCalledExactlyOnceWith(mediaId, undefined, expect.any(AbortSignal))
  expect(save).toHaveBeenCalledExactlyOnceWith([{ data: bytes, mediaType: 'image/png' }])
  const saved = save.mock.results[0]
  assert(saved?.type === 'return')
  const [ref] = await saved.value
  assert.isDefined(ref)
  await ctx.fiber.dispose()
  get.mockClear()
  open.mockClear()

  const { ctx: cold } = await host(home)
  const resumed = await cold.agents.resume({ resumeSessionId: sessionId })
  const events = await resumed.agent.session.readEvents()
  const result = events.find(event => event.type === 'tool/result')
  assert.isDefined(result)
  expect(result.data.meta).toEqual({
    schema: 'hua.media-view.v1', version: 1, mediaId, mime: 'image/png', width: 23, height: 17,
    durationMs: null, thumbnail: { mediaId, variant: 'thumb' }, frames: [],
  })
  const { message } = result.data
  expect(message.content).toEqual([
    { type: 'text', text: `Image ${mediaId} (image/png, 23 × 17 px)` },
    { type: 'image', attachment: ref },
  ])
  expect(JSON.stringify(result)).not.toMatch(/original\.png|data:image|https?:|file:|iVBORw0/)
  const block = message.content.find(item => item.type === 'image')
  assert.isDefined(block)
  expect((await cold.attachments.readImage(block.attachment)).ref).toEqual(ref)
  const request = await toPiContext({ ...route, messages: [message] }, {
    attachments: cold.attachments, resolveImageAccess: () => undefined,
  })
  const toolResult = request.messages[0]
  assert(toolResult?.role === 'toolResult')
  expect(toolResult.toolCallId).toBe(callId)
  const image = toolResult.content.find(item => item.type === 'image')
  assert.isDefined(image)
  expect(image.mimeType).toBe('image/png')
  expect(image.data).toMatch(/\S/)
  expect(get).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
})

it('removes the instant read tool with its plugin', async () => {
  const { ctx, registration } = await setup()
  expect(ctx.huaTools.get('media_view')).toEqual({ sideEffect: 'read', kind: 'instant' })
  await registration.dispose()
  expect(ctx.tools.get('media_view')).toBeUndefined()
})

it('reports a missing media ID without writing an attachment', async () => {
  const { invoke, get, open, save } = await setup()
  expect(await invoke({ mediaId: missingId })).toMatchObject({
    isError: true, error: { info: { code: 'HUA_MEDIA_NOT_FOUND' } },
  })
  expect(get).toHaveBeenCalledWith(missingId)
  expect(open).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
})

it('rejects text-only models before media access', async () => {
  const { invoke, get, save } = await setup('text')
  expect(await invoke({ mediaId: missingId })).toMatchObject({
    isError: true, error: { info: { code: 'HUA_MEDIA_MODALITY_UNSUPPORTED' } },
  })
  expect(get).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
})

it.each([{ mediaId: 'invalid' }, { mediaId: missingId, path: '/private/video' }])('rejects invalid media arguments %o', async args => {
  const { invoke, get } = await setup()
  expect(await invoke(args)).toMatchObject({ isError: true, error: { info: { code: 'HUA_MEDIA_INVALID_ARGS' } } })
  expect(get).not.toHaveBeenCalled()
})

it('keeps host failure details out of the tool response', async () => {
  const { invoke, get } = await setup()
  get.mockImplementationOnce(() => { throw new Error('private/path.png') })
  const result = await invoke({ mediaId: missingId })
  expect(result).toMatchObject({ isError: true, error: { info: { code: 'HUA_MEDIA_UNAVAILABLE' } } })
  expect(JSON.stringify(result)).not.toContain('private/path.png')
})

async function importVideo(ctx: Context, home: string) {
  const file = join(home, 'original.mp4')
  ctx.provide('ffmpeg', {
    resolve: () => ({ ffmpeg: '/ffmpeg', ffprobe: '/ffprobe', version: 'test' }),
    async probe() {
      return { format: { format_name: 'mp4', duration: '2' }, streams: [{ codec_type: 'video', width: 64, height: 32 }] }
    },
    async run(args) {
      const output = args.at(-1)
      assert.isDefined(output)
      if (output === '-') return 'frame:0    pts:0       pts_time:0\nlavfi.signalstats.YAVG=255\n'
      const background = args[args.indexOf('-ss') + 1] === '0.000' ? 'red' : 'blue'
      await sharp({ create: { width: 64, height: 32, channels: 3, background } }).png().toFile(output)
      return ''
    },
  })
  await writeFile(file, Buffer.from('0000ftypmp42video'))
  return ctx.mediaStore.importFile(file, { purpose: 'compose_output' })
}

async function setupVideo(real = false) {
  const fixture = await setup()
  const { ctx, home } = fixture
  const { id: mediaId, sha256 } = real ? await importRealVideo(ctx, home) : await importVideo(ctx, home)
  // Join the import's thumbnail and poster work before observing or faulting tool requests.
  await ctx.mediaDerive.derive(mediaId, { kind: 'thumb' })
  const derive = vi.spyOn(ctx.mediaDerive, 'derive')
  return { ...fixture, mediaId, sha256, derive }
}

it('rejects missing, empty, fractional and out-of-range times before decoding', async () => {
  const { ctx, mediaId, invoke, derive, save } = await setupVideo()
  for (const frameTimesMs of [undefined, [], [-1], [0.5], [0, 2000], [2001]]) {
    expect(await invoke({ mediaId, frameTimesMs })).toMatchObject({
      isError: true, error: { info: { code: 'HUA_MEDIA_INVALID_ARGS' } },
    })
  }
  const frameTimesMs = Array.from({ length: ctx.attachments.imageLimits.maxImagesPerMessage + 1 }, () => 0)
  expect(await invoke({ mediaId, frameTimesMs })).toMatchObject({
    isError: true, error: { info: { code: 'TOO_MANY_IMAGES' } },
  })
  expect(derive).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
})

it('rejects frame selection on a still image before reading its bytes', async () => {
  const { ctx, home, invoke, open, save } = await setup()
  const file = join(home, 'still.png')
  await sharp({ create: { width: 23, height: 17, channels: 3, background: 'red' } }).png().toFile(file)
  const { id: mediaId } = await ctx.mediaStore.importFile(file, { purpose: 'upload' })
  await ctx.mediaDerive.derive(mediaId, { kind: 'thumb' })
  const derive = vi.spyOn(ctx.mediaDerive, 'derive')
  expect(await invoke({ mediaId, frameTimesMs: [0] })).toMatchObject({
    isError: true, error: { info: { code: 'HUA_MEDIA_INVALID_ARGS' } },
  })
  expect(open).not.toHaveBeenCalled()
  expect(derive).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
})

it('honors a Host denial for an existing video before accessing MED', async () => {
  const { ctx, mediaId, invoke, get, derive, save } = await setupVideo()
  get.mockClear()
  ctx.on('tools/pre-execute', async () => ({ kind: 'deny' as const, reason: 'Video access denied' }))
  expect(await invoke({ mediaId, frameTimesMs: [0] })).toMatchObject({
    isError: true, error: { message: 'Video access denied' },
  })
  expect(get).not.toHaveBeenCalled()
  expect(derive).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
})

it('does not publish images or expose paths when MED refuses frame access', async () => {
  const { mediaId, invoke, derive, save } = await setupVideo()
  derive.mockRejectedValueOnce(new Error('EACCES: /private/video.mp4'))
  const result = await invoke({ mediaId, frameTimesMs: [0, 1000] })
  expect(result).toMatchObject({ isError: true, error: { info: { code: 'HUA_MEDIA_UNAVAILABLE' } } })
  expect(JSON.stringify(result)).not.toContain('/private')
  expect(save).not.toHaveBeenCalled()
})

async function roundTripVideo(real: boolean) {
  const { ctx, view, home, mediaId, sha256, derive, open, save } = await setupVideo(real)
  const frameTimesMs = [1999, 0, 1999]
  await view({ mediaId, frameTimesMs })
  expect(open).not.toHaveBeenCalled()
  expect(derive).toHaveBeenCalledExactlyOnceWith(mediaId, { kind: 'frames', timesMs: frameTimesMs }, expect.any(AbortSignal))
  const derived = derive.mock.results[0]
  assert(derived?.type === 'return')
  const batch = await derived.value
  assert(batch.kind === 'frames')
  expect(save).toHaveBeenCalledExactlyOnceWith(batch.frames.map(frame => ({ data: frame.bytes, mediaType: 'image/png' })))
  const saved = save.mock.results[0]
  assert(saved?.type === 'return')
  const refs = await saved.value
  expect(refs).toHaveLength(3)
  expect(refs[0]).toEqual(refs[2])
  expect(refs[0]).not.toEqual(refs[1])
  await ctx.fiber.dispose()
  await rm(join(home, 'media-derived', sha256), { recursive: true })

  const { ctx: cold } = await host(home)
  const { agent } = await cold.agents.resume({ resumeSessionId: sessionId })
  const events = await agent.session.readEvents()
  const result = events.find(event => event.type === 'tool/result')
  assert.isDefined(result)
  expect(result.data.meta).toEqual({
    schema: 'hua.media-view.v1', version: 1, mediaId, mime: 'video/mp4', width: 64, height: 32,
    durationMs: 2000, thumbnail: { mediaId, variant: 'thumb' },
    frames: refs.map(({ attachmentId }, index) => ({
      timeMs: frameTimesMs[index], derivationId: batch.id, index, attachmentId,
    })),
  })
  const { message } = result.data
  expect(message.content).toEqual([
    { type: 'text', text: `Video ${mediaId} (video/mp4, 64 × 32 px, 2000 ms). Frames at 1999, 0, 1999 ms in order.` },
    ...refs.map(attachment => ({ type: 'image', attachment })),
  ])
  expect(JSON.stringify(result)).not.toMatch(/original\.mp4|data:image|https?:|file:|iVBORw0|media-derived/)
  const request = await toPiContext({ ...route, messages: [message] }, {
    attachments: cold.attachments, resolveImageAccess: () => undefined,
  })
  const projected = request.messages[0]
  assert(projected?.role === 'toolResult')
  const images = projected.content.filter(block => block.type === 'image')
  expect(images).toHaveLength(3)
  for (const [index, image] of images.entries()) {
    const pixel = await sharp(Buffer.from(image.data, 'base64')).raw().toBuffer()
    expect(pixel[index === 1 ? 0 : 2]).toBeGreaterThan(240)
    expect(pixel[index === 1 ? 2 : 0]).toBeLessThan(15)
  }
}

async function importRealVideo(ctx: Context, home: string) {
  const ffmpeg = await managed(home)
  ctx.provide('ffmpeg', ffmpeg)
  const file = join(home, 'original.mp4')
  await ffmpeg.run(['-f', 'lavfi', '-i',
    'color=red:s=64x32:r=10:d=1[a];color=blue:s=64x32:r=10:d=1[b];[a][b]concat=n=2:v=1:a=0',
    '-c:v', 'mpeg4', file])
  return ctx.mediaStore.importFile(file, { purpose: 'compose_output' })
}

it('replays ordered frames from attachments without MED after clearing the cache', () => roundTripVideo(false))

it.runIf(existsSync('/usr/bin/ffmpeg') && existsSync('/usr/bin/ffprobe'))(
  'replays the first and last displayed frames from a real two-color video', { timeout: 30_000 }, () => roundTripVideo(true),
)

it('returns no partial batch if decoding the second frame fails', async () => {
  const { ctx, mediaId, invoke, save } = await setupVideo()
  const run = ctx.ffmpeg.run.bind(ctx.ffmpeg)
  vi.spyOn(ctx.ffmpeg, 'run').mockImplementationOnce(run).mockRejectedValueOnce(new Error('private decoder detail'))
  const result = await invoke({ mediaId, frameTimesMs: [0, 1000] })
  expect(result).toMatchObject({ isError: true, error: { info: { code: 'HUA_MEDIA_DERIVE_FAILED' } } })
  expect(JSON.stringify(result)).not.toContain('private decoder detail')
  expect(save).not.toHaveBeenCalled()
})

it('cancels the MED subscription during decoding without publishing attachments', async () => {
  const { ctx, mediaId, invoke, derive, save } = await setupVideo()
  const controller = new AbortController()
  vi.spyOn(ctx.ffmpeg, 'run').mockImplementationOnce(async () => {
    controller.abort()
    throw new Error('decoder stopped')
  })
  const result = await invoke({ mediaId, frameTimesMs: [0] }, controller.signal)
  expect(result.isError).toBe(true)
  expect(derive.mock.calls[0]?.[2]?.aborted).toBe(true)
  expect(save).not.toHaveBeenCalled()
})
