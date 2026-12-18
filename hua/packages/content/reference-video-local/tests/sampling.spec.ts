/** 真实 VFR 文件通过受管 FFmpeg、MED 和 REF 完成采样与本地读取。 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { openTestDatabase } from '@hua/db'
import * as documents from '@hua/documents'
import { newProjectId } from '@hua/ids'
import * as media from '@hua/media-store'
import * as local from '@hua/reference-video-local'
import { expect, it, onTestFinished, vi } from 'vitest'
import { managed } from '../../../media/ffmpeg/tests/managed.ts'

const scope = { kind: 'project', id: newProjectId() } as const
const range = { startMs: 0, endMs: 2000 }
const notFound = { code: 'HUA_REF_NOT_FOUND' }
const failed = { code: 'HUA_REF_SAMPLE_FAILED' }
const videoTest = it.runIf(existsSync('/usr/bin/ffmpeg') && existsSync('/usr/bin/ffprobe'))

async function setup() {
  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const home = dirname(path)
  const ffmpeg = await managed(home)
  const ctx = new Context()
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  vi.stubEnv('HUA_HOME', home)
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })
  ctx.provide('huaDb', database)
  ctx.provide('ffmpeg', ffmpeg)
  await ctx.plugin(documents)
  await ctx.plugin(media)
  await ctx.plugin(local)
  const doc = ctx.documents.create(scope, { kind: 'storyboard', title: '分镜', content: '', author: 'person' })
  const file = join(home, 'vfr.mp4')
  // 0、100、1500、1900 ms，第二帧保持 1.4 秒，两个中间目标应只取一次。
  await ffmpeg.run([
    '-f', 'lavfi', '-i', 'testsrc2=s=64x32:r=10:d=2',
    '-vf', "select='eq(n,0)+eq(n,1)+eq(n,15)+eq(n,19)'", '-fps_mode', 'vfr', '-c:v', 'mpeg4', file,
  ])
  const original = await ctx.mediaStore.importFile(file, { purpose: 'upload' })
  let allowed = true
  const service = local.createReferenceStorage(ctx, { current: () => scope, canReadMedia: () => allowed })
  const { referenceId: id } = service.attach(scope, doc.id, original.id)
  const produced: media.DerivedEvent[] = []
  ctx.on('hua/media/derived', event => { produced.push(event) })
  return { ctx, id, service, produced, fetch, revoke: () => { allowed = false } }
}

videoTest('变帧率素材按显示时间去重，末帧、预览和重采样共用本地派生，零外发', async () => {
  const { id, service, produced, fetch, revoke } = await setup()
  const sample = await service.sample(id, range)
  expect(sample.frames.map(frame => frame.timeMs)).toEqual([0, 100, 1900])
  expect(sample.limitations).toContain('采样可能漏掉快速切换的镜头')
  const last = sample.frames.at(-1)
  if (!last) throw new Error('缺少末帧')
  expect(Object.keys(last).sort()).toEqual(['preview', 'sha256', 'timeMs'])
  const bytes = await service.preview(id, last.preview)
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(last.sha256)
  expect(await service.sample(id, range)).toEqual(sample)
  expect(produced.map(event => event.status)).toEqual(['ready', 'ready', 'ready'])

  const short = await service.sample(id, { startMs: 101, endMs: 1900 })
  expect(short.frames.map(frame => frame.timeMs)).toEqual([1500])
  expect(short.limitations).toContain('只有一帧，无法判断运镜')
  expect(short.sampleId).not.toBe(sample.sampleId)
  await expect(service.preview(id, last.preview)).rejects.toMatchObject(notFound)
  const tail = await service.sample(id, { startMs: 1900, endMs: 1901 })
  expect(tail.frames.map(frame => frame.sha256)).toEqual([last.sha256])
  expect(produced).toHaveLength(4)
  const [frame] = tail.frames
  if (!frame) throw new Error('缺少单帧预览')
  revoke()
  await expect(service.preview(id, frame.preview)).rejects.toMatchObject(notFound)
  await expect(service.sample(id, range)).rejects.toMatchObject(notFound)
  expect(fetch).not.toHaveBeenCalled()
}, 30_000)

// 改编 mina decompose.test.ts 的局部失败和单帧降级场景。
videoTest('部分解码失败保留可用帧并提示漏采，恢复后更换采样，全部失败不发布', async () => {
  const { ctx, id, service, fetch } = await setup()
  const failure = new media.MediaError('HUA_MEDIA_DERIVE_FAILED')
  const derive = vi.spyOn(ctx.mediaDerive, 'derive')
  derive.mockRejectedValueOnce(failure).mockRejectedValueOnce(failure)
  const partial = await service.sample(id, range)
  expect(partial.frames.map(frame => frame.timeMs)).toEqual([1900])
  expect(partial.limitations).toContain('有 2 帧未能解码')
  const recovered = await service.sample(id, range)
  expect(recovered.sampleId).not.toBe(partial.sampleId)
  expect(recovered.frames).toHaveLength(3)
  derive.mockRejectedValue(failure)
  await expect(service.sample(id, range)).rejects.toMatchObject(failed)
  derive.mockRestore()
  const [first] = recovered.frames
  if (!first) throw new Error('缺少恢复后的帧')
  service.detach(id)
  await expect(service.preview(id, first.preview)).rejects.toMatchObject(notFound)
  expect(fetch).not.toHaveBeenCalled()
}, 30_000)
