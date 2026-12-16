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
import * as plugin from '../src/index.ts'

const sessionId = SessionId('view-image')
const callId = ToolCallId('view-1')
const missingId = '018f2f4e-7a50-7cc0-8a13-000000000001'
const route = { provider: 'mock', model: 'vision' }

class ViewAdapter extends LlmAdapter {
  mediaId?: string

  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return { provider, id: model, name: model, inputModalities: model === 'vision' ? ['text', 'image'] : ['text'] }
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
  const invoke = (args: object) => executeModelToolFixture(ctx, {
    name: 'media_view', callId, arguments: args, agent, signal: new AbortController().signal,
  })
  return { ctx, adapter, agent, registration, home, get, open, save, invoke }
}

it('persists the image before tool/result and projects the reopened attachment into a pi-ai tool result', async () => {
  const { ctx, adapter, agent, home, get, open, save } = await setup()
  const file = join(home, 'original.png')
  const bytes = await sharp({ create: { width: 23, height: 17, channels: 3, background: 'red' } }).png().toBuffer()
  await writeFile(file, bytes)
  const { id: mediaId } = await ctx.mediaStore.importFile(file, { purpose: 'upload' })
  adapter.mediaId = mediaId
  const idle = new Promise<void>(resolve => {
    const dispose = ctx.on('agent/status', event => {
      if (event.agent === agent && event.status === 'idle') { dispose(); resolve() }
    })
  })
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'View the image.' }], source: { kind: 'user' } }))
  await idle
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

it.each([{ mediaId: 'invalid' }, { mediaId: missingId, frameTimesMs: [0] }])('rejects invalid image arguments %o', async args => {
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
