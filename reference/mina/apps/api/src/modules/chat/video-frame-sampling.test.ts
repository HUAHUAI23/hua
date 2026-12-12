/** 验证视频时间采样计划在短视频、长视频和未知时长下都遵守预算。 */
import { describe, expect, test } from 'bun:test'

import {
  planVideoFrameSampling,
  videoFrameSelectFilter,
} from './video-frame-sampling'

describe('node-form video frame sampling', () => {
  test('keeps the configured interval and reserves the short-video tail', () => {
    const plan = planVideoFrameSampling(5, { intervalSeconds: 2, maxFrames: 6 })

    expect(plan).toEqual({
      effectiveIntervalSeconds: 2,
      frameCount: 4,
      reserveTail: true,
      tailStartSeconds: 4.9,
    })
    expect(videoFrameSelectFilter(plan)).toContain('lt(selected_n\\,3)')
    expect(videoFrameSelectFilter(plan)).toContain('gte(t\\,4.9)')
  })

  test('widens the effective interval to cover a long video within budget', () => {
    const plan = planVideoFrameSampling(30, { intervalSeconds: 2, maxFrames: 6 })

    expect(plan.frameCount).toBe(6)
    expect(plan.effectiveIntervalSeconds).toBe(6)
    expect(plan.reserveTail).toBe(true)
    expect(plan.tailStartSeconds).toBe(29.9)
  })

  test('does not manufacture an extra tail when the interval lands on the end', () => {
    expect(planVideoFrameSampling(4, { intervalSeconds: 2, maxFrames: 6 })).toEqual({
      effectiveIntervalSeconds: 2,
      frameCount: 3,
      reserveTail: false,
    })
  })

  test('uses the hard frame cap when duration probing is unavailable', () => {
    expect(planVideoFrameSampling(undefined, { intervalSeconds: 3, maxFrames: 99 })).toEqual({
      effectiveIntervalSeconds: 3,
      frameCount: 6,
      reserveTail: false,
    })
  })
})
