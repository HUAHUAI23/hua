import { expect, test } from 'bun:test'
import { ModelProviderQueue, modelProviderQueueKey } from './provider-queue'
import { withTokenQuota } from './quota-admission'

test('shared provider capacity is FIFO, bounded, cancellation-safe and independently keyed', async () => {
  const queue = new ModelProviderQueue(1, 2)
  const first = await queue.acquire('shared')
  const cancel = new AbortController()
  const cancelled = queue.acquire('shared', { signal: cancel.signal }).catch(error => error)
  const next = queue.acquire('shared')
  await expect(queue.acquire('shared')).rejects.toMatchObject({ code: 'AI_PROVIDER_RATE_LIMITED' })
  const other = await queue.acquire('other'); other.release()
  cancel.abort(new Error('author cancelled'))
  expect((await cancelled).message).toBe('author cancelled')
  first.release(); first.release()
  const granted = await next
  await expect(queue.acquire('shared', { maximumWaitMs: 5 })).rejects.toMatchObject({ code: 'AI_PROVIDER_TIMEOUT', details: { phase: 'queue' } })
  granted.release()
  const last = await queue.acquire('shared'); last.release()
})

test('capacity keys contain no secrets and ignore model tier and endpoint trailing slash', () => {
  expect(modelProviderQueueKey('https://provider.test/v1/', 'secret')).toBe(modelProviderQueueKey('https://provider.test/v1', 'secret'))
  expect(modelProviderQueueKey('https://provider.test/v1', 'secret')).not.toBe(modelProviderQueueKey('https://provider.test/v1', 'other-secret'))
  expect(modelProviderQueueKey('https://provider.test/v1', 'secret')).toMatch(/^[a-f0-9]{64}$/)
})

test('limits read at runtime: a raised limit admits waiting calls, a lowered one drains as calls finish', async () => {
  const limits = { concurrency: 1, maximumWaiting: 10 }
  const queue = new ModelProviderQueue(() => limits)
  const first = await queue.acquire('shared')
  const waiting = [queue.acquire('shared'), queue.acquire('shared')]
  limits.concurrency = 3
  first.release()
  const [second, third] = await Promise.all(waiting)

  limits.concurrency = 1
  let granted = false
  const next = queue.acquire('shared').then(lease => { granted = true; return lease })
  second!.release()
  await new Promise(resolve => setTimeout(resolve, 5))
  expect(granted).toBe(false)
  third!.release()
  ;(await next).release()
  expect(granted).toBe(true)
})

test('default capacity is eight and quota admission preserves scaled live capacity', async () => {
  expect(new ModelProviderQueue().capacity()).toBe(8)
  // A pool's members each bring their own concurrency; one without a setting brings the default.
  expect(new ModelProviderQueue(() => ({ concurrency: 3, maximumWaiting: 10 })).capacity([16, undefined])).toBe(19)
  const limits = { concurrency: 3, maximumWaiting: 10 }
  const queue = new ModelProviderQueue(() => limits)
  let quotaChecks = 0
  const wrapped = withTokenQuota(queue, 'account', { enabled: () => true, assertTokens: async () => { quotaChecks++ } })
  expect(wrapped.capacity?.(2)).toBe(6)
  limits.concurrency = 5
  expect(wrapped.capacity?.(2)).toBe(10)
  expect(quotaChecks).toBe(0)
  const lease = await wrapped.acquire('shared')
  lease.release()
  expect(quotaChecks).toBe(1)
})

test('a batch queue budget is bounded by its earlier deadline and records that no request was sent', async () => {
  const queue = new ModelProviderQueue(1)
  const held = await queue.acquire('deadline')
  try {
    await expect(queue.acquire('deadline', { maximumWaitMs: 1000, deadlineAt: Date.now() + 10 }))
      .rejects.toMatchObject({ code: 'AI_PROVIDER_TIMEOUT', details: {
        phase: 'queue', failureSource: 'local_timeout', requestOutcome: 'not_sent',
      } })
  } finally { held.release() }
  const next = await queue.acquire('deadline')
  next.release()
})
