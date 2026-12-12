import { describe, expect, test } from 'bun:test'
import { readResponseBytes, requestDeadline } from './abortable-response'

describe('bounded response bodies', () => {
  test('stops chunked bodies as soon as actual bytes exceed the limit', async () => {
    let pulled = 0, cancelled = false
    const response = new Response(new ReadableStream<Uint8Array>({
      pull(controller) { pulled++; controller.enqueue(new Uint8Array(8)) },
      cancel() { cancelled = true },
    }))
    await expect(readResponseBytes(response, 10)).rejects.toThrow('maximum allowed size')
    expect(cancelled).toBe(true)
    expect(pulled).toBeLessThanOrEqual(3)
  })

  test('aborting a silent body closes the reader and removes pending work', async () => {
    let cancelled = false
    const controller = new AbortController()
    const reading = readResponseBytes(new Response(new ReadableStream({ cancel() { cancelled = true } })), 100, controller.signal)
    controller.abort(new Error('synthetic cancellation'))
    await expect(reading).rejects.toThrow('synthetic cancellation')
    expect(cancelled).toBe(true)
  })

  test('accepts exactly the byte budget and rejects misleading length headers using real bytes', async () => {
    expect([...await readResponseBytes(new Response(new Uint8Array([1, 2, 3])), 3)]).toEqual([1, 2, 3])
    await expect(readResponseBytes(new Response('too large', { headers: { 'content-length': '1' } }), 3))
      .rejects.toThrow('maximum allowed size')
  })

  test('disposing a deadline disconnects the parent and clears its timeout', async () => {
    const parent = new AbortController()
    const deadline = requestDeadline(10, parent.signal)
    deadline.dispose()
    parent.abort()
    await Bun.sleep(20)
    expect(deadline.signal.aborted).toBe(false)
  })
})
