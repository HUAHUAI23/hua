/** Local fake clock and Host for payment gating and restart scheduling. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DesktopUpdateTiming, describeUpdateTasks } from '../src/update-timing.ts'
import type { DesktopUpdateBlocker } from '../src/host-process.ts'
import { zh } from '../src/locale.ts'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function fixture() {
  const inspect = vi.fn(async (): Promise<readonly DesktopUpdateBlocker[]> => [])
  const publish = vi.fn()
  const install = vi.fn(async () => {})
  const canPrompt = vi.fn(() => true)
  const prompt = vi.fn((_deadline: number, signal: AbortSignal) => new Promise<boolean>((resolve) => {
    signal.addEventListener('abort', () => { resolve(false) }, { once: true })
  }))
  const timing = new DesktopUpdateTiming({ inspect, publish, canPrompt, prompt, install })
  return { timing, inspect, publish, install, prompt, canPrompt }
}

it('groups independent blockers of the same kind', () => {
  expect(describeUpdateTasks([{ kind: 'flow', count: 2 }, { kind: 'payment', count: 1 }, { kind: 'flow', count: 3 }], zh))
    .toBe('流程 × 5 · 付款 × 1')
})

it('polls at 15 seconds, then waits a full idle minute and a separate minute of countdown', async () => {
  const f = fixture()
  f.timing.wait()
  await vi.advanceTimersByTimeAsync(14_999)
  expect(f.inspect).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(60_001)
  expect(f.inspect).toHaveBeenCalledTimes(5)
  expect(f.prompt).toHaveBeenCalledExactlyOnceWith(Date.now() + 60_000, expect.any(AbortSignal))
  await vi.advanceTimersByTimeAsync(59_999)
  expect(f.install).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(f.install).toHaveBeenCalledOnce()
  expect(f.timing.pending).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
})

it('resets idle time on inspection failure and cancels the countdown when work resumes', async () => {
  const f = fixture()
  f.timing.wait()
  await vi.advanceTimersByTimeAsync(60_000)
  f.inspect.mockRejectedValueOnce(new Error('offline'))
  await vi.advanceTimersByTimeAsync(90_000)
  expect(f.prompt).toHaveBeenCalledOnce()
  f.inspect.mockResolvedValueOnce([{ kind: 'generation', count: 1 }])
  await vi.advanceTimersByTimeAsync(75_000)
  expect(f.prompt.mock.calls[0]![1].aborted).toBe(true)
  expect(f.install).not.toHaveBeenCalled()
  expect(f.timing.pending).toBe(true)
  f.prompt.mockResolvedValueOnce(false)
  await vi.advanceTimersByTimeAsync(150_000)
  expect(f.prompt).toHaveBeenCalledTimes(2)
  expect(f.install).not.toHaveBeenCalled()
  expect(f.timing.pending).toBe(false)
})

it.each(['replacement', 'quit'] as const)('invalidates a live countdown on %s', async (event) => {
  const f = fixture()
  f.timing.wait()
  await vi.advanceTimersByTimeAsync(75_000)
  if (event === 'quit') f.timing.dispose()
  else f.timing.sync(false, false)
  await vi.advanceTimersByTimeAsync(90_000)
  expect(f.prompt.mock.calls[0]![1].aborted).toBe(true)
  expect(f.install).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

it('ignores a late payment inspection after the mandatory decision is cleared', async () => {
  const f = fixture()
  const pending = Promise.withResolvers<readonly DesktopUpdateBlocker[]>()
  f.inspect.mockReturnValueOnce(pending.promise)
  f.timing.sync(true, false)
  f.timing.sync(false, false)
  pending.resolve([])
  await vi.advanceTimersByTimeAsync(30_000)
  expect(f.publish).toHaveBeenCalledExactlyOnceWith(false, [])
  expect(f.inspect).toHaveBeenCalledOnce()
})

it('gives payment found under lock priority over an older background inspection', async () => {
  const f = fixture()
  const pending = Promise.withResolvers<readonly DesktopUpdateBlocker[]>()
  f.inspect.mockReturnValueOnce(pending.promise)
  f.timing.sync(true, true)
  const payment = [{ kind: 'payment', count: 1 }] as const
  f.timing.inspected(payment)
  pending.resolve([])
  await vi.advanceTimersByTimeAsync(14_999)
  expect(f.publish).toHaveBeenCalledExactlyOnceWith(false, payment)
  await vi.advanceTimersByTimeAsync(1)
  expect(f.publish).toHaveBeenLastCalledWith(true, [])
  f.timing.dispose()
})

it('keeps a hidden owner from authorizing an unseen automatic restart', async () => {
  const f = fixture()
  f.canPrompt.mockReturnValue(false)
  f.timing.wait()
  await vi.advanceTimersByTimeAsync(120_000)
  expect(f.prompt).not.toHaveBeenCalled()
  f.canPrompt.mockReturnValueOnce(true)
  await vi.advanceTimersByTimeAsync(75_000)
  expect(f.prompt).toHaveBeenCalledOnce()
  expect(f.install).not.toHaveBeenCalled()
})
