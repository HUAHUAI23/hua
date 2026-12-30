import { describe, expect, test } from 'bun:test'

import type { ShotFact } from '../ports'
import { junctionTrims } from './generation'

const shot = (id: string, extra: Partial<ShotFact> = {}): ShotFact => ({ id, index: Number(id.slice(1)), status: 'succeeded', videoMediaObjectId: `mo_${id}`, ...extra } as ShotFact)

describe('joining a continuation at its junction frame (design 37 §8)', () => {
  test('the earlier shot ends on the junction frame and the continuation starts one frame in', () => {
    const trims = junctionTrims([
      shot('s1', { tail: { offsetSeconds: 0.5, skipped: ['fade_dark'], durationSeconds: 5, frameRate: 24 } }),
      shot('s2', { continues: { shot: 's1' }, opensOnContinuedTail: true, tail: { offsetSeconds: 0, durationSeconds: 5, frameRate: 30 } }),
    ])
    expect(trims).toEqual([{ trimEndMs: 4500 }, { trimStartMs: 33 }])
  })

  test('an earlier shot ending on its literal last frame plays whole', () => {
    expect(junctionTrims([shot('s1', { tail: { offsetSeconds: 0, durationSeconds: 5, frameRate: 24 } }),
      shot('s2', { continues: { shot: 's1' }, opensOnContinuedTail: true })])).toEqual([{}, { trimStartMs: 41 }])
  })

  test('joins as they are: another version, another neighbour, or a video that never opened on the tail', () => {
    const first = shot('s1', { tail: { offsetSeconds: 0.5, durationSeconds: 5, frameRate: 24 } })
    expect(junctionTrims([first, shot('s2', { continues: { shot: 's1' }, continuedFromEarlierVersion: true })])).toEqual([{}, {}])
    expect(junctionTrims([first, shot('s3'), shot('s2', { continues: { shot: 's1' }, opensOnContinuedTail: true })])).toEqual([{}, {}, {}])
    expect(junctionTrims([first, shot('s2', { continues: { shot: 's1' } })])).toEqual([{}, {}])
  })
})
