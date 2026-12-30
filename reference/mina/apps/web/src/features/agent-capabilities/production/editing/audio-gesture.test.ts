import { expect, test } from 'bun:test'
import { dragRegion } from './audio-gesture'
const clip = {
  id: 'a',
  mediaObjectId: 'm',
  trackId: '1',
  startMs: 500,
  sourceInMs: 800,
  sourceOutMs: 2300,
  fadeInMs: 300,
  fadeOutMs: 100,
  gainDb: 0,
  mute: false,
}
test('audio gestures keep timeline and source boundaries, trim fades and preserve source on move', () => {
  expect(dragRegion(clip, 'move', -900, 2500)).toEqual({ ...clip, startMs: 0 })
  expect(dragRegion(clip, 'in', -900, 2500)).toEqual({ ...clip, startMs: 0, sourceInMs: 300 })
  expect(dragRegion(clip, 'out', 900, 2500).sourceOutMs).toBe(2500)
  expect(dragRegion(clip, 'in', 1400, 2500)).toEqual({ ...clip, startMs: 1900, sourceInMs: 2200, fadeInMs: 100, fadeOutMs: 0 })
  expect(dragRegion(clip, 'out', -2000, 2500)).toEqual({ ...clip, sourceOutMs: 801, fadeInMs: 1, fadeOutMs: 0 })
})
