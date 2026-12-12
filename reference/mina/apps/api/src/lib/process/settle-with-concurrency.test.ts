import { expect, test } from 'bun:test'
import { ModelProviderQueue } from '../ai/provider-queue'
import { settleWithConcurrency } from './settle-with-concurrency'

const until = async (check: () => boolean) => {
  for (let i = 0; i < 100; i++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 1)) }
  throw new Error('Dispatch did not settle')
}

test('a long first wave holds later targets outside the provider queue and preserves order', async () => {
  const started: number[] = []
  const release = new Map<number, () => void>()
  const run = settleWithConcurrency([0, 1, 2, 3, 4, 5, 6], () => 5, async index => {
    started.push(index)
    await new Promise<void>(resolve => { release.set(index, resolve) })
    return index
  })
  await until(() => started.length === 5)
  expect(started).toEqual([0, 1, 2, 3, 4])
  release.get(3)!()
  await until(() => started.length === 6)
  expect(started.at(-1)).toBe(5)
  release.get(1)!()
  await until(() => started.length === 7)
  for (const done of release.values()) done()
  expect(await run).toEqual(Array.from({ length: 7 }, (_, value) => ({ status: 'fulfilled', value })))
})

test('runtime capacity decreases drain active work, and increases admit the next wave', async () => {
  let limit = 3
  const started: number[] = [], release = new Map<number, () => void>()
  const run = settleWithConcurrency([0, 1, 2, 3, 4, 5, 6], () => limit, async index => {
    started.push(index)
    await new Promise<void>(resolve => { release.set(index, resolve) })
    return index
  })
  await until(() => started.length === 3)
  limit = 1
  release.get(0)!(); release.get(1)!()
  await new Promise(resolve => setTimeout(resolve, 5))
  expect(started).toHaveLength(3)
  release.get(2)!()
  await until(() => started.length === 4)
  limit = 3
  release.get(3)!()
  await until(() => started.length === 7)
  for (const done of release.values()) done()
  expect((await run).every(result => result.status === 'fulfilled')).toBe(true)
})

test('cancellation never dispatches pending targets and settles the active work', async () => {
  const controller = new AbortController()
  const started: number[] = [], release: Array<() => void> = []
  const reason = new Error('SCRIPT_STEP_CANCELLED')
  const run = settleWithConcurrency([0, 1, 2, 3, 4], () => 2, async index => {
    started.push(index)
    await new Promise<void>(resolve => { release.push(resolve) })
    return index
  }, controller.signal).catch(error => error)
  await until(() => started.length === 2)
  controller.abort(reason)
  release.forEach(done => done())
  expect(await run).toBe(reason)
  expect(started).toEqual([0, 1])
})

test('sibling failures preserve completed results and do not retry a request', async () => {
  const calls: number[] = []
  const reason = new Error('upstream failure')
  const results = await settleWithConcurrency([0, 1, 2, 3], () => 2, async index => {
    calls.push(index)
    if (index === 1) throw reason
    return index
  })
  expect(calls.sort()).toEqual([0, 1, 2, 3])
  expect(results).toEqual([{ status: 'fulfilled', value: 0 }, { status: 'rejected', reason },
    { status: 'fulfilled', value: 2 }, { status: 'fulfilled', value: 3 }])
})

test('independent batches respect their shared provider capacity', async () => {
  const queue = new ModelProviderQueue(2)
  let active = 0, peak = 0, calls = 0
  const batch = () => settleWithConcurrency([0, 1, 2, 3, 4], () => queue.capacity(), async index => {
    const lease = await queue.acquire('shared', { maximumWaitMs: 1000 })
    try {
      calls++; active++; peak = Math.max(peak, active)
      await new Promise(resolve => setTimeout(resolve, 3))
      return index
    } finally { active--; lease.release() }
  })
  const results = await Promise.all([batch(), batch()])
  expect(calls).toBe(10)
  expect(peak).toBe(2)
  expect(results.flat().every(result => result.status === 'fulfilled')).toBe(true)
})
