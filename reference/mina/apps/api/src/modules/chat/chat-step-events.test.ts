import { describe, expect, test } from 'bun:test'
import { ChatStepEventBuffer, type ChatRunStepEvent } from '@mina/contracts/modules/chat'

const event = (sequence: number, patch: Partial<ChatRunStepEvent> = {}): ChatRunStepEvent => ({
  id: `event-${sequence}`, createdAt: '2026-01-01T00:00:00.000Z', threadId: 'thread', messageId: 'message',
  runId: 'run', attempt: 1, type: 'chat.run.step', stepId: 'generate', kind: 'llm', status: 'delta',
  sequence, preview: `preview-${sequence}`, ...patch,
})
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

describe('bounded step event buffering', () => {
  test('ten thousand previews publish only their latest value between immediate lifecycle events', () => {
    const published: ChatRunStepEvent[] = []
    const buffer = new ChatStepEventBuffer(events => published.push(...events), { immediateLifecycle: true })
    try {
      buffer.push(event(1, { status: 'start' }))
      for (let sequence = 2; sequence <= 10001; sequence++) buffer.push(event(sequence))
      expect(published).toHaveLength(1)
      expect(buffer.pendingCount).toBe(1)
      buffer.push(event(10002, { status: 'complete' }))
      expect(published.map(event => event.sequence)).toEqual([1, 10001, 10002])
      expect(buffer.pendingCount).toBe(0)
    } finally { buffer.close() }
  })
  test('browser batching retains initial order and final data, once per step instead of once per token', () => {
    const batches: ChatRunStepEvent[][] = []
    const buffer = new ChatStepEventBuffer(events => batches.push(events))
    try {
      buffer.push(event(1, { status: 'start' }))
      buffer.push(event(2, { stepId: 'parallel', status: 'start' }))
      for (let sequence = 3; sequence <= 1000; sequence++) buffer.push(event(sequence))
      buffer.push(event(1001, { status: 'complete' }))
      buffer.push(event(1002, { stepId: 'parallel', status: 'failed' }))
      buffer.flush()
      expect(batches).toHaveLength(1)
      expect(batches[0]?.map(event => [event.stepId, event.sequence])).toEqual([
        ['generate', 1], ['parallel', 2], ['generate', 1001], ['parallel', 1002],
      ])
    } finally { buffer.close() }
  })
  test('pending keys stay bounded during a large parallel fan-out without dropping lifecycle events', () => {
    const published: ChatRunStepEvent[] = []
    const buffer = new ChatStepEventBuffer(events => published.push(...events), { maxKeys: 4 })
    try {
      for (let sequence = 1; sequence <= 100; sequence++) {
        buffer.push(event(sequence, { stepId: `parallel-${sequence}`, status: 'start' }))
        expect(buffer.pendingCount).toBeLessThanOrEqual(4)
      }
      buffer.flush()
      expect(published.map(event => event.sequence)).toEqual(Array.from({ length: 100 }, (_, i) => i + 1))
    } finally { buffer.close() }
  })
  test('timed previews flush without another token; close discards later writes', async () => {
    const published: ChatRunStepEvent[] = []
    const buffer = new ChatStepEventBuffer(events => published.push(...events), { intervalMs: 5 })
    buffer.push(event(1)); await pause(20)
    expect(published).toHaveLength(1)
    buffer.push(event(2)); buffer.close(); buffer.push(event(3)); await pause(20)
    expect(published).toHaveLength(1)
    expect(buffer.pendingCount).toBe(0)
  })
  test('duplicate/stale previews do not overwrite newer state; different attempts remain separate', () => {
    const published: ChatRunStepEvent[] = []
    const buffer = new ChatStepEventBuffer(events => published.push(...events))
    try {
      buffer.push(event(5)); buffer.push(event(3)); buffer.push(event(5))
      buffer.push(event(1_000_001, { attempt: 2, status: 'start' }))
      buffer.flush()
      expect(published.map(event => event.sequence)).toEqual([5, 1_000_001])
    } finally { buffer.close() }
  })
})
