import { afterEach, expect, test } from 'bun:test'
import { HIDDEN_POLL_MS, isRealtimeConnected, realtimePresence, relaxWhileRealtime, slowWhileHidden } from './realtime-connectivity'

const visibility = (state: DocumentVisibilityState) => { (globalThis as { document?: unknown }).document = { visibilityState: state } }
afterEach(() => { delete (globalThis as { document?: unknown }).document })

test('a socket reports its presence once per change, and a channel stays live while any of its sockets is', () => {
  const first = realtimePresence('chat:thread-a'), second = realtimePresence('chat:thread-a')
  first(true); first(true)
  expect(isRealtimeConnected('chat:thread-a')).toBe(true)
  second(true)
  first(false); first(false)
  // Repeated closes of one socket never take away the other socket's share.
  expect(isRealtimeConnected('chat:thread-a')).toBe(true)
  second(false)
  expect(isRealtimeConnected('chat:thread-a')).toBe(false)
  // Teardown after a close is harmless.
  second(false)
  expect(isRealtimeConnected('chat:thread-a')).toBe(false)
  expect(isRealtimeConnected('chat:thread-b')).toBe(false)
})

test('a live socket stretches a healthy poll to its safety net; failures, stops and disconnects keep their cadence', () => {
  expect(relaxWhileRealtime(5_000, true, false, 15_000)).toBe(15_000)
  expect(relaxWhileRealtime(20_000, true, false, 15_000)).toBe(20_000)
  expect(relaxWhileRealtime(5_000, false, false, 15_000)).toBe(5_000)
  expect(relaxWhileRealtime(3_000, true, true, 15_000)).toBe(3_000)
  expect(relaxWhileRealtime(false, true, false, 15_000)).toBe(false)
})

test('a hidden tab keeps its safety-net poll at the slower cadence', () => {
  visibility('hidden')
  expect(slowWhileHidden(relaxWhileRealtime(5_000, true, false, 15_000))).toBe(HIDDEN_POLL_MS)
  expect(slowWhileHidden(false)).toBe(false)
  visibility('visible')
  expect(slowWhileHidden(relaxWhileRealtime(5_000, true, false, 15_000))).toBe(15_000)
})
