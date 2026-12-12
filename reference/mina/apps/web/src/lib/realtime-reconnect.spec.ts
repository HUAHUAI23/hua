import { expect, test } from 'bun:test'
import { RealtimeReconnectDelay } from './realtime-reconnect'

test('short successful opens preserve exponential backoff, stable connections reset it, and jitter is bounded', () => {
  let now = 0
  const delays = new RealtimeReconnectDelay(() => 0, () => now)
  expect(delays.next()).toBe(500)
  delays.opened(); now += 100; expect(delays.next()).toBe(1000)
  for (let i = 0; i < 20; i++) delays.next()
  expect(delays.next()).toBe(15_000)
  delays.opened(); now += 10_000; expect(delays.next()).toBe(500)
  expect(new RealtimeReconnectDelay(() => 0.999).next()).toBe(999)
})
