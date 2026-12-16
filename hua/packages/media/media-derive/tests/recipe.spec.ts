import { expect, it } from 'vitest'
import { videoRecipe } from '../src/index.ts'
import { edge, selectTail, tailStartMs } from '../src/tail.ts'

const limits = { maxFrames: 3, maxFrameDurationMs: 1000, maxFrameBytes: 1024 }

it('normalizes equivalent intervals and preserves ordered times in the recipe', () => {
  const explicit = videoRecipe({ kind: 'frames', timesMs: [50, 350, 650] }, 1000, limits)
  expect(videoRecipe({ kind: 'frames', startMs: 50, endMs: 950, intervalMs: 300 }, 1000, limits)).toEqual(explicit)
  expect(videoRecipe({ kind: 'frames', timesMs: [350, 50, 650] }, 1000, limits).paramsHash).not.toBe(explicit.paramsHash)
})

it('rejects invalid or excessive sampling before allocating interval frames', () => {
  for (const params of [
    { timesMs: [] }, { timesMs: [-1] }, { timesMs: [0.5] }, { timesMs: [1000] }, { timesMs: [1, 2, 3, 4] },
    { intervalMs: 0 }, { intervalMs: 1 }, { intervalMs: 500, endMs: 1001 }, { intervalMs: 500, startMs: 1000 },
    { timesMs: [0], intervalMs: 500 },
  ]) {
    expect(() => videoRecipe({ kind: 'frames', ...params }, 1000, limits)).toThrow()
  }
  expect(() => videoRecipe({ kind: 'frames', timesMs: [0] }, 1001, limits)).toThrow()
})

it('seeks relative to the container start using the selected video end time', () => {
  const start = (video: object) => tailStartMs({ format: { start_time: '1.5' }, streams: [video] }, 4000)
  expect(start({ start_time: '2', duration: '2' })).toBe(1500)
  expect(start({ duration: '0.5' })).toBe(0)
  expect(start({ tags: { DURATION: '00:00:04.000000000' } })).toBe(1500)
  expect(start({})).toBe(3000)
  expect(() => start({ duration: 'invalid' })).toThrow()
})

it('skips trailing fades and flashes and marks an entirely blank final second', () => {
  const tail = (...values: number[]) => selectTail(Buffer.concat(values.map(value => Buffer.alloc(edge * edge, value))))
  expect(tail(80, 90, 90, 60, 30, 0, 0)).toEqual({ index: 2, tailEndsFlat: false })
  expect(tail(80, 100, 255)).toEqual({ index: 1, tailEndsFlat: false })
  expect(tail(0, 255)).toEqual({ index: 1, tailEndsFlat: true })
  expect(() => selectTail(Buffer.alloc(1))).toThrow()
})
