/** 接续镜头接缝对齐测试，对照 mina junction-trims.test.ts（设计稿 37 §8）。 */
import { ShotIdSchema } from '@hua/contracts'
import { describe, expect, test } from 'vitest'
import { computeJunctionTrims, type JunctionShot } from '../src/seams.ts'

const shotId = (value: string) => ShotIdSchema.parse(value)

const shot = (id: string, extra: Partial<JunctionShot> = {}): JunctionShot => ({
  shotId: shotId(id),
  durationMs: 5000,
  ...extra,
})

describe('computeJunctionTrims (design 37 §8)', () => {
  test('the earlier shot ends on the junction frame and the continuation starts one frame in', () => {
    const trims = computeJunctionTrims([
      shot('sh_0001', { durationMs: 5000, fps: 24, tailOffsetMs: 500 }),
      shot('sh_0002', {
        durationMs: 5000,
        fps: 30,
        continuesShotId: shotId('sh_0001'),
        opensOnContinuedTail: true,
      }),
    ])
    expect(trims).toEqual([{ outMs: 4500 }, { inMs: 33 }])
  })

  test('an earlier shot ending on its literal last frame plays whole', () => {
    const trims = computeJunctionTrims([
      shot('sh_0001', { durationMs: 5000, fps: 24, tailOffsetMs: 0 }),
      shot('sh_0002', {
        durationMs: 5000,
        continuesShotId: shotId('sh_0001'),
        opensOnContinuedTail: true,
      }),
    ])
    expect(trims).toEqual([{}, { inMs: 41 }])
  })

  test('joins as-is when rendered from another version, placed after another neighbour, or never opened on the tail', () => {
    const first = shot('sh_0001', { durationMs: 5000, fps: 24, tailOffsetMs: 500 })
    expect(computeJunctionTrims([
      first,
      shot('sh_0002', { continuesShotId: shotId('sh_0001'), opensOnContinuedTail: false }),
    ])).toEqual([{}, {}])

    expect(computeJunctionTrims([
      first,
      shot('sh_0003'),
      shot('sh_0002', { continuesShotId: shotId('sh_0001'), opensOnContinuedTail: true }),
    ])).toEqual([{}, {}, {}])

    expect(computeJunctionTrims([
      first,
      shot('sh_0002', { continuesShotId: shotId('sh_0001') }),
    ])).toEqual([{}, {}])
  })

  test('chains consecutive aligned continuations without producing invalid empty ranges', () => {
    const trims = computeJunctionTrims([
      shot('sh_0001', { durationMs: 5000, fps: 30, tailOffsetMs: 400 }),
      shot('sh_0002', {
        durationMs: 4000,
        fps: 30,
        tailOffsetMs: 300,
        continuesShotId: shotId('sh_0001'),
        opensOnContinuedTail: true,
      }),
      shot('sh_0003', {
        durationMs: 3000,
        fps: 25,
        continuesShotId: shotId('sh_0002'),
        opensOnContinuedTail: true,
      }),
    ])
    expect(trims).toEqual([
      { outMs: 4600 },
      { inMs: 33, outMs: 3700 },
      { inMs: 40 },
    ])
  })
})
