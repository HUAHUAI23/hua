import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { ApiSessionAgentController } from '@deepseek-ai/dsh-api-session-controller/src/agent.ts'
import { SessionCommandController } from '@deepseek-ai/dsh-api-session-controller/src/commands.ts'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import * as connection from '@deepseek-ai/dsh-client-connection'
import FileUploads from '@deepseek-ai/dsh-client-file-upload'
import { FileUploadRuntime } from '@deepseek-ai/dsh-client-file-upload/src/client/runtime.ts'
import type { FileUploadFetch } from '@deepseek-ai/dsh-client-file-upload/types'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import LocalAttachmentStore from '@deepseek-ai/dsh-attachment-local'
import { createUserMessage, LlmAdapter, ToolCallId, type GenerateOptions, type LlmResolvedModelInfo, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { toPiContext } from '@deepseek-ai/dsh-llm-pi-ai/src/context.ts'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as sqlite from '@deepseek-ai/dsh-session-persistence-sqlite'
import * as tool from '@hua/tool-media'
import * as kit from '@hua/agent-kit'
import * as db from '@hua/db'
import * as media from '@hua/media-store'
import sharp from 'sharp'
import { assert, expect, it, onTestFinished, vi } from 'vitest'
import { managed } from '../../ffmpeg/tests/managed.ts'
import { MediaObjectIdSchema } from '@hua/contracts'
import MediaAttachmentStore from '../src/index.ts'

const sessionId = SessionId('view-image')
const callId = ToolCallId('view-1')
const route = { provider: 'mock', model: 'vision' }

class ViewAdapter extends LlmAdapter {
  mediaId?: string

  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return { provider, id: model, name: model, inputModalities: ['text', 'image'] }
  }

  request?: GenerateOptions

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.request = options
    if (this.mediaId) {
      const args = JSON.stringify({ mediaId: this.mediaId })
      delete this.mediaId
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

it('selects only the media attachment provider in the Hua profile', () => {
  const layers = ['packages/bundle/base', 'packages/bundle/web-app', 'hua/bundle/hua-base'].map(bundle =>
    loadOverlayPatches('hua-attachments', fileURLToPath(new URL(`../../../../../${bundle}/cordis.patch.yml`, import.meta.url))),
  )
  const providers = composeEntries(layers).filter(entry =>
    entry.name === '@deepseek-ai/dsh-attachment-local' || entry.name === '@hua/attachments-media',
  )
  expect(providers.filter(entry => !entry.disabled).map(entry => entry.name)).toEqual(['@hua/attachments-media'])
})

async function host(home: string, provider: 'local' | 'media' = 'media') {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(sqlite, { root: join(home, 'sessions'), compression: 'none' })
  await ctx.plugin(db)
  await ctx.plugin(media)
  if (provider === 'local') await ctx.plugin(LocalAttachmentStore, {})
  else await ctx.plugin(MediaAttachmentStore, {})
  const adapter = new ViewAdapter()
  ctx.llm.registerAdapter([route.provider], adapter)
  await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(kit)
  await ctx.plugin(tool)
  return { ctx, adapter }
}

it('restores user and media_view images from one stored object after a Host restart', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hua-attachment-host-'))
  vi.stubEnv('HUA_HOME', home)
  vi.stubEnv('DSH_HOME', join(home, 'dsh'))
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  })
  const { ctx, adapter } = await host(home)
  const data = await sharp({ create: { width: 23, height: 17, channels: 3, background: 'red' } }).png().toBuffer()
  const ref = await ctx.attachments.saveImage({ data, mediaType: 'image/png', name: 'red.png' })
  const mediaId = ctx.huaDb.read(db => db.get('SELECT media_id FROM attachment_images WHERE attachment_id=?', [ref.attachmentId]))?.media_id
  assert(typeof mediaId === 'string')
  adapter.mediaId = mediaId
  const { agent } = await ctx.agents.create({ sessionId, agentOptions: route })
  const idle = new Promise<void>(resolve => {
    const dispose = ctx.on('agent/status', event => {
      if (event.agent === agent && event.status === 'idle') { dispose(); resolve() }
    })
  })
  agent.followup(createUserMessage({ content: [{ type: 'image', attachment: ref }], source: { kind: 'user' } }))
  await idle
  await ctx.fiber.dispose()

  const { ctx: cold } = await host(home)
  const get = vi.spyOn(cold.mediaStore, 'get')
  const open = vi.spyOn(cold.mediaStore, 'open')
  const publish = vi.spyOn(cold.mediaStore, 'importStream')
  const derive = vi.spyOn(cold.mediaDerive, 'derive')
  const resumed = await cold.agents.resume({ resumeSessionId: sessionId })
  const events = await resumed.agent.session.readEvents()
  const user = events.find(event => event.type === 'user/message')
  const result = events.find(event => event.type === 'tool/result')
  assert.isDefined(user)
  assert.isDefined(result)
  expect(result.data.meta).toMatchObject({ schema: 'hua.media-view.v1', mediaId })
  expect(cold.huaDb.read(db => db.all('SELECT id FROM media_objects'))).toEqual([{ id: mediaId }])
  expect(get).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
  for (const message of [user.data, result.data.message]) {
    const image = message.content.find(block => block.type === 'image')
    assert.isDefined(image)
    expect(image.attachment.attachmentId).toBe(ref.attachmentId)
    expect(Buffer.from((await cold.attachments.readImage(image.attachment)).data)).toEqual(data)
  }
  const { messages } = await toPiContext({ ...route, messages: [user.data, result.data.message] }, {
    attachments: cold.attachments,
    resolveImageAccess: () => undefined,
  })
  const image = { type: 'image', mimeType: 'image/png', data: data.toString('base64') }
  expect(messages.map(message => message.role)).toEqual(['user', 'toolResult'])
  for (const message of messages) {
    assert(message.role === 'user' || message.role === 'toolResult')
    expect(message.content).toContainEqual(image)
  }
  expect(publish).not.toHaveBeenCalled()
  expect(derive).not.toHaveBeenCalled()
})

