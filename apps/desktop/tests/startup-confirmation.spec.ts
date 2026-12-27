import { afterEach, expect, it, vi } from 'vitest'
import { StartupConfirmation } from '../src/startup-confirmation.ts'

afterEach(() => { vi.useRealTimers() })

it.each(['hostReady', 'windowLoaded'] as const)('requires both signals for 60 continuous seconds after losing %s', async (signal) => {
  vi.useFakeTimers()
  const confirm = vi.fn(async () => {})
  const startup = new StartupConfirmation(confirm)
  startup[signal](true)
  await vi.advanceTimersByTimeAsync(90_000)
  startup.hostReady(true)
  startup.windowLoaded(true)
  await vi.advanceTimersByTimeAsync(59_999)
  startup[signal](false)
  await vi.advanceTimersByTimeAsync(1)
  startup[signal](true)
  await vi.advanceTimersByTimeAsync(59_999)
  expect(confirm).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  startup.windowLoaded(true)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(confirm).toHaveBeenCalledOnce()
})

it('leaves the installation unconfirmed after a fatal error or early quit', async () => {
  vi.useFakeTimers()
  const confirm = vi.fn(async () => {})
  const startup = new StartupConfirmation(confirm)
  startup.hostReady(true)
  startup.windowLoaded(true)
  startup.dispose()
  startup.windowLoaded(true)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(confirm).not.toHaveBeenCalled()
})
