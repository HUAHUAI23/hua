import { describe, expect, test } from 'bun:test'
import { RealtimeSocketBudget } from './realtime-socket-budget'

const peer = () => ({
  readyState: 1, buffered: 0, sent: [] as string[], closed: [] as number[], terminated: false,
  send(data: string | ArrayBuffer | Uint8Array) { this.sent.push(String(data)); this.buffered += typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength; return -1 },
  close(code?: number) { this.closed.push(code!); this.readyState = 2 },
  terminate() { this.terminated = true; this.readyState = 3; this.buffered = 0 },
  getBufferedAmount() { return this.buffered },
})

describe('process realtime budgets', () => {
  test('native -1 is already queued, global congestion cannot affect healthy peers or duplicate frames', () => {
    const budget = new RealtimeSocketBudget({ frameBytes: 80, socketBytes: 80, totalBytes: 100 })
    const a = peer(), b = peer(), c = peer()
    for (const socket of [a, b, c]) budget.open(socket)
    budget.send(a, 'a'.repeat(60)); budget.send(b, 'b'.repeat(60))
    expect(a.sent).toHaveLength(1)
    expect(b.sent).toHaveLength(0)
    expect(b.closed).toEqual([1013])
    a.buffered = 0 // A drain callback can be delayed; refresh before rejecting globally.
    budget.send(c, 'c'.repeat(60))
    expect(c.sent).toHaveLength(1)
    expect(budget.snapshot().peakBufferedBytes).toBeLessThanOrEqual(100)
    for (const socket of [a, b, c]) budget.close(socket)
  })

  test('counts UTF-8 bytes, closes oversized frames before send, and releases an unread peer', async () => {
    const budget = new RealtimeSocketBudget({ frameBytes: 100, socketBytes: 100, closeTimeoutMs: 5 })
    const socket = peer(); budget.open(socket)
    budget.send(socket, '中'.repeat(30))
    expect(socket.closed).toEqual([1009])
    expect(socket.sent).toHaveLength(0)
    await new Promise(resolve => setTimeout(resolve, 15))
    expect(socket.terminated).toBe(true)
    expect(budget.snapshot().connections).toBe(0)
  })

  test('one drain waiter is shared and times out without retaining an application send queue', async () => {
    const budget = new RealtimeSocketBudget({ drainBytes: 1, drainTimeoutMs: 5 })
    const socket = peer(); budget.open(socket); budget.send(socket, 'waiting')
    const waiting = budget.waitForDrain(socket)
    expect(budget.waitForDrain(socket)).toBe(waiting)
    expect(await waiting).toBe(false)
    expect(socket.closed).toEqual([1013])
    expect(socket.sent).toHaveLength(1)
    budget.close(socket)
  })

  test('incoming callback budgets remain reserved after disconnect until the write actually settles', () => {
    const budget = new RealtimeSocketBudget({ incomingMessages: 2, incomingTotalMessages: 2, incomingTotalBytes: 10 })
    const a = peer(), b = peer(); budget.open(a); budget.open(b)
    const release = budget.admitIncoming(a, 8)!
    budget.close(a)
    expect(budget.admitIncoming(b, 3)).toBeUndefined()
    expect(b.closed).toEqual([1013])
    expect(budget.snapshot()).toMatchObject({ incomingMessages: 1, incomingBytes: 8 })
    release(); release()
    expect(budget.snapshot()).toMatchObject({ incomingMessages: 0, incomingBytes: 0 })
    budget.close(b)
  })

  test('drain resumes once and connection capacity refuses excess peers without allocating state', async () => {
    const budget = new RealtimeSocketBudget({ connections: 1, drainBytes: 0 })
    const a = peer(), b = peer(); expect(budget.open(a)).toBe(true); expect(budget.open(b)).toBe(false)
    expect(b.terminated).toBe(true)
    budget.send(a, 'data')
    const waiting = budget.waitForDrain(a)
    a.buffered = 0; budget.drain(a)
    expect(await waiting).toBe(true)
    budget.close(a)
    expect(budget.snapshot()).toMatchObject({ connections: 0, bufferedBytes: 0 })
  })
})
