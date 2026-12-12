import { expect, test } from 'bun:test'
import { ReconciliationPoller } from './reconciliation-poller'

test('empty scans back off, cap their delay, then reset when work appears', async () => {
  let now = 0, calls = 0, found = false
  const poller = new ReconciliationPoller(() => now, () => 0.5)
  const scan = async () => { calls++; return found }
  for (const [start, delay] of [[0, 60_000], [60_000, 120_000], [180_000, 240_000], [420_000, 300_000], [720_000, 300_000]]) {
    now = start!
    const before = calls
    await poller.run(scan)
    expect(calls).toBe(before + 1)
    now += delay! - 1
    await poller.run(scan)
    expect(calls).toBe(before + 1)
  }
  now = 1_020_000; found = true
  await poller.run(scan)
  const before = calls
  now += 60_000
  await poller.run(scan)
  expect(calls).toBe(before + 1)
})

test('overlapping ticks never scan twice and failed scans also back off', async () => {
  let release!: () => void, calls = 0, now = 0
  const gate = new Promise<void>(resolve => { release = resolve })
  const poller = new ReconciliationPoller(() => now, () => 0.5)
  const first = poller.run(async () => { calls++; await gate; throw new Error('synthetic failure') })
  await poller.run(async () => { calls++; return true })
  expect(calls).toBe(1)
  release()
  await expect(first).rejects.toThrow('synthetic failure')
  await poller.run(async () => { calls++; return true })
  expect(calls).toBe(1)
  now = 60_000
  await poller.run(async () => { calls++; return true })
  expect(calls).toBe(2)
})
