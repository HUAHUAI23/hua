/** EDL v1 时间线纯计算测试，对照 mina editing/timeline.test.ts 并适配 hua 向后叠化语义。 */
import { timelineDurationMs, type Cut } from '@hua/compose'
import { newMediaObjectId } from '@hua/ids'
import { describe, expect, test } from 'vitest'
import { atTimeline, snapToFrame, splitCut, splitPoint, timecode, timelineAt, trimCut, trimCutAtPlayhead } from '../src/timeline.ts'

const mediaA = newMediaObjectId()
const mediaB = newMediaObjectId()

const cut = (overrides: Partial<Cut> = {}): Cut => ({
  mediaId: mediaA,
  inMs: 0,
  outMs: 8064,
  audio: 'mute',
  dissolveMs: 0,
  ...overrides,
})

const twoCuts = (): Cut[] => [
  cut(),
  cut({ mediaId: mediaB, inMs: 1000, outMs: 7072 }),
]

describe('EDL v1 timeline operations', () => {
  test('formats timecodes and snaps milliseconds to frame boundaries', () => {
    expect(timecode(-500)).toBe('0:00.00')
    expect(timecode(8500)).toBe('0:08.50')
    expect(timecode(65_120)).toBe('1:05.12')
    expect(snapToFrame(3010, 30)).toBe(3000)
    expect(snapToFrame(1000 / 24, 24)).toBe(42)
  })

  test('dissolve shifts the next cut earlier and splits preserve outgoing dissolve on the right half', () => {
    const clips: Cut[] = [
      cut({ outMs: 8064, dissolveMs: 1000 }),
      cut({ mediaId: mediaB, inMs: 1000, outMs: 7000, dissolveMs: 500 }),
      cut({ inMs: 0, outMs: 4000, dissolveMs: 0 }),
    ]
    const at = (ms: number) => {
      const found = atTimeline(clips, ms)
      return found ? [found.index, found.sourceMs] : null
    }
    // 第二段从 8064 - 1000 = 7064ms 起进入画面。
    expect(at(7063)).toEqual([0, 7063])
    expect(at(7064)).toEqual([1, 1000])
    expect(at(9064)).toEqual([1, 3000])
    expect(timelineAt(clips, 1, 3000)).toBe(9064)
    expect(timelineAt(clips, 9, 1000)).toBe(0)

    const split = splitCut(clips, 9064)
    expect(split).not.toBeNull()
    expect(split!.map(({ inMs, outMs, dissolveMs }) => ({ inMs, outMs, dissolveMs }))).toEqual([
      { inMs: 0, outMs: 8064, dissolveMs: 1000 },
      { inMs: 1000, outMs: 3000, dissolveMs: 0 },
      { inMs: 3000, outMs: 7000, dissolveMs: 500 },
      { inMs: 0, outMs: 4000, dissolveMs: 0 },
    ])
    expect(timelineDurationMs(split!)).toBe(timelineDurationMs(clips))
    // 落在叠化重叠区内导致半段小于叠化时长的切分点被拒绝。
    expect(splitPoint(clips, 7500)).toBeNull()
    expect(splitPoint(clips, 12_800)).toBeNull()
  })

  test('a frame-snapped split preserves duration, source identity and audio', () => {
    const before = twoCuts()
    const next = splitCut(before, 3010)
    expect(next).not.toBeNull()
    expect(next!.map(({ mediaId, inMs, outMs, audio, dissolveMs }) => ({ mediaId, inMs, outMs, audio, dissolveMs }))).toEqual([
      { mediaId: mediaA, inMs: 0, outMs: 3000, audio: 'mute', dissolveMs: 0 },
      { mediaId: mediaA, inMs: 3000, outMs: 8064, audio: 'mute', dissolveMs: 0 },
      { mediaId: mediaB, inMs: 1000, outMs: 7072, audio: 'mute', dissolveMs: 0 },
    ])
    expect(timelineDurationMs(next!)).toBe(timelineDurationMs(before))
    expect(atTimeline(next!, 3000)?.index).toBe(1)
    expect(before).toHaveLength(2)
  })

  test('a split at a boundary or within a frame of it makes no unusable fragment', () => {
    const clips = twoCuts()
    expect(atTimeline([], 0)).toBeNull()
    expect(splitCut([], 0)).toBeNull()
    for (const ms of [0, 1, 10, 8064, timelineDurationMs(clips)]) {
      expect(splitCut(clips, ms)).toBeNull()
    }
  })

  test('playhead trimming uses the selected cut and its source offset without crossing boundaries', () => {
    const clips = twoCuts()
    expect(trimCutAtPlayhead(clips, 1, 'inMs', 10_064, 8064)?.inMs).toBe(3000)
    expect(trimCutAtPlayhead(clips, 1, 'outMs', 10_064, 8064)?.outMs).toBe(3000)
    expect(trimCutAtPlayhead(clips, 0, 'inMs', 10_064, 8064)).toBeNull()
    expect(trimCutAtPlayhead(clips, 1, 'outMs', 8064, 8064)).toBeNull()
    expect(trimCutAtPlayhead(clips, 9, 'inMs', 4000, 8064)).toBeNull()
    expect(clips[1]?.inMs).toBe(1000)

    const withDissolve: Cut[] = [
      cut({ outMs: 5000, dissolveMs: 1500 }),
      cut({ mediaId: mediaB, inMs: 0, outMs: 4000, dissolveMs: 0 }),
    ]
    // 第二段若把出点裁到 1000ms，总长小于前驱 1500ms 叠化，必须拒绝。
    expect(trimCutAtPlayhead(withDissolve, 1, 'outMs', 4500, 4000)).toBeNull()
    expect(trimCutAtPlayhead(withDissolve, 1, 'outMs', 5500, 4000)?.outMs).toBe(2000)
  })

  test('trimming clamps within media and always keeps a nonempty cut, even for short residual frames', () => {
    for (const fps of [24, 29.97, 30, 60]) {
      for (const durationMs of [10, 33, 8064]) {
        const original = cut({ inMs: 0, outMs: durationMs })
        for (const edge of ['inMs', 'outMs'] as const) {
          for (const ms of [-1000, 0, 2, durationMs, durationMs + 1000]) {
            const next = trimCut(original, edge, ms, durationMs, fps)
            expect(next.inMs).toBeGreaterThanOrEqual(0)
            expect(next.outMs).toBeLessThanOrEqual(durationMs)
            expect(next.outMs).toBeGreaterThan(next.inMs)
          }
        }
      }
    }
  })
})
