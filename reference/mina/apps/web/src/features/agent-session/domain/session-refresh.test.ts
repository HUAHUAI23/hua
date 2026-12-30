import { test, expect } from 'bun:test'
import { createRefreshCoalescer, roomKey, sessionRefreshKeys } from './session-refresh'
test('room signals refresh only the subscribed room and relevant workspace', () => {
  expect(sessionRefreshKeys('a', 'session').at(-1)).toEqual(roomKey('a'))
  expect(sessionRefreshKeys('a', 'room.confirm')).toEqual([roomKey('a')])
  for (const event of ['handoff', 'footage', 'export', 'add', 'job'])
    expect(sessionRefreshKeys('e', 'room.' + event)).toEqual([roomKey('e'), ['agents', 'workspace', 'e']])
})
test('burst invalidation reads the leading and trailing changes and cleans up on unmount', () => {
  const queue = new Set<() => void>()
  let count = 0
  const reads = createRefreshCoalescer(() => count++, 180, {
    set: (fn) => {
      queue.add(fn)
      return fn
    },
    clear: (fn) => queue.delete(fn as () => void),
  })
  for (let i = 0; i < 30; i++) reads.request(roomKey('a'))
  expect(count).toBe(1)
  for (const fn of [...queue]) {
    queue.delete(fn)
    fn()
  }
  expect(count).toBe(2)
  reads.dispose()
  expect(queue.size).toBe(0)
})
