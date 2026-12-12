import { describe, expect, test } from 'bun:test'
import { CoalescingStepWriter } from './coalescing-step-writer'

describe('CoalescingStepWriter', () => {
  test('ten thousand previews under a blocked write retain only the latest and final state', async () => {
    const blocked = Promise.withResolvers<void>()
    const controller = new AbortController()
    const writes: string[] = []
    const writer = new CoalescingStepWriter<string>(async value => {
      writes.push(value)
      if (value === 'start') await blocked.promise
    }, { intervalMs: 500, maxKeys: 2, signal: controller.signal })
    writer.enqueue('one', 'start', true)
    await Bun.sleep(1)
    for (let i = 0; i < 10_000; i++) writer.enqueue('one', String(i), false)
    expect(writer.pendingCount).toBe(1)
    writer.enqueue('one', 'complete:9999', true)
    writer.enqueue('two', 'complete:second', true)
    blocked.resolve()
    await writer.flush()
    expect(writes).toEqual(['start', 'complete:9999', 'complete:second'])
    expect(writer.pendingCount).toBe(0)
    writer.close()
  })

  test('periodic progress flushes without waiting for model completion', async () => {
    const writes: number[] = []
    const writer = new CoalescingStepWriter<number>(async value => { writes.push(value) },
      { intervalMs: 10, maxKeys: 1, signal: new AbortController().signal })
    writer.enqueue('one', 1, false)
    writer.enqueue('one', 2, false)
    expect(writes).toEqual([])
    for (let i = 0; i < 100 && !writes.length; i++) await Bun.sleep(1)
    expect(writes).toEqual([2])
    writer.close()
  })

  test('aborting drops queued previews and releases the timer', async () => {
    const controller = new AbortController()
    let writes = 0
    const writer = new CoalescingStepWriter<number>(async () => { writes++ }, { intervalMs: 10, maxKeys: 2, signal: controller.signal })
    writer.enqueue('one', 1, false)
    controller.abort()
    await writer.flush()
    writer.enqueue('two', 2, true)
    await Bun.sleep(15)
    expect(writes).toBe(0)
    expect(writer.pendingCount).toBe(0)
  })

  test('write failure is reported by flush without unhandled rejections or continued writes', async () => {
    let writes = 0
    const writer = new CoalescingStepWriter<number>(async () => { writes++; throw new Error('synthetic database failure') },
      { intervalMs: 500, maxKeys: 2, signal: new AbortController().signal })
    writer.enqueue('one', 1, true)
    writer.enqueue('two', 2, true)
    await expect(writer.flush()).rejects.toThrow('synthetic database failure')
    expect(writes).toBe(1)
    expect(writer.pendingCount).toBe(0)
    writer.close()
  })
})
