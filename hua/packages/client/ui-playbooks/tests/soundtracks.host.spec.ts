/** 配乐目录只使用当前画布和它所属素材库的音频。 */
import { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import { NodeDataSchema } from '@hua/contracts'
import { newCanvasId, newMediaObjectId, newProjectId, newSlotItemId, uuidv7, type MediaObjectId } from '@hua/ids'
import type { ScriptId } from '@hua/playbooks/types'
import { createFakeStoryAssets } from '@hua/story-assets'
import { expect, it } from 'vitest'
import { WritingContext, listSoundtracks } from '../src/index.ts'

it('仅有视频槽位时可选参考音频，与上传节点和素材库重复时按原件去重', () => {
  const ctx = new Context()
  const canvasId = newCanvasId()
  const direct = newMediaObjectId()
  const uploaded = newMediaObjectId()
  const voice = newMediaObjectId()
  const missing = newMediaObjectId()
  const assets = createFakeStoryAssets()
  ctx.provide('storyAssets', assets)
  const frame = { position: { x: 0, y: 0 } }
  const video = (...ids: MediaObjectId[]) => NodeDataSchema.parse({
    nodeType: 'video_generation', title: '渡口', prompt: '', params: {}, mediaView: { versions: [] },
    mediaSlots: {
      referenceAudios: ids.map((mediaObjectId, order) => ({
        id: newSlotItemId(), order, required: true, source: { type: 'media_object', mediaObjectId },
      })),
    },
  })
  const videoNode = { frame, data: video(direct) }
  const nodes = [videoNode]
  ctx.provide('canvas', {
    get: () => ({}),
    read: () => ({ nodes }),
  })
  ctx.provide('mediaStore', { get(id: MediaObjectId) {
    if (id === missing) throw Object.assign(new Error(), { code: 'HUA_MEDIA_UNAVAILABLE' })
    return { mime: 'audio/wav', durationMs: 2500 }
  } })
  expect(listSoundtracks(ctx, canvasId).items).toEqual([
    { name: '渡口', source: 'canvas', mediaId: direct, durationMs: 2500, mimeType: 'audio/wav' },
  ])

  assets.upsert({ kind: 'canvas', id: canvasId }, { type: 'character', name: '小雨', voiceMediaId: voice }, { author: 'person' })
  videoNode.data = video(direct, uploaded, voice, missing)
  nodes.push({ frame, data: NodeDataSchema.parse({
    nodeType: 'local_upload', title: '海浪', media: { kind: 'audio', mediaObjectId: uploaded, mimeType: 'audio/wav' },
  }) })
  expect(listSoundtracks(ctx, canvasId).items).toMatchObject([
    { name: '海浪', source: 'canvas', mediaId: uploaded },
    { name: '渡口 · 1', source: 'canvas', mediaId: direct, durationMs: 2500, mimeType: 'audio/wav' },
    { name: '渡口 · 3', source: 'canvas', mediaId: voice },
    { name: '渡口 · 4', source: 'canvas', mediaId: missing, durationMs: 0 },
  ])
})

it.each([true, false])('按画布归属查主声音和其他声音，去重且保留丢失文件（项目画布 %s）', project => {
  const ctx = new Context()
  const canvasId = newCanvasId()
  const projectId = project ? newProjectId() : undefined
  const shared = newMediaObjectId()
  const missing = newMediaObjectId()
  const secondary = newMediaObjectId()
  const assets = createFakeStoryAssets()
  const origin = { author: 'person' } as const
  const scope = projectId ? { kind: 'project', id: projectId } as const : { kind: 'canvas', id: canvasId } as const
  const actor = assets.upsert(scope, { type: 'character', name: '小雨', voiceMediaId: shared }, origin)
  assets.changeVoice(actor.id, secondary, 'bind')
  assets.upsert({ kind: 'canvas', id: newCanvasId() }, { type: 'character', name: '其他', voiceMediaId: newMediaObjectId() }, origin)
  ctx.provide('storyAssets', assets)
  ctx.provide('canvas', {
    get: () => ({ projectId }),
    read: () => ({ nodes: [shared, missing].map((mediaObjectId, i) => ({
      frame: { position: { x: 50, y: 0 }, size: { width: 320, height: 240 } },
      data: { nodeType: 'local_upload', title: '录音' + String(i), media: { kind: 'audio', mediaObjectId } },
    })) }),
  })
  ctx.provide('mediaStore', { get(id: MediaObjectId) {
    if (id === missing) throw Object.assign(new Error(), { code: 'HUA_MEDIA_FILE_MISSING' })
    return { mime: 'audio/wav', durationMs: 1234 }
  } })
  expect(listSoundtracks(ctx, canvasId)).toMatchObject({ x: 430, items: [
    { name: '录音0', source: 'canvas', mediaId: shared, durationMs: 1234 },
    { name: '录音1', source: 'canvas', mediaId: missing, durationMs: 0 },
    { name: '小雨 · 2', source: 'asset', mediaId: secondary, durationMs: 1234 },
  ] })
})

it('WritingContext 在入队时附带有效定稿快照，作品读取失败时保留位置快照', async () => {
  const ctx = new Context()
  const sessionId = 'session-writing' as SessionId
  const scriptId = brandString<ScriptId>(uuidv7())
  const ep1Doc = uuidv7()
  let throwOnRead = false
  ctx.provide('remoteAccess', {})
  ctx.provide('typert', { registerService: () => () => {} })
  ctx.provide('typertGateway', { register: () => () => {} })
  ctx.provide('agents', {})
  ctx.provide('playbooks', {
    read(id: unknown) {
      if (throwOnRead || id !== scriptId) throw new Error('missing script')
      return { finalDrafts: [{ episode: 1, documentId: ep1Doc, version: 2 }] }
    },
  })
  const service = new WritingContext(ctx)
  const controller = new AbortController()
  const iterator = service.follow(sessionId, {
    scriptId,
    title: '雾港灯塔',
    expectedRevision: 3,
    position: { stageId: 'drafts', stepId: 'write', episode: 1 },
    stage: '分集剧本',
    step: '剧本',
  }, controller.signal)[Symbol.asyncIterator]()
  const first = await iterator.next()
  expect(first.value).toBe(true)

  const session = { id: sessionId } as Session
  const agent = { session } as Agent
  const firstMessage = createUserMessage({ content: [{ type: 'text', text: '请制作《雾港灯塔》' }], source: { kind: 'user' } })
  ctx.emit('agent/inbox/inserted', { agent, message: firstMessage })

  const step1 = await ctx.waterfall('agent/pre-step', { agent, signal: controller.signal }, async (): Promise<PreStepDecision> => ({
    kind: 'enter',
    messages: [firstMessage],
  }))
  expect(step1.kind).toBe('enter')
  if (step1.kind === 'enter') {
    expect(step1.messages).toHaveLength(2)
    const snapshotText = step1.messages[1]?.content[0]
    expect(snapshotText?.type).toBe('text')
    if (snapshotText?.type === 'text') {
      expect(snapshotText.text).toContain(`"documentId":"${ep1Doc}"`)
    }
  }

  throwOnRead = true
  const secondMessage = createUserMessage({ content: [{ type: 'text', text: '继续查看' }], source: { kind: 'user' } })
  ctx.emit('agent/inbox/inserted', { agent, message: secondMessage })
  const step2 = await ctx.waterfall('agent/pre-step', { agent, signal: controller.signal }, async (): Promise<PreStepDecision> => ({
    kind: 'enter',
    messages: [secondMessage],
  }))
  if (step2.kind === 'enter') {
    expect(step2.messages).toHaveLength(2)
    const snapshotText = step2.messages[1]?.content[0]
    expect(snapshotText?.type).toBe('text')
    if (snapshotText?.type === 'text') {
      expect(snapshotText.text).toContain(`"scriptId":"${scriptId}"`)
      expect(snapshotText.text).not.toContain('"finalDrafts":')
    }
  }
  controller.abort()
})
