import { expect, test } from 'bun:test'
import { mapWithConcurrency, mapWithConcurrencySettled } from './concurrency'

test('keeps order under a concurrency limit, and starts nothing new once an item has failed', async () => {
  let running = 0, peak = 0
  const ordered = await mapWithConcurrency([30, 10, 20, 5], 2, async (ms, index) => {
    running += 1; peak = Math.max(peak, running)
    await new Promise(resolve => setTimeout(resolve, ms))
    running -= 1
    return index
  })
  expect(ordered).toEqual([0, 1, 2, 3])
  expect(peak).toBe(2)

  const started: number[] = []
  const failing = mapWithConcurrency([0, 1, 2, 3, 4, 5], 2, async (item) => {
    started.push(item)
    await new Promise(resolve => setTimeout(resolve, item === 0 ? 5 : 20))
    if (item === 0) throw new Error('out of balance')
    return item
  })
  await expect(failing).rejects.toThrow('out of balance')
  // Give the worker still in flight time to finish: it must not pick up the next item.
  await new Promise(resolve => setTimeout(resolve, 60))
  expect(started).toEqual([0, 1])
})

test('settled fan-out retains order and attempts later items after an isolated failure', async () => {
  const attempted: number[] = []
  let running = 0, peak = 0
  const results = await mapWithConcurrencySettled([0, 1, 2, 3, 4, 5, 6], 2, async value => {
    attempted.push(value); running++; peak = Math.max(peak, running)
    await new Promise(resolve => setTimeout(resolve, value % 2 ? 1 : 3))
    running--
    if (value === 1) throw new Error('invalid prompt')
    return value
  })
  expect(attempted).toHaveLength(7)
  expect(peak).toBe(2)
  expect(results.map(result => result.ok ? result.value : 'failed')).toEqual([0, 'failed', 2, 3, 4, 5, 6])
})

test('cancelling settled fan-out starts no further paid work', async () => {
  const controller = new AbortController(), attempted: number[] = []
  const task = mapWithConcurrencySettled([0, 1, 2, 3], 1, async value => {
    attempted.push(value); controller.abort(new Error('cancelled'))
    throw controller.signal.reason
  }, controller.signal)
  await expect(task).rejects.toThrow('cancelled')
  expect(attempted).toEqual([0])
})
