import { expect,test } from 'bun:test'
import { keepScriptStepLease, cancelLocalScriptStep } from './execution-lease'

const aborted = (signal: AbortSignal) => signal.aborted ? Promise.resolve() : new Promise<void>((resolve) => {
  signal.addEventListener('abort', () => resolve(), { once: true })
})

test('author cancellation aborts only the scoped active step and is removed when the lease stops', () => {
  const first = keepScriptStepLease({ cancellationKey: 'account:step-1', heartbeat: async () => true })
  const other = keepScriptStepLease({ cancellationKey: 'other-account:step-1', heartbeat: async () => true })
  try {
    cancelLocalScriptStep('account:step-1')
    expect(first.signal.reason.message).toBe('SCRIPT_STEP_CANCELLED'); expect(other.signal.aborted).toBe(false)
    other.stop(); cancelLocalScriptStep('other-account:step-1'); expect(other.signal.aborted).toBe(false)
  } finally { first.stop(); other.stop() }
})

test('loss of ownership cancels the current call', async () => {
  const lease = keepScriptStepLease({ heartbeat: async () => false, intervalMs: 2, leaseMs: 200 })
  try {
    await aborted(lease.signal)
    expect(lease.signal.reason.message).toBe('SCRIPT_STEP_LEASE_LOST')
  } finally { lease.stop() }
})

test('a hung heartbeat expires without overlapping database requests', async () => {
  let calls = 0
  const lease = keepScriptStepLease({ heartbeat: () => { calls += 1; return new Promise<boolean>(() => {}) }, intervalMs: 2, leaseMs: 40 })
  try {
    await aborted(lease.signal)
    expect(calls).toBe(1)
    expect(lease.signal.reason.message).toBe('SCRIPT_STEP_LEASE_LOST')
  } finally { lease.stop() }
})

test('a stopped lease ignores a late negative heartbeat', async () => {
  let release!: (owned: boolean) => void
  let started!: () => void
  const pending = new Promise<void>((resolve) => { started = resolve })
  const lease = keepScriptStepLease({ heartbeat: () => { started(); return new Promise((resolve) => { release = resolve }) }, intervalMs: 2, leaseMs: 200 })
  await pending
  lease.stop()
  release(false)
  await new Promise((resolve) => setTimeout(resolve, 5))
  expect(lease.signal.aborted).toBe(false)
})