it('reads and projects old local images after switching the Host attachment provider', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hua-attachment-legacy-'))
  vi.stubEnv('HUA_HOME', home)
  vi.stubEnv('DSH_HOME', join(home, 'dsh'))
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  })
  const { ctx } = await host(home, 'local')
  const data = await sharp({ create: { width: 23, height: 17, channels: 3, background: 'red' } }).png().toBuffer()
  const ref = await ctx.attachments.saveImage({ data, mediaType: 'image/png', name: 'legacy.png' })
  const { agent } = await ctx.agents.create({ sessionId, agentOptions: route })
  const idle = new Promise<void>(resolve => {
    const dispose = ctx.on('agent/status', event => {
      if (event.agent === agent && event.status === 'idle') { dispose(); resolve() }
    })
  })
  agent.followup(createUserMessage({ content: [{ type: 'image', attachment: ref }], source: { kind: 'user' } }))
  await idle
  await ctx.fiber.dispose()

  const { ctx: cold } = await host(home)
  const get = vi.spyOn(cold.mediaStore, 'get')
  const open = vi.spyOn(cold.mediaStore, 'open')
  const publish = vi.spyOn(cold.mediaStore, 'importStream')
  const derive = vi.spyOn(cold.mediaDerive, 'derive')
  const resumed = await cold.agents.resume({ resumeSessionId: sessionId })
  const user = (await resumed.agent.session.readEvents()).find(event => event.type === 'user/message')
  const image = user?.data.content.find(block => block.type === 'image')
  assert.isDefined(user)
  assert.isDefined(image)
  expect(image.attachment).toEqual(ref)
  expect(Buffer.from((await cold.attachments.readImage(image.attachment)).data)).toEqual(data)
  const { messages } = await toPiContext({ ...route, messages: [user.data] }, {
    attachments: cold.attachments,
    resolveImageAccess: () => undefined,
  })
  expect(messages).toHaveLength(1)
  const projected = messages[0]
  assert(projected?.role === 'user')
  expect(projected.content).toContainEqual({ type: 'image', mimeType: 'image/png', data: data.toString('base64') })
  expect(get).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
  expect(publish).not.toHaveBeenCalled()
  expect(derive).not.toHaveBeenCalled()
  expect(cold.huaDb.read(db => db.all('SELECT id FROM media_objects'))).toEqual([])
})

