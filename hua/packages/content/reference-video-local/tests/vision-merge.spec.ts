import { ShotIdSchema } from '@hua/contracts'
import { expect, it } from 'vitest'
import { mergeVisionBatches, type VisionBatchReply } from '../src/vision-merge.ts'
import { sample } from './vision-fixture.ts'

const cut = (timeMs: number) => ({
  timeMs, framing: '中景', camera: '固定', action: `动作 ${timeMs}`, transition: '', refs: [],
  videoPrompt: `提示词 ${timeMs}`, limitations: [],
})
const batches = [sample.frames.slice(0, 3), sample.frames.slice(2)]
const newShotId = (() => { let next = 0; return () => ShotIdSchema.parse(`shot-${next++}`) })()

it('仅接纳本批采样切点，跨批共享切点按时间去重并生成半开镜头', () => {
  const replies: VisionBatchReply[] = [
    { state: 'succeeded', cuts: [cut(0), cut(1000), cut(2000)] },
    { state: 'succeeded', cuts: [cut(2000), cut(3000)] },
  ]
  const merged = mergeVisionBatches(sample.range, sample, batches, replies, newShotId)
  expect(merged.shots.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([[0, 1000], [1000, 2000], [2000, 3000], [3000, 5000]])
  expect(merged.shots.map(shot => shot.frameMs)).toEqual([[0], [1000], [2000], [3000]])
  expect(merged.adoptable).toBe(true)
})

it('虚构切点拒绝该批结果', () => {
  expect(() => mergeVisionBatches(sample.range, sample, batches, [
    { state: 'succeeded', cuts: [cut(0), cut(700)] },
    { state: 'succeeded', cuts: [cut(2000), cut(3000)] },
  ], newShotId)).toThrow(expect.objectContaining({ code: 'HUA_REF_INVALID_OUTPUT', batch: 0 }))
})

it('提示快切并保留坏批次的可见缺口，缺口存在时禁止整批采纳', () => {
  const closeSample = { ...sample, frames: [0, 300, 1000, 2000].map(timeMs => ({
    ...sample.frames[0]!, timeMs,
  })) }
  const closeBatches = [closeSample.frames.slice(0, 3), closeSample.frames.slice(2)]
  const merged = mergeVisionBatches(closeSample.range, closeSample, closeBatches, [
    { state: 'succeeded', cuts: [cut(0), cut(300), cut(1000)] },
    { state: 'failed' },
  ], newShotId)
  expect(merged.shots[0]?.limitations).toContain('镜头短于 400 毫秒，可能是快切或采样误差')
  expect(merged.shots.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([[0, 300], [300, 1000]])
  expect(merged.gaps).toEqual([{ startMs: 1000, endMs: 5000, batch: 1 }])
  expect(merged.adoptable).toBe(false)
  expect(merged.limitations.join(' ')).toContain('第 2 批分析失败')
})

it('首批单镜头在后批失败时保留成功区间并截断到缺口', () => {
  const batches = [sample.frames.slice(0, 3), sample.frames.slice(2)]
  const merged = mergeVisionBatches(sample.range, sample, batches, [
    { state: 'succeeded', cuts: [cut(0)] },
    { state: 'failed' },
  ], newShotId)
  expect(merged.shots.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([[0, 2000]])
  expect(merged.gaps).toEqual([{ startMs: 2000, endMs: 5000, batch: 1 }])
})

it('中间批失败时按共享帧边界保留前后区间', () => {
  const middleSample = {
    ...sample,
    range: { startMs: 0, endMs: 6000 },
    frames: [0, 1000, 2000, 3000, 4000, 5000].map(timeMs => ({ ...sample.frames[0]!, timeMs })),
  }
  const batches = [middleSample.frames.slice(0, 3), middleSample.frames.slice(2, 5), middleSample.frames.slice(4)]
  const merged = mergeVisionBatches(middleSample.range, middleSample, batches, [
    { state: 'succeeded', cuts: [cut(0), cut(1000), cut(2000)] },
    { state: 'failed' },
    { state: 'succeeded', cuts: [cut(4000), cut(5000)] },
  ], newShotId)
  expect(merged.shots.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
    [0, 1000], [1000, 2000], [4000, 5000], [5000, 6000],
  ])
  expect(merged.gaps).toEqual([{ startMs: 2000, endMs: 4000, batch: 1 }])
})

it('首帧晚于区间起点时用区间起点封闭首个镜头', () => {
  const delayedSample = {
    ...sample,
    range: { startMs: 1000, endMs: 5000 },
    frames: [1040, 2000, 3000].map(timeMs => ({ ...sample.frames[0]!, timeMs })),
  }
  const merged = mergeVisionBatches(delayedSample.range, delayedSample, [delayedSample.frames], [
    { state: 'succeeded', cuts: [cut(1040), cut(2000), cut(3000)] },
  ], newShotId)
  expect(merged.shots.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
    [1000, 2000], [2000, 3000], [3000, 5000],
  ])
})

it('单帧样本也能封闭为完整分析区间', () => {
  const singleSample = {
    ...sample,
    range: { startMs: 1000, endMs: 2000 },
    frames: [{ ...sample.frames[0]!, timeMs: 1040 }],
  }
  const merged = mergeVisionBatches(singleSample.range, singleSample, [singleSample.frames], [
    { state: 'succeeded', cuts: [cut(1040)] },
  ], newShotId)
  expect(merged.shots.map(({ startMs, endMs, frameMs }) => [startMs, endMs, frameMs])).toEqual([
    [1000, 2000, [1040]],
  ])
})

it('共享切点由后批描述覆盖，跨批引用其他采样点会拒绝', () => {
  const merged = mergeVisionBatches(sample.range, sample, batches, [
    { state: 'succeeded', cuts: [cut(0), cut(1000), cut(2000)] },
    { state: 'succeeded', cuts: [{ ...cut(2000), action: '后批描述' }, cut(3000)] },
  ], newShotId)
  expect(merged.shots.find(shot => shot.startMs === 2000)?.action).toBe('后批描述')
  expect(() => mergeVisionBatches(sample.range, sample, batches, [
    { state: 'succeeded', cuts: [cut(0), cut(1000), cut(2000)] },
    { state: 'succeeded', cuts: [cut(1000), cut(3000)] },
  ], newShotId)).toThrow(expect.objectContaining({ code: 'HUA_REF_INVALID_OUTPUT', batch: 1 }))
})
