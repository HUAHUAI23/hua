import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import LocalAttachmentStore from '@deepseek-ai/dsh-attachment-local'
import { createUserMessage, LlmAdapter, ToolCallId, type LlmResolvedModelInfo, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { toPiContext } from '@deepseek-ai/dsh-llm-pi-ai/src/context.ts'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as sqlite from '@deepseek-ai/dsh-session-persistence-sqlite'
import * as tool from '@hua/tool-media'
import * as kit from '@hua/agent-kit'
import * as db from '@hua/db'
import * as media from '@hua/media-store'
import sharp from 'sharp'
import { assert, expect, it, onTestFinished, vi } from 'vitest'
import MediaAttachmentStore from '../src/index.ts'

const sessionId = SessionId('view-image')
const callId = ToolCallId('view-1')
const route = { provider: 'mock', model: 'vision' }

class ViewAdapter extends LlmAdapter {
  mediaId?: string

  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return { provider, id: model, name: model, inputModalities: ['text', 'image'] }
  }

  async * stream(): AsyncIterable<StreamChunk> {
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
