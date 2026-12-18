/** 只用显示时间验证取点，帧内容相同不代表同一显示帧。 */
import { expect, it } from 'vitest'
import { displayTimes, planSampling, SamplingConfig } from '../src/timeline.ts'

const defaults = SamplingConfig.parse({})
const range = { startMs: 100, endMs: 2100 }

function metadata(...timestamps: number[]) {
  return timestamps.map((pts, index) => `frame:${index}    pts:${pts}    pts_time:${pts / 1e6}\nref=1\n`).join('')
}

it('按选段长度等距取点，包含首尾并遵守帧数与时长预算', () => {
  expect(planSampling(range, 2100, defaults).targets).toEqual([100, 766, 1433, 2099])
  const full = { startMs: 0, endMs: 120_000 }
  const { targets } = planSampling(full, 120_000, defaults)
  expect(targets).toHaveLength(48)
  expect(targets.at(-1)).toBe(119_999)
  expect(planSampling(range, 2100, { ...defaults, maxFrames: 1 }).targets).toEqual([100])
  expect(planSampling({ startMs: 99, endMs: 100 }, 100, defaults).targets).toEqual([99])
  expect(() => planSampling(range, 2100, { ...defaults, maxDurationMs: 1999 }))
    .toThrow(expect.objectContaining({ code: 'HUA_REF_INPUT_LIMIT' }))
  for (const options of [{ maxFrames: 0 }, { maxFrames: 1.5 }, { maxDurationMs: -1 }]) {
    expect(SamplingConfig.safeParse(options).success).toBe(false)
  }
})

it('变帧率按实际显示帧排序去重，保留区间内首帧与末帧，排除越界帧', () => {
  const plan = planSampling(range, 2100, defaults)
  const output = metadata(2_100_000, 2_090_001, 99_999, 140_000, 180_001, 180_001, 1_900_000)
  expect(displayTimes(output, plan)).toEqual([140, 181, 2091])
  expect(displayTimes(metadata(100_000), plan)).toEqual([100])
  for (const bad of ['', 'frame:0 pts:NOPTS', metadata(-1000, 2_100_000)]) {
    expect(() => displayTimes(bad, plan)).toThrow(expect.objectContaining({ code: 'HUA_REF_SAMPLE_FAILED' }))
  }
})
