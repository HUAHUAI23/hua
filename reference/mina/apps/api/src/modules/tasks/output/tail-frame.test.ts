import { describe, expect, test } from 'bun:test'

import { measureTailFrames, selectTailFrame, type TailFrameStats } from './tail-frame'

const picture = (overrides: Partial<TailFrameStats> = {}): TailFrameStats => ({ mean: 110, spread: 45, sharpness: 900, change: 3, ...overrides })

describe('choosing the junction frame (design 37)', () => {
  test('an ordinary ending is its own last frame', () => {
    expect(selectTailFrame(Array.from({ length: 24 }, () => picture()))).toEqual({ index: 23, framesFromEnd: 0, skipped: [] })
  })

  test('a fade to black is passed over back to where the fade began', () => {
    const frames = [...Array.from({ length: 16 }, () => picture()),
      picture({ mean: 90 }), picture({ mean: 70 }), picture({ mean: 50, spread: 20 }), picture({ mean: 30, spread: 9 }),
      picture({ mean: 8, spread: 2 }), picture({ mean: 2, spread: 1 }), picture({ mean: 1, spread: 0 }), picture({ mean: 0, spread: 0 })]
    expect(selectTailFrame(frames)).toEqual({ index: 15, framesFromEnd: 8, skipped: ['fade_dark'] })
  })

  test('a flash to white is passed over', () => {
    const frames = [...Array.from({ length: 20 }, () => picture()), picture({ mean: 160 }), picture({ mean: 230, spread: 3 }), picture({ mean: 250, spread: 1 })]
    expect(selectTailFrame(frames)).toMatchObject({ index: 19, skipped: ['flash_bright'] })
  })

  test('motion-blurred final frames are passed over for the latest sharp one', () => {
    const frames = [...Array.from({ length: 20 }, () => picture()), picture({ sharpness: 200 }), picture({ sharpness: 150 }), picture({ sharpness: 120 })]
    expect(selectTailFrame(frames)).toMatchObject({ index: 19, framesFromEnd: 3, skipped: ['blur'] })
  })

  test('the choice never crosses the last cut, even when the frames before it are sharper', () => {
    const frames = [...Array.from({ length: 12 }, () => picture({ sharpness: 3000 })), picture({ change: 70, sharpness: 500 }),
      ...Array.from({ length: 11 }, () => picture({ sharpness: 480 }))]
    expect(selectTailFrame(frames)).toEqual({ index: 23, framesFromEnd: 0, skipped: [] })
  })

  test('a shot that is black all through its final second ends flat, and keeps its last frame', () => {
    expect(selectTailFrame(Array.from({ length: 24 }, () => picture({ mean: 2, spread: 1 })))).toEqual({ index: 23, framesFromEnd: 0, skipped: [], endsFlat: 'fade_dark' })
  })

  test('measures brightness, spread, sharpness and change from grey bytes', () => {
    const size = 8
    const flat = new Uint8Array(size * size).fill(200)
    const checker = Uint8Array.from({ length: size * size }, (_, index) => ((index % size) + Math.floor(index / size)) % 2 ? 255 : 0)
    const [first, second] = measureTailFrames(Uint8Array.from([...flat, ...checker]), size, 2)
    expect(first).toMatchObject({ mean: 200, spread: 0, sharpness: 0, change: 0 })
    expect(second!.spread).toBeGreaterThan(100)
    expect(second!.sharpness).toBeGreaterThan(first!.sharpness)
    expect(second!.change).toBeGreaterThan(50)
  })
})
