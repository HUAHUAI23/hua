import { expect, it, vi } from 'vitest'
import { emptyEntitlements, FakeEntitlements, type Entitlements, type EntitlementView } from '../src/index.ts'

const view: EntitlementView = {
  state: 'valid', plan: 'studio', features: ['local-preview', 'cloud-video'], refreshing: false,
  offline: false, expiresAt: 1000, graceUntil: 2000,
  quotas: { monthlyCredits: '9007199254740993', concurrency: 2, spaceQuotaBytes: '9223372036854775807' },
  balance: { total: '0', held: '0', available: '0', usedThisMonth: '9007199254740995', asOf: 800 },
  balanceStale: false, error: null,
}

it('starts each watch with the current snapshot and ends a pending read on abort', async () => {
  const fake = new FakeEntitlements({ now: () => 999 })
  const service: Entitlements = fake
  const first = new AbortController()
  const second = new AbortController()
  const watch = (controller: AbortController) => service.watch(controller.signal)[Symbol.asyncIterator]()
  const a = watch(first)
  const b = watch(second)
  try {
    expect(await a.next()).toEqual({ done: false, value: emptyEntitlements })
    fake.publish(view)
    expect(await a.next()).toEqual({ done: false, value: view })
    expect(await b.next()).toEqual({ done: false, value: view })
    const pending = a.next()
    first.abort()
    expect((await pending).done).toBe(true)
    expect((await watch(first).next()).done).toBe(true)
    fake.clear()
    expect((await b.next()).value).toEqual(emptyEntitlements)
  } finally {
    first.abort()
    second.abort()
    await b.return?.()
  }
})

it('checks time on every read and limits offline grace to whitelisted local features', () => {
  let now = 999
  const fake = new FakeEntitlements({ now: () => now, localFeatures: ['local-preview', 'extra'] })
  expect(fake.allowsLocal('local-preview')).toBe(false)
  fake.publish({ ...view, offline: true })
  expect(fake.getState().state).toBe('valid')
  expect(fake.allowsLocal('local-preview')).toBe(true)
  expect(fake.allowsLocal('extra')).toBe(false)
  expect(fake.allowsLocal('cloud-video')).toBe(false)
  now = 1000
  expect(fake.getState().state).toBe('grace')
  expect(fake.allowsLocal('local-preview')).toBe(true)
  now = 2000
  expect(fake.getState().state).toBe('expired')
  expect(fake.allowsLocal('local-preview')).toBe(false)
  fake.publish({ ...view, graceUntil: null })
  expect(fake.getState().state).toBe('invalid')
  expect(fake.allowsLocal('local-preview')).toBe(false)
})

it('keeps stale, zero and large balances distinct from an empty snapshot', async () => {
  const read = vi.fn(async () => view)
  const fake = new FakeEntitlements({ now: () => 900, refresh: read })
  const signal = new AbortController().signal
  expect(fake.getState().balance).toBeNull()
  const current = await fake.refresh(signal)
  expect(current).toEqual(view)
  expect(Object.isFrozen(current.balance)).toBe(true)
  expect(Object.isFrozen(current.quotas)).toBe(true)
  expect(Object.isFrozen(current.features)).toBe(true)
  const stale = { ...view, balanceStale: true, offline: true, error: 'network' }
  fake.publish(stale)
  expect(await fake.refresh(signal)).toEqual(stale)
  expect(read).toHaveBeenCalledOnce()
})

it('coalesces refreshes and discards the old response after sign-out', async () => {
  const pending = Promise.withResolvers<EntitlementView>()
  const started = Promise.withResolvers<AbortSignal>()
  const read = vi.fn((signal: AbortSignal) => {
    started.resolve(signal)
    return pending.promise
  })
  const fake = new FakeEntitlements({ now: () => 900, refresh: read })
  const signal = new AbortController().signal
  const first = fake.refresh(signal)
  const second = fake.refresh(signal)
  const active = await started.promise
  expect(fake.getState().refreshing).toBe(true)
  fake.clear()
  expect(active.aborted).toBe(true)
  pending.resolve(view)
  expect(await first).toEqual(emptyEntitlements)
  expect(await second).toEqual(emptyEntitlements)
  expect(fake.getState()).toEqual(emptyEntitlements)
  expect(read).toHaveBeenCalledOnce()
})

it('lets one caller cancel without aborting another caller’s refresh', async () => {
  const response = Promise.withResolvers<EntitlementView>()
  const read = vi.fn((_signal: AbortSignal) => response.promise)
  const fake = new FakeEntitlements({ now: () => 900, refresh: read })
  const caller = new AbortController()
  const first = fake.refresh(caller.signal)
  const second = fake.refresh(new AbortController().signal)
  caller.abort()
  await expect(first).rejects.toMatchObject({ name: 'AbortError' })
  expect(read.mock.calls[0]?.[0].aborted).toBe(false)
  response.resolve(view)
  expect(await second).toEqual(view)
  expect(read).toHaveBeenCalledOnce()
})