async function desktopFiles(ctx: Context, home: string, real: boolean) {
  let video = Buffer.from('0000ftypmp42video')
  let audio = Buffer.from('RIFF0000WAVEaudio')
  if (real) {
    const ffmpeg = await managed(home)
    ctx.provide('ffmpeg', ffmpeg)
    const mp4 = join(home, 'clip.mp4')
    const wav = join(home, 'voice.wav')
    await ffmpeg.run(['-f', 'lavfi', '-i', 'color=red:s=64x32:r=10:d=2', '-c:v', 'mpeg4', mp4])
    await ffmpeg.run(['-f', 'lavfi', '-i', 'sine=duration=2', wav])
    video = await readFile(mp4)
    audio = await readFile(wav)
  } else {
    const frame = await sharp({ create: { width: 64, height: 32, channels: 3, background: 'red' } }).png().toBuffer()
    ctx.provide('ffmpeg', {
      resolve: () => ({ ffmpeg: '/ffmpeg', ffprobe: '/ffprobe', version: 'test' }),
      async probe(path) {
        return (await readFile(path)).equals(audio)
          ? { format: { format_name: 'wav', duration: '2' }, streams: [{ codec_type: 'audio' }] }
          : { format: { format_name: 'mp4', duration: '2' }, streams: [{ codec_type: 'video', width: 64, height: 32 }] }
      },
      async run(args) {
        const output = args.at(-1)
        assert.isDefined(output)
        if (output === '-') return 'frame:0    pts:0       pts_time:0\nlavfi.signalstats.YAVG=255\n'
        await writeFile(output, frame)
        return ''
      },
    })
  }
  return [
    new File([video], 'clip.mp4', { type: 'video/mp4' }),
    new File([audio], 'voice.wav', { type: 'audio/wav' }),
    new File(['%PDF-1.4\nprivate body'], 'scan.pdf', { type: 'application/pdf' }),
    new File(['# Notes\nA red frame'], 'notes.md', { type: 'text/markdown' }),
  ]
}

async function desktopUpload(real: boolean) {
  const home = await mkdtemp(join(tmpdir(), 'hua-desktop-media-'))
  vi.stubEnv('HUA_HOME', home)
  vi.stubEnv('DSH_HOME', join(home, 'dsh'))
  onTestFinished(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  })
  const { ctx, adapter } = await host(home)
  const files = await desktopFiles(ctx, home, real)
  await ctx.plugin(CommandRuntime)
  await ctx.plugin(connection)
  await ctx.plugin(FileUploads)
  const handler = ctx.connection.createSharedFetchHandler('/api')
  const fetch: FileUploadFetch = (path, init) =>
    handler.fetch(new Request(new URL(path, 'http://localhost/'), init), ctx.connection.browserPeer)
  vi.stubGlobal('__DSH_FILE_UPLOAD__', { fetch })
  const client = new Context()
  onTestFinished(() => client.fiber.dispose())
  const uploads = new FileUploadRuntime(client)
  const { agent } = await ctx.agents.create({ sessionId, agentOptions: route })
  const commands = new SessionCommandController(ctx, new ApiSessionAgentController(ctx), home)
  async function upload(file: File) {
    const result = await uploads.upload(sessionId, file, file.name, undefined, undefined, file.type)
    assert(result.ok, result.ok ? '' : result.error.message)
    expect(result.value.file).toMatchObject({ name: file.name, bytes: file.size })
    return { type: 'file' as const, receiptId: result.value.receiptId }
  }
  return { home, files, upload, ctx, adapter, commands, agent }
}

it('grants video access only after the entire prompt is accepted and retains earlier grants on failure', async () => {
  const { files, upload, ctx, commands, agent } = await desktopUpload(false)
  const [video, audio] = files
  assert(video && audio)
  const content = [await upload(video), await upload(audio)]
  const row = ctx.huaDb.read(db => db.get("SELECT id FROM media_objects WHERE mime='video/mp4'"))
  const mediaId = MediaObjectIdSchema.parse(row?.id)
  const granted = () => ctx.mediaAttachments.hasVideo(sessionId, mediaId)
  const send = (requestId: SessionRequestId) => commands.prompt({ sessionId, requestId, mode: 'queue', content },
    { kind: 'user', rpcId: requestId })
  const request = 'retry' as SessionRequestId
  const project = ctx.mediaAttachments.toModelInput.bind(ctx.mediaAttachments)
  const rejectSecond = () => vi.spyOn(ctx.mediaAttachments, 'toModelInput')
    .mockImplementationOnce(project).mockRejectedValueOnce(new Error('second attachment'))
  rejectSecond()
  await expect(send(request)).rejects.toMatchObject({ details: { reason: 'MEDIA_PROCESSING_FAILED' } })
  expect(granted()).toBe(false)
  vi.spyOn(ctx.attachments, 'admitPromptContent').mockRejectedValueOnce(new Error('message too large'))
  await expect(send(request)).rejects.toThrow('message too large')
  expect(granted()).toBe(false)
  vi.spyOn(agent, 'followup').mockImplementationOnce(() => { throw new Error('delivery failed') })
  await expect(send(request)).rejects.toThrow('delivery failed')
  expect(granted()).toBe(false)
  await expect(send(request)).resolves.toEqual({ accepted: true })
  expect(granted()).toBe(true)
  content.splice(0, 2, await upload(video), await upload(audio))
  rejectSecond()
  await expect(send('later' as SessionRequestId)).rejects.toMatchObject({ details: { reason: 'MEDIA_PROCESSING_FAILED' } })
  expect(granted()).toBe(true)
})

