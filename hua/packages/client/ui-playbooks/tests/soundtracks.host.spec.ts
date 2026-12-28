/** 配乐目录只使用当前画布和它所属素材库的音频。 */
import { Context } from '@deepseek-ai/cordis'
import { newCanvasId, newMediaObjectId, newProjectId, type MediaObjectId } from '@hua/ids'
import { createFakeStoryAssets } from '@hua/story-assets'
import { expect, it } from 'vitest'
import { listSoundtracks } from '../src/index.ts'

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
