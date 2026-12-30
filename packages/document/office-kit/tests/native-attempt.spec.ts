/** Replay process samples against the native conversion clock. */
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { NativeAttempt } from '../src/native-attempt.ts'

const run = vi.hoisted(() => vi.fn<() => Promise<{ stdout: string }>>())
const stat = vi.hoisted(() => vi.fn<() => Promise<string>>())
vi.mock('node:fs/promises', () => ({ readFile: stat }))
vi.mock('node:child_process', async () => {
  const { promisify } = await import('node:util')
  return { execFile: Object.assign(vi.fn(), { [promisify.custom]: run }) }
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  run.mockReset()
  stat.mockReset()
})

function monitor(before: string, after: string, timeoutMs = 240_000, platform: NodeJS.Platform = 'darwin') {
  vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  run.mockResolvedValueOnce({ stdout: before }).mockResolvedValueOnce({ stdout: after })
  const child = new EventEmitter() as ChildProcessWithoutNullStreams
  Object.assign(child, {
    pid: 42, exitCode: null, signalCode: null,
    stdin: new EventEmitter(), stdout: new EventEmitter(), stderr: new EventEmitter(),
  })
  const attempt = new NativeAttempt(new AbortController().signal, timeoutMs, timeoutMs / 2)
  onTestFinished(() => { attempt.dispose() })
  attempt.onNativeSpawn(child)
  return { attempt, child }
}

it.each([
  ['0:01.76', '0:01.79'],
  ['0:02.14', '0:02.16'],
])('stops a silent helper at half the deadline for CPU %s -> %s', async (before, after) => {
  const { attempt } = monitor(`42 42 ${before}`, `42 42 ${after}`)
  await vi.advanceTimersByTimeAsync(119_999)
  expect(attempt.signal.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(attempt.stalled).toBe(true)
  expect(attempt.signal.reason).toMatchObject({ code: 'timeout' })
  expect(attempt.signal.reason).toHaveProperty('cause.message', expect.stringContaining(`stdoutBytes=0 groupCpu=42:${before}->42:${after}`))
})

it.each([
  ['CPU at the threshold', '42 42 0:01.76', '42 42 0:01.82'],
  ['active worker', '42 42 0:00.00\n42 43 0:59.99', '42 43 1:24.01\n42 42 0:00.00'],
  ['combined worker activity', '42 42 0:01.00\n42 43 0:01.00', '42 42 0:01.04\n42 43 0:01.04'],
  ['replaced worker', '42 43 0:00.00', '42 44 0:00.00'],
  ['departed worker', '42 42 0:00.00\n42 43 0:01.00', '42 42 0:00.00'],
  ['decreasing counter', '42 42 0:01.76', '42 42 0:01.75'],
  ['invalid time', '42 42 0:60.00', '42 42 0:60.00'],
  ['missing group', '42 42 0:00.00', '43 43 0:00.00'],
])('keeps waiting for %s', async (_scenario, before, after) => {
  const { attempt } = monitor(before, after)
  await vi.advanceTimersByTimeAsync(120_000)
  expect(run).toHaveBeenCalledTimes(2)
  expect(attempt.signal.aborted).toBe(false)
})

it('counts the same 30 ms as progress over a shorter sampling interval', async () => {
  const { attempt } = monitor('42 42 0:01.76', '42 42 0:01.79', 60_000)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(run).toHaveBeenCalledTimes(2)
  expect(attempt.signal.aborted).toBe(false)
})

it.each(['stdout', 'stderr'] as const)('resets the CPU baseline on %s without extending the deadline', async (stream) => {
  const { attempt, child } = monitor('42 42 0:01.76', '42 42 0:01.79')
  await vi.advanceTimersByTimeAsync(90_000)
  child[stream].emit('data', 'progress')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(run).toHaveBeenCalledTimes(2)
  expect(attempt.signal.aborted).toBe(false)
  child[stream].emit('data', 'progress')
  await vi.advanceTimersByTimeAsync(90_000)
  expect(attempt.signal.reason).toMatchObject({ code: 'timeout' })
  expect(attempt.stalled).toBe(false)
})

it.each([
  { hz: '250\n', delta: 10, stalled: true },
  { hz: '250\n', delta: 25, stalled: false },
  { hz: 'unknown', delta: 1, stalled: false },
  { hz: 'unknown', delta: 0, stalled: true },
])('checks $delta Linux CPU ticks at CLK_TCK=$hz', async ({ hz, delta, stalled }) => {
  run.mockResolvedValueOnce({ stdout: hz })
  const prefix = '42 (helper) S 1 42 0 0 0 0 0 0 0 0 100 '
  stat.mockResolvedValueOnce(`${prefix}0`).mockResolvedValueOnce(`${prefix}${delta}`)
  const { attempt } = monitor('42 42 00:00:00', '42 42 00:00:00', 240_000, 'linux')
  await vi.advanceTimersByTimeAsync(120_000)
  expect(stat).toHaveBeenCalledTimes(2)
  expect(attempt.stalled).toBe(stalled)
})