async function desktopRoundTrip(real: boolean) {
  const { home, files, upload, ctx, adapter, commands, agent } = await desktopUpload(real)
  const content = []
  for (const file of files) content.push(await upload(file))
  const requestId = 'desktop-round' as SessionRequestId
  const request = { sessionId, requestId, mode: 'queue' as const, content }
  const source = { kind: 'user' as const, rpcId: requestId }
  const video = ctx.huaDb.read(db => db.get("SELECT id FROM media_objects WHERE mime='video/mp4'"))
  await ctx.mediaDerive.derive(MediaObjectIdSchema.parse(video?.id), { kind: 'thumb' })
  const derive = vi.spyOn(ctx.mediaDerive, 'derive')
  derive.mockRejectedValueOnce(new Error('frame unavailable'))
  await expect(commands.prompt(request, source)).rejects.toMatchObject({ details: { reason: 'MEDIA_PROCESSING_FAILED' } })
  expect((await agent.session.readEvents()).some(event => event.type === 'agent/inbox/spliced')).toBe(false)
  const idle = new Promise<void>(resolve => {
    const dispose = ctx.on('agent/status', event => {
      if (event.agent === agent && event.status === 'idle') { dispose(); resolve() }
    })
  })
  await commands.prompt(request, source)
  await idle
  const sent = adapter.request?.messages.find(message => message.role === 'user')
  assert.isDefined(sent)
  await ctx.fiber.dispose()

  const { ctx: cold } = await host(home)
  const reprocess = vi.spyOn(cold.mediaAttachments, 'toModelInput')
  const resumed = await cold.agents.resume({ resumeSessionId: sessionId })
  const events = await resumed.agent.session.readEvents()
  const user = events.find(event => event.type === 'user/message')
  assert.isDefined(user)
  expect(user.data.content).toEqual(sent.content)
  expect(user.data.content.map(block => block.type)).toEqual(['text', 'image', 'text', 'text', 'text'])
  const image = user.data.content[1]
  assert(image?.type === 'image')
  expect((await cold.attachments.readImage(image.attachment)).data.byteLength).toBeGreaterThan(0)
  expect(reprocess).not.toHaveBeenCalled()
  const recorded = events.filter(event => event.type === 'agent/inbox/spliced' || event.type === 'user/message')
  let snapshot = recorded.map(({ type, data }) => JSON.stringify({ type, data })).join('\n') + '\n'
  snapshot = snapshot.replaceAll(user.data.id, '{{message:1}}').replaceAll(image.attachment.attachmentId, '{{frame:1}}')
  for (const file of files) {
    const row = cold.huaDb.read(db => db.get('SELECT id FROM media_objects WHERE mime=?', [file.type]))
    assert(typeof row?.id === 'string')
    const mediaId = MediaObjectIdSchema.parse(row.id)
    expect(cold.mediaAttachments.hasVideo(sessionId, mediaId)).toBe(file.type.startsWith('video/'))
    expect(cold.mediaAttachments.hasVideo(SessionId('other'), mediaId)).toBe(false)
    const signal = new AbortController().signal
    expect(await cold.mediaAttachments.readText(sessionId, mediaId, signal)).toBe(file.type.startsWith('text/') ? await file.text() : undefined)
    expect(await cold.mediaAttachments.readText(SessionId('other'), mediaId, signal)).toBeUndefined()
    expect(snapshot).toContain(row.id)
    snapshot = snapshot.replaceAll(row.id, `{{media:${file.name}}}`)
  }
  if (!real) await expect(snapshot).toMatchFileSnapshot('./desktop-media.expected.jsonl')
}

it('records desktop MP4, WAV, PDF and Markdown inputs and restores the exact model content', async () => {
  await desktopRoundTrip(false)
})

it.runIf(existsSync('/usr/bin/ffmpeg') && existsSync('/usr/bin/ffprobe'))(
  'decodes desktop media through managed FFmpeg before prompt admission', { timeout: 30_000 }, async () => {
    await desktopRoundTrip(true)
  },
)
