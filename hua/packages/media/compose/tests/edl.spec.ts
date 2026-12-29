import { HarnessError } from '@deepseek-ai/dsh-error'
import { ComposeError, ComposeConfigSchema, ComposeTaskIdSchema, EditListSchema, HUA_COMPOSE_ERROR_CODES, estimateComposeBytes, placeClips, timelineDurationMs, type EditList } from '@hua/compose'
import { newMediaObjectId, uuidv7 } from '@hua/ids'
import { expect, it } from 'vitest'

const clip = { mediaId: newMediaObjectId(), inMs: 0, outMs: 5000, audio: 'keep', dissolveMs: 1000 } as const
const last = { ...clip, outMs: 4000, audio: 'mute', dissolveMs: 0 } as const
const track = { mediaId: newMediaObjectId(), inMs: 50, outMs: 4050, atMs: 6000, gain: 2 }
const caption = { startMs: 4000, endMs: 8000, text: '上行\n下行' }
const edl: EditList = {
  version: 1,
  clips: [clip, last],
  tracks: [track, { ...track, gain: 0 }],
  captions: [{ ...caption, startMs: 0, endMs: 4000 }, caption],
  output: { size: '1920x1080', fps: 30, format: 'mp4' },
}

it('接受重复媒体、重叠混音、超出片尾的音频和相邻的多行字幕', () => {
  expect(EditListSchema.parse(edl)).toEqual(edl)
  expect(EditListSchema.safeParse({ ...edl, output: { ...edl.output, size: '1080x1920' } }).success).toBe(true)
})

it('单视频轨限 1 至 120 段，允许静音且不带附加轨', () => {
  const silent = { ...edl, tracks: [], captions: [] }
  for (const length of [0, 1, 120, 121]) {
    const clips = Array.from({ length }, () => last)
    expect(EditListSchema.safeParse({ ...silent, clips }).success).toBe(length === 1 || length === 120)
  }
})

it('在累计时间点取整到帧，拒绝没有画面的片段', () => {
  const timed = (first: number, second: number) => EditListSchema.safeParse({
    ...edl, tracks: [], captions: [], clips: [{ ...last, outMs: first }, { ...last, outMs: second }],
  })
  expect(timed(40, 11).success).toBe(true)
  expect(timed(20, 20).success).toBe(false)
})

it('按连续叠化放置片段并以累计帧边界计算时长', () => {
  const clips = [
    { ...clip, outMs: 5000, dissolveMs: 1000 },
    { ...clip, outMs: 4000, dissolveMs: 500 },
    { ...last, outMs: 2000 },
  ]
  expect(placeClips(clips)).toEqual([
    { startMs: 0, endMs: 5000, frameCount: 150 },
    { startMs: 4000, endMs: 8000, frameCount: 120 },
    { startMs: 7500, endMs: 9500, frameCount: 60 },
  ])
  expect(timelineDurationMs(clips)).toBe(9500)
  expect(timelineDurationMs([{ ...clip, outMs: 5000, dissolveMs: 1000 }, last])).toBe(8000)
  expect(placeClips([{ ...last, outMs: 40 }, { ...last, outMs: 11 }]).map(item => item.frameCount)).toEqual([1, 1])
})

it('相邻叠化不得占满中间片段，最后一个片段只能硬切', () => {
  const withMiddle = (outMs: number) => ({ ...edl, clips: [clip, { ...clip, dissolveMs: 3000, outMs }, last] })
  expect(EditListSchema.safeParse(withMiddle(4001)).success).toBe(true)
  expect(EditListSchema.safeParse(withMiddle(4000)).error?.issues[0]?.path).toEqual(['clips', 1, 'dissolveMs'])
  expect(EditListSchema.safeParse({ ...edl, clips: [clip] }).error?.issues[0]?.path).toEqual(['clips', 0, 'dissolveMs'])
})

it.each([
  { canvasId: 'other' }, { clips: [{ ...last, nodeId: null }] }, { clips: [{ ...last, nodeId: 'wrong' }] },
  { clips: [{ ...last, title: '  ' }] },
  { version: 2 }, { path: '/tmp/output' },
  { clips: [{ ...last, mediaId: 'https://example.com' }] },
  { clips: [{ ...last, filter: 'scale=2:2' }] },
  { clips: [{ ...last, inMs: -1 }] }, { clips: [{ ...last, inMs: 0.5 }] },
  { clips: [{ ...last, inMs: last.outMs }] }, { clips: [{ ...last, audio: 'copy' }] },
  { clips: [{ ...clip, dissolveMs: 3001 }, last] },
  { tracks: [{ ...track, gain: 2.1 }] }, { tracks: [{ ...track, gain: -0.1 }] },
  { tracks: [{ ...track, atMs: -1 }] }, { tracks: [{ ...track, inMs: track.outMs }] },
  { tracks: [{ ...track, url: 'https://example.com' }] },
  { captions: [{ ...caption, startMs: caption.endMs }] },
  { captions: [{ ...caption, endMs: 8001 }] }, { captions: [{ ...caption, text: ' \n' }] },
  { captions: [caption, caption] }, { captions: [caption, { ...caption, startMs: 0, endMs: 1 }] },
  { captions: [{ ...caption, style: 'bold' }] },
  ...[{ size: '4k' }, { fps: 24 }, { format: 'mov' }, { args: ['-i'] }].map(fields => ({ output: { ...edl.output, ...fields } })),
])('拒绝不符合 EDL v1 的字段或区间 %#', patch => {
  expect(EditListSchema.safeParse({ ...edl, captions: [], ...patch }).success).toBe(false)
})

it('仅接受小写 UUIDv7 任务 ID，服务错误保留机器码与诊断位置', () => {
  const id = uuidv7()
  expect(ComposeTaskIdSchema.parse(id)).toBe(id)
  expect(ComposeTaskIdSchema.safeParse('00000000-0000-4000-8000-000000000000').success).toBe(false)
  expect(ComposeTaskIdSchema.safeParse('AAAAAAAA-AAAA-7AAA-AAAA-AAAAAAAAAAAA').success).toBe(false)
  for (const code of HUA_COMPOSE_ERROR_CODES) {
    const error = new ComposeError(code, { stage: 'mix', itemIndex: 0, cause: new Error('local detail') })
    expect(error).toBeInstanceOf(HarnessError)
    expect(error).toMatchObject({ code, stage: 'mix', itemIndex: 0, message: code })
  }
})

it('按规范化片段、成片、导入副本和安全余量估算峰值空间', () => {
  const config = ComposeConfigSchema.parse({ videoBitrate: 8000, audioBitrate: 2000, safetyMarginBytes: 10 })
  expect(estimateComposeBytes({ ...edl, tracks: [], captions: [] }, 8000, config)).toEqual({
    normalizedBytes: 11250,
    outputBytes: 10000,
    importCopyBytes: 10000,
    safetyMarginBytes: 10,
    requiredBytes: 31260,
  })
})
