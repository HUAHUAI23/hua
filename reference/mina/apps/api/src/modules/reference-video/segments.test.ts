import { describe, expect, test } from 'bun:test'

import { ANALYSIS_FRAME_PLAN, adaptiveCuts, evenlySpaced, frameBatches, framePlan, halves, MAX_FRAMES, pieceFrameTimes, planShots, refineCuts, shotRangeLabel, speechWindows, summarySections, timecode, videoSegments } from './segments'

describe('reference segments', () => {
  test('shots come from sorted, deduplicated changes; slivers merge into the shot before', () => {
    expect(planShots([5, 2, 2.1, 9.8], 10)).toEqual([
      { index: 1, start: 0, end: 2 }, { index: 2, start: 2, end: 5 }, { index: 3, start: 5, end: 10 },
    ])
    expect(planShots([], 4)).toEqual([{ index: 1, start: 0, end: 4 }])
  })

  test('video segments end on cuts and stay within the limit unless one shot is longer', () => {
    const cuts = planShots([50, 100, 130, 400], 420)
    const segments = videoSegments(cuts, 120)
    expect(segments.map(segment => segment.shots)).toEqual([[1, 2], [3], [4], [5]])
    expect(segments[2]).toMatchObject({ start: 130, end: 400 })
    for (const segment of segments) expect(segment.shots.length).toBeGreaterThan(0)
  })

  test('frame batches keep to a budget of about a minute or twelve sheets; sections take about a minute', () => {
    const cuts = planShots(Array.from({ length: 19 }, (_, index) => (index + 1) * 10), 200)
    expect(frameBatches(cuts).map(batch => batch.shots.length)).toEqual([6, 6, 6, 2])
    const quick = planShots(Array.from({ length: 29 }, (_, index) => (index + 1) * 2), 60)
    expect(frameBatches(quick).map(batch => batch.shots.length)).toEqual([12, 12, 6])
    // One piece longer than the time budget is a batch of its own.
    expect(frameBatches(planShots([5, 100], 110)).map(batch => batch.shots)).toEqual([[1], [2], [3]])
    expect(halves([1, 2, 3])).toEqual([[1, 2], [3]])
    expect(halves([4])).toBeUndefined()
    expect(summarySections(cuts, 60).map(section => section.length)).toEqual([6, 6, 6, 2])
    expect(summarySections(cuts.slice(0, 3), 60)).toHaveLength(1)
  })

  test('cuts come from one scored pass: the threshold drops while changes are implausibly sparse', () => {
    const changes = [{ time: 10, score: 0.5 }, { time: 20, score: 0.25 }, { time: 30, score: 0.15 }, { time: 40, score: 0.07 }]
    expect(adaptiveCuts(changes, 30)).toEqual([10])
    expect(adaptiveCuts(changes, 50)).toEqual([10, 20, 30])
  })

  test('a long shot is split at its freeze (a hold) and soft changes into continuous pieces; short shots stay whole', () => {
    // The canary case: a 57 s shot that is a crane move (soft changes) and then a 28 s frozen graphic.
    const cuts = planShots([5, 62.4], 120)
    const pieces = refineCuts(cuts, { freezes: [{ start: 92, end: 120 }], soft: [{ time: 70, score: 0.1 }, { time: 78, score: 0.09 }, { time: 86, score: 0.2 }, { time: 30, score: 0.05 }] })
    expect(pieces[0]).toMatchObject({ index: 1, start: 0, end: 5 })
    const third = pieces.filter(piece => piece.start >= 62.4)
    expect(third[0]).toMatchObject({ start: 62.4 })
    expect(third[0]!.continuous).toBeUndefined()
    expect(third.slice(1).every(piece => piece.continuous)).toBe(true)
    expect(third.at(-1)).toMatchObject({ start: 92, end: 120, hold: true })
    for (const piece of pieces.filter(piece => !piece.hold)) expect(piece.end - piece.start).toBeLessThanOrEqual(12)
    expect(pieces.map(piece => piece.index)).toEqual(pieces.map((_, index) => index + 1))
    // A continuous move with no change at all is cut evenly.
    const even = refineCuts(planShots([], 30))
    expect(even.map(piece => [piece.start, piece.end])).toEqual([[0, 7.5], [7.5, 15], [15, 22.5], [22.5, 30]])
    expect(even.slice(1).every(piece => piece.continuous)).toBe(true)
    // A sliver of motion before a hold goes with the hold.
    const held = refineCuts(planShots([], 20), { freezes: [{ start: 1, end: 20 }] })
    expect(held).toEqual([{ index: 1, start: 0, end: 20, hold: true }])
  })

  test('stills follow the length of a piece; a hold gets one; the film stays within the frame budget', () => {
    expect(pieceFrameTimes({ index: 1, start: 0, end: 3 })).toEqual([0.5, 1.5, 2.5])
    expect(pieceFrameTimes({ index: 1, start: 0, end: 8 })).toHaveLength(4)
    expect(pieceFrameTimes({ index: 1, start: 0, end: 30 })).toHaveLength(6)
    expect(pieceFrameTimes({ index: 1, start: 10, end: 40, hold: true })).toEqual([25])
    const film = refineCuts(planShots(Array.from({ length: 299 }, (_, index) => (index + 1) * 2), 600))
    const plan = framePlan(film)
    expect(plan.min).toBeLessThan(3)
    expect(film.reduce((sum, cut) => sum + pieceFrameTimes(cut, plan).length, 0)).toBeLessThanOrEqual(MAX_FRAMES)
    expect(framePlan(refineCuts(planShots([10, 20], 30)))).toEqual({ interval: 2, min: 3 })
  })

  test('an analysis reads two stills a second, at least four, at most a 4×4 sheet, within the film budget', () => {
    expect(pieceFrameTimes({ index: 1, start: 0, end: 2 }, ANALYSIS_FRAME_PLAN)).toEqual([0.25, 0.75, 1.25, 1.75])
    expect(pieceFrameTimes({ index: 1, start: 0, end: 1.6 }, ANALYSIS_FRAME_PLAN)).toHaveLength(4)
    expect(pieceFrameTimes({ index: 1, start: 0, end: 5 }, ANALYSIS_FRAME_PLAN)).toHaveLength(10)
    expect(pieceFrameTimes({ index: 1, start: 0, end: 12 }, ANALYSIS_FRAME_PLAN)).toHaveLength(16)
    expect(pieceFrameTimes({ index: 1, start: 4, end: 10, hold: true }, ANALYSIS_FRAME_PLAN)).toEqual([7])
    // The 26-second canary reference: nine shots of 1.6–5 s, 27 stored stills, 52 analysis stills.
    const reference = refineCuts(planShots([2, 6.967, 9.467, 13.067, 16.167, 19.867, 22.067, 24.533], 26.167))
    expect(framePlan(reference, ANALYSIS_FRAME_PLAN)).toEqual(ANALYSIS_FRAME_PLAN)
    expect(reference.reduce((sum, cut) => sum + pieceFrameTimes(cut, ANALYSIS_FRAME_PLAN).length, 0)).toBe(52)
    const film = refineCuts(planShots(Array.from({ length: 299 }, (_, index) => (index + 1) * 2), 600))
    const thinned = framePlan(film, ANALYSIS_FRAME_PLAN)
    expect(film.reduce((sum, cut) => sum + pieceFrameTimes(cut, thinned).length, 0)).toBeLessThanOrEqual(MAX_FRAMES)
  })

  test('a stills request also stops at its frame budget', () => {
    const pieces = Array.from({ length: 6 }, (_, index) => ({ index: index + 1, start: index * 5, end: index * 5 + 5 }))
    expect(frameBatches(pieces, { framesOf: () => 30 }).map(batch => batch.shots)).toEqual([[1, 2], [3, 4], [5, 6]])
    // A piece above the budget on its own is still read, alone.
    expect(frameBatches(pieces.slice(0, 2), { framesOf: () => 100 }).map(batch => batch.shots)).toEqual([[1], [2]])
  })

  test('speech windows end in silences, stay within thirty seconds and skip what is silent', () => {
    const windows = speechWindows(100, [{ start: 24, end: 26 }, { start: 40, end: 75 }])
    expect(windows[0]).toEqual({ start: 0, end: 25 })
    expect(windows.every(window => window.end - window.start <= 30)).toBe(true)
    // 57.5–87.5 is mostly silent, so only the windows with sound are kept.
    expect(windows.some(window => window.start >= 45 && window.end <= 75)).toBe(false)
    expect(windows.at(-1)!.end).toBe(100)
    expect(speechWindows(10, [])).toEqual([{ start: 0, end: 10 }])
  })

  test('labels and picks', () => {
    expect(shotRangeLabel([3])).toBe('R3')
    expect(shotRangeLabel([3, 4, 5])).toBe('R3–R5')
    expect(timecode(65.25)).toBe('1:05.3')
    expect(evenlySpaced([1, 2, 3, 4, 5, 6, 7, 8, 9], 4)).toEqual([1, 4, 6, 9])
    expect(evenlySpaced([1, 2], 4)).toEqual([1, 2])
  })
})
