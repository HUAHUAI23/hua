import { expect, test } from 'bun:test'
import { laneIsOpen, parseTimelineViews } from './timeline-state'

test('manual choices override current-lane and filtered-view defaults after a refresh', () => {
  expect(laneIsOpen({}, 'current', 'current')).toBe(true)
  expect(laneIsOpen({}, 'other', 'current')).toBe(false)
  const restored = parseTimelineViews(JSON.stringify({ current: { open: false, seenAnswer: 'answer:1:streaming' }, other: { open: true } }))
  expect(laneIsOpen(restored, 'current', 'current', 'current')).toBe(false)
  expect(laneIsOpen(restored, 'other', 'current')).toBe(true)
  expect(restored.current?.seenAnswer).toBe('answer:1:streaming')
})

test('corrupt or unavailable browser state leaves folding usable', () => {
  for (const raw of [null, '', 'invalid', 'null', '[]', 'false']) expect(parseTimelineViews(raw)).toEqual({})
  expect(parseTimelineViews('{"lane":{"open":false},"bad":{"open":"false"},"other":null}')).toEqual({ lane: { open: false } })
})
