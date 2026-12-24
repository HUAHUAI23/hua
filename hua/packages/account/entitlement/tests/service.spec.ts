import { Context } from '@deepseek-ai/cordis'
import { AccountError, createFakeCloudAccess, type AccountSnapshot, type CloudOperation } from '@hua/account'
import { openTestDatabase } from '@hua/db'
import { uuidv7 } from '@hua/ids'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as entitlement from '../src/index.ts'
import { exp, grace, iat, identity, keys, sign } from './tokens.ts'

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers)
  if (!headers.has('content-type')) headers.set('content-type', 'application/json')
  return new Response(JSON.stringify(body), { status: 200, ...init, headers })
}

const sampleOverview = {
  balance: '9223372036854775807',
  held: '0',
  available: '9007199254740993',
  monthly_usage: '0',
}

function createFakeAccount(respond: (op: CloudOperation, signal: AbortSignal) => Promise<Response>) {
  const session = createFakeCloudAccess(respond)
  const listeners = new Set<() => void>()
  let snapshot: AccountSnapshot = { phase: 'loading', user: null, accountId: null, tier: null, login: null, error: null }
  let revision = 0

  const publish = (next: AccountSnapshot): void => {
    snapshot = next
    revision += 1
    for (const wake of listeners) wake()
  }

  const account: entitlement.EntitlementAccount = {
    current: () => session.current(),
    request: (binding, operation, signal) => session.request(binding, operation, signal),
    async *watch(signal: AbortSignal): AsyncIterable<AccountSnapshot> {
      let wake: (() => void) | undefined
      let seen = -1
      const listener = (): void => { wake?.() }
      listeners.add(listener)
      const abort = (): void => { wake?.() }
      signal.addEventListener('abort', abort, { once: true })
      try {
        while (!signal.aborted) {
          if (seen !== revision) {
            seen = revision
            yield snapshot
            continue
          }
          await new Promise<void>(resolve => { wake = resolve })
        }
      } finally {
        signal.removeEventListener('abort', abort)
        listeners.delete(listener)
      }
    },
  }

  return {
    account,
    session,
    signIn(target = identity) {
      const binding = session.bind(target)
      publish({
        phase: 'signed-in',
        user: { id: target.userId, displayName: 'Tester' },
        accountId: target.accountId,
        tier: 'studio',
        login: null,
        error: null,
      })
      return binding
    },
    goOffline(target?: typeof identity) {
      if (target && !session.current()) session.bind(target)
      session.goOffline(new AccountError('HUA_ACCOUNT_UNAVAILABLE', 'offline'))
      publish({
        phase: 'offline',
        user: target ? { id: target.userId, displayName: 'Tester' } : snapshot.user,
        accountId: target?.accountId ?? snapshot.accountId,
        tier: snapshot.tier,
        login: null,
        error: 'network',
      })
    },
    signOut() {
      session.clear()
      publish({ phase: 'signed-out', user: null, accountId: null, tier: null, login: null, error: null })
    },
  }
}

async function flushMicrotasks(count = 8): Promise<void> {
  for (let i = 0; i < count; i++) await Promise.resolve()
}

/** 在启用假时钟前保存，用于等待假时钟控制不到的异步工作。 */
const realSetImmediate = setImmediate

/**
 * 假时钟下分步推进。WebCrypto 验签耗时随机器负载变化，每步推进前等在途刷新结束，
 * 使假时钟上的请求间隔保持确定。
 */
async function advanceUntil(service: entitlement.CloudEntitlements, done: () => boolean, stepMs = 100): Promise<void> {
  for (let i = 0; i < 1_000; i++) {
    while (service.getState().refreshing) await new Promise<void>(resolve => { realSetImmediate(resolve) })
    if (done()) break
    await vi.advanceTimersByTimeAsync(stepMs)
  }
  expect(done()).toBe(true)
}

async function setupService(options: {
  respond?: (op: CloudOperation, signal: AbortSignal) => Promise<Response>
  localFeatures?: readonly string[]
  now?: () => number
  refreshLeadMs?: number
  retryBackoffMs?: number
  maxRetryBackoffMs?: number
  billingDedupeLimit?: number
} = {}) {
  const { database, cleanup } = openTestDatabase()
  const ctx = new Context()
  ctx.provide('huaDb', database)
  await ctx.plugin(entitlement)
  const calls: CloudOperation['name'][] = []
  const fake = createFakeAccount(async (op, signal) => {
    calls.push(op.name)
    if (options.respond) return options.respond(op, signal)
    if (op.name === 'getEntitlements') return jsonResponse({ token: await sign() })
    return jsonResponse(sampleOverview)
  })
  const service = new entitlement.CloudEntitlements(ctx, {
    db: database,
    account: fake.account,
    keysFor: environment => environment === 'prod' ? keys : new Map(),
    localFeatures: options.localFeatures ?? ['preview'],
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.refreshLeadMs === undefined ? {} : { refreshLeadMs: options.refreshLeadMs }),
    ...(options.retryBackoffMs === undefined ? {} : { retryBackoffMs: options.retryBackoffMs }),
    ...(options.maxRetryBackoffMs === undefined ? {} : { maxRetryBackoffMs: options.maxRetryBackoffMs }),
    ...(options.billingDedupeLimit === undefined ? {} : { billingDedupeLimit: options.billingDedupeLimit }),
  })
  const events: entitlement.EntitlementView[] = []
  const stopEvents = ctx.on('hua/entitlement/changed', view => { events.push(view) })

  const dispose = async () => {
    stopEvents()
    await ctx.fiber.dispose()
    cleanup()
  }

  return { ctx, database, fake, service, calls, events, dispose }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('CloudEntitlements', () => {
  it('updates entitlement and balance independently and streams snapshots through watch and events', async () => {
    const entitlementReply = Promise.withResolvers<Response>()
    const balanceReply = Promise.withResolvers<Response>()
    const now = iat * 1000
    const env = await setupService({
      now: () => now,
      respond: op => op.name === 'getEntitlements' ? entitlementReply.promise : balanceReply.promise,
    })
    try {
      const controller = new AbortController()
      const iter = env.service.watch(controller.signal)[Symbol.asyncIterator]()
      expect(await iter.next()).toEqual({ done: false, value: entitlement.emptyEntitlements })

      env.fake.signIn()
      await flushMicrotasks()
      expect(env.calls.sort()).toEqual(['getBillingOverview', 'getEntitlements'])
      expect(env.service.getState().refreshing).toBe(true)

      const token = await sign()
      entitlementReply.resolve(jsonResponse({ token }))
      await vi.waitFor(() => {
        expect(env.service.getState().state).toBe('valid')
      })
      expect(env.service.getState()).toMatchObject({
        state: 'valid',
        plan: 'studio',
        refreshing: true,
        balance: null,
        balanceStale: true,
      })
      expect(env.service.allowsLocal('preview')).toBe(true)
      expect(JSON.stringify(env.events)).not.toContain(token)

      balanceReply.resolve(jsonResponse(sampleOverview))
      await vi.waitFor(() => {
        expect(env.service.getState().refreshing).toBe(false)
      })
      const final = env.service.getState()
      expect(final).toMatchObject({
        state: 'valid',
        refreshing: false,
        offline: false,
        balanceStale: false,
        error: null,
        balance: {
          total: '9223372036854775807',
          held: '0',
          available: '9007199254740993',
          usedThisMonth: '0',
          asOf: now,
        },
      })
      expect(Object.isFrozen(final.balance)).toBe(true)
      expect(env.events.some(view => view.state === 'valid' && view.balance === null)).toBe(true)
      expect(env.events.at(-1)).toEqual(final)

      const pendingWatch = iter.next()
      controller.abort()
      await pendingWatch
    } finally {
      await env.dispose()
    }
  })

  it('coalesces concurrent refreshes and isolates single caller cancellation', async () => {
    const entitlementReply = Promise.withResolvers<Response>()
    const balanceReply = Promise.withResolvers<Response>()
    const signals: AbortSignal[] = []
    let ready = false
    const env = await setupService({
      now: () => iat * 1000,
      respond: async (op, signal) => {
        signals.push(signal)
        if (!ready) {
          ready = true
          return op.name === 'getEntitlements' ? entitlementReply.promise : balanceReply.promise
        }
        return op.name === 'getEntitlements' ? entitlementReply.promise : balanceReply.promise
      },
    })
    try {
      env.fake.signIn()
      await flushMicrotasks()
      const caller = new AbortController()
      const first = env.service.refresh(caller.signal)
      const second = env.service.refresh(new AbortController().signal)
      expect(env.calls).toHaveLength(2)

      caller.abort()
      await expect(first).rejects.toMatchObject({ name: 'AbortError' })
      expect(signals.every(signal => !signal.aborted)).toBe(true)

      entitlementReply.resolve(jsonResponse({ token: await sign() }))
      balanceReply.resolve(jsonResponse({ balance: '0', held: '0', available: '0', monthly_usage: '0' }))
      const result = await second
      expect(result).toMatchObject({
        state: 'valid',
        balance: { total: '0', held: '0', available: '0', usedThisMonth: '0', asOf: iat * 1000 },
        balanceStale: false,
      })
      expect(env.calls).toHaveLength(2)
    } finally {
      await env.dispose()
    }
  })

  it('retains trusted values and sanitizes errors when one endpoint fails', async () => {
    let failBalance = false
    let now = iat * 1000
    const env = await setupService({
      now: () => now,
      respond: async op => {
        if (op.name === 'getEntitlements') return jsonResponse({ token: await sign() })
        if (failBalance) {
          return new Response('SECRET_STACK_TRACE_LEAK', { status: 500 })
        }
        return jsonResponse(sampleOverview)
      },
    })
    try {
      env.fake.signIn()
      await vi.waitFor(() => {
        expect(env.service.getState().balanceStale).toBe(false)
      })

      failBalance = true
      now += 10
      const updated = await env.service.refresh(new AbortController().signal)
      expect(updated).toMatchObject({
        state: 'valid',
        plan: 'studio',
        balanceStale: true,
        error: 'HUA_ACCOUNT_UNAVAILABLE',
        balance: {
          total: '9223372036854775807',
          asOf: iat * 1000,
        },
      })
      expect(JSON.stringify(updated)).not.toContain('SECRET_STACK_TRACE_LEAK')
    } finally {
      await env.dispose()
    }
  })

  it('handles offline outages, cold-start offline restore, and reconnect refresh', async () => {
    let now = iat * 1000
    let pendingSignal: AbortSignal | undefined
    let blockNext = false
    const env = await setupService({
      now: () => now,
      respond: async (op, signal) => {
        if (blockNext) {
          pendingSignal = signal
          return new Promise<Response>((_resolve, reject) => {
            signal.addEventListener('abort', () => { reject(new DOMException('aborted', 'AbortError')) }, { once: true })
          })
        }
        if (op.name === 'getEntitlements') return jsonResponse({ token: await sign({ plan: 'studio' }) })
        return jsonResponse({ balance: '100', held: '10', available: '90', monthly_usage: '5' })
      },
    })
    try {
      env.fake.signIn()
      await vi.waitFor(() => {
        expect(env.service.getState().balance?.available).toBe('90')
      })

      // Going offline aborts any in-flight refresh and marks balance stale.
      blockNext = true
      const stalled = env.service.refresh(new AbortController().signal)
      await flushMicrotasks()
      expect(pendingSignal).toBeDefined()
      env.fake.goOffline()
      await flushMicrotasks()
      expect(pendingSignal?.aborted).toBe(true)
      const offlineView = await stalled
      expect(offlineView).toMatchObject({
        state: 'valid',
        offline: true,
        refreshing: false,
        balanceStale: true,
        balance: { total: '100', available: '90' },
      })
      expect(env.service.allowsLocal('preview')).toBe(true)

      const callsWhileOffline = env.calls.length
      await env.service.refresh(new AbortController().signal)
      expect(env.calls).toHaveLength(callsWhileOffline)

      // Reconnecting refreshes both entitlement and balance automatically.
      blockNext = false
      now += 1000
      env.fake.signIn()
      await vi.waitFor(() => {
        expect(env.service.getState().offline).toBe(false)
        expect(env.service.getState().balanceStale).toBe(false)
      })
      expect(env.calls.length).toBe(callsWhileOffline + 2)

      // Cold start directly in offline state restores cached entitlement and balance from SQLite.
      const secondAccount = createFakeAccount(async () => { throw new Error('Should not fetch offline') })
      const coldCtx = new Context()
      const cold = new entitlement.CloudEntitlements(coldCtx, {
        db: env.database,
        account: secondAccount.account,
        keysFor: environment => environment === 'prod' ? keys : new Map(),
        localFeatures: ['preview'],
        now: () => exp * 1000,
      })
      try {
        secondAccount.goOffline(identity)
        await vi.waitFor(() => {
          expect(cold.getState().state).toBe('grace')
        })
        expect(cold.getState()).toMatchObject({
          state: 'grace',
          offline: true,
          balanceStale: true,
          balance: { total: '100', available: '90' },
        })
        expect(cold.allowsLocal('preview')).toBe(true)
      } finally {
        await coldCtx.fiber.dispose()
      }
    } finally {
      await env.dispose()
    }
  })

  it.each([
    ['online before the outage', false],
    ['restored from disk while offline', true],
  ])('keeps the trusted entitlement when the same account reconnects and the refresh fails (%s)', async (_name, coldStart) => {
    let failing = false
    const respond = async (op: CloudOperation): Promise<Response> => {
      if (failing) return new Response('busy', { status: 503 })
      if (op.name === 'getEntitlements') return jsonResponse({ token: await sign() })
      return jsonResponse(sampleOverview)
    }
    const env = await setupService({ now: () => iat * 1000, respond })
    const coldCtx = new Context()
    try {
      env.fake.signIn()
      await vi.waitFor(() => {
        expect(env.service.getState()).toMatchObject({ state: 'valid', refreshing: false })
      })
      let { fake, service } = env
      if (coldStart) {
        fake = createFakeAccount(respond)
        service = new entitlement.CloudEntitlements(coldCtx, {
          db: env.database, account: fake.account, keysFor: () => keys, now: () => iat * 1000,
        })
      }
      fake.goOffline(identity)
      await vi.waitFor(() => {
        expect(service.getState()).toMatchObject({ state: 'valid', offline: true })
      })

      failing = true
      fake.signIn()
      await vi.waitFor(() => {
        expect(service.getState()).toMatchObject({ offline: false, refreshing: false, error: 'HUA_ACCOUNT_UNAVAILABLE' })
      })
      expect(service.getState()).toMatchObject({
        state: 'valid', plan: 'studio', balanceStale: true, balance: { total: sampleOverview.balance },
      })
      expect(env.database.read(tx => tx.all('SELECT kind FROM cloud_cache'))).toHaveLength(2)
    } finally {
      await coldCtx.fiber.dispose()
      await env.dispose()
    }
  })

  it.each([
    ['a network error', () => Promise.reject(new TypeError('fetch failed'))],
    ['HTTP 500', () => Promise.resolve(new Response('boom', { status: 500 }))],
  ])('retries with capped backoff after the proactive refresh hits %s', async (_name, fail) => {
    vi.useFakeTimers()
    vi.setSystemTime(iat * 1000)
    let failing = false
    const calledAt: number[] = []
    const env = await setupService({
      now: () => Date.now(),
      refreshLeadMs: 60_000,
      retryBackoffMs: 1_000,
      maxRetryBackoffMs: 4_000,
      respond: async op => {
        if (op.name !== 'getEntitlements') return jsonResponse(sampleOverview)
        calledAt.push(Date.now())
        if (failing) return fail()
        const issued = Math.floor(Date.now() / 1000)
        return jsonResponse({ token: await sign({ iat: issued, exp: issued + 86_400, grace_until: issued + 86_400 }) })
      },
    })
    try {
      env.fake.signIn()
      await vi.waitFor(() => {
        expect(env.service.getState().expiresAt).toBe(exp * 1000)
      })

      failing = true
      await vi.advanceTimersByTimeAsync((exp - iat) * 1000 - 61_000)
      await advanceUntil(env.service, () => calledAt.length === 6)
      // Delays double from 1 s and stop growing at 4 s.
      for (const [index, delay] of [1_000, 2_000, 4_000, 4_000].entries()) {
        const gap = (calledAt[index + 2] ?? 0) - (calledAt[index + 1] ?? 0)
        expect(gap).toBeGreaterThanOrEqual(delay)
        expect(gap).toBeLessThan(delay + 300)
      }

      failing = false
      await advanceUntil(env.service, () => (env.service.getState().expiresAt ?? 0) > exp * 1000)
      expect(env.service.getState()).toMatchObject({ state: 'valid', error: null })
    } finally {
      await env.dispose()
    }
  })

  it('refreshes an expired entitlement when a billing change is the first event after sleep', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(iat * 1000)
    let entitlementCalls = 0
    const env = await setupService({
      now: () => Date.now(),
      refreshLeadMs: 60_000,
      respond: async op => {
        if (op.name !== 'getEntitlements') return jsonResponse(sampleOverview)
        entitlementCalls += 1
        const issued = Math.floor(Date.now() / 1000)
        return jsonResponse({ token: await sign({ iat: issued, exp: issued + 86_400, grace_until: issued + 86_400 }) })
      },
    })
    try {
      env.fake.signIn()
      await vi.waitFor(() => {
        expect(env.service.getState()).toMatchObject({ state: 'valid', refreshing: false })
      })

      // Wall clock jumps past grace_until while the timers stay frozen.
      vi.setSystemTime((exp + 3_600) * 1000)
      expect(env.service.getState().state).toBe('expired')
      env.ctx.emit('hua/cloud/billing-changed', { operation: 'media', reference: 'task-1', status: 'settled' })
      await vi.advanceTimersByTimeAsync(1)
      await vi.waitFor(() => {
        expect(env.service.getState().state).toBe('valid')
      })
      expect(entitlementCalls).toBe(2)
    } finally {
      await env.dispose()
    }
  })

  it('rechecks at a fixed interval while the server keeps returning an expired entitlement', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(exp * 1000)
    const calledAt: number[] = []
    const env = await setupService({
      now: () => Date.now(),
      maxRetryBackoffMs: 10_000,
      respond: async op => {
        if (op.name !== 'getEntitlements') return jsonResponse(sampleOverview)
        calledAt.push(Date.now())
        return jsonResponse({ token: await sign() })
      },
    })
    try {
      env.fake.signIn()
      await vi.waitFor(() => {
        expect(env.service.getState()).toMatchObject({ state: 'grace', refreshing: false })
      })
      await advanceUntil(env.service, () => calledAt.length === 3, 500)
      for (const index of [1, 2]) {
        const gap = (calledAt[index] ?? 0) - (calledAt[index - 1] ?? 0)
        expect(gap).toBeGreaterThanOrEqual(10_000)
        expect(gap).toBeLessThan(11_000)
      }
    } finally {
      await env.dispose()
    }
  })

  it('waits the full Retry-After for timers, billing changes, reconnects and manual refresh', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(iat * 1000)
    let balanceCalls = 0
    const limited = Promise.withResolvers<Response>()
    const env = await setupService({
      now: () => Date.now(),
      maxRetryBackoffMs: 60_000,
      respond: async op => {
        if (op.name === 'getEntitlements') return jsonResponse({ token: await sign() })
        balanceCalls += 1
        return balanceCalls === 1 ? limited.promise : jsonResponse(sampleOverview)
      },
    })
    try {
      env.fake.signIn()
      await vi.waitFor(() => {
        expect(env.service.getState().state).toBe('valid')
      })
      // Queued while the request is in flight, so it becomes the trailing refresh.
      env.ctx.emit('hua/cloud/billing-changed', { operation: 'media', reference: 'task-1', status: 'held' })
      const limitedAt = Date.now()
      limited.resolve(new Response('slow down', { status: 429, headers: { 'Retry-After': '300' } }))
      await vi.waitFor(() => {
        expect(env.service.getState()).toMatchObject({ refreshing: false, error: 'HUA_ACCOUNT_UNAVAILABLE' })
      })
      expect(balanceCalls).toBe(1)

      env.ctx.emit('hua/cloud/billing-changed', { operation: 'media', reference: 'task-1', status: 'settled' })
      await env.service.refresh(new AbortController().signal)
      env.fake.goOffline()
      await flushMicrotasks()
      await vi.advanceTimersByTimeAsync(100_000)
      env.fake.signIn()
      await flushMicrotasks()
      await vi.advanceTimersByTimeAsync(limitedAt + 299_000 - Date.now())
      expect(balanceCalls).toBe(1)

      await advanceUntil(env.service, () => balanceCalls === 2)
      expect(Date.now()).toBeGreaterThanOrEqual(limitedAt + 300_000)
      await vi.waitFor(() => {
        expect(env.service.getState()).toMatchObject({ balanceStale: false, error: null })
      })
      expect(balanceCalls).toBe(2)
    } finally {
      await env.dispose()
    }
  })

  it('deduplicates billing-changed events and coalesces one trailing balance refresh while in flight', async () => {
    let balanceCalls = 0
    const firstReply = Promise.withResolvers<Response>()
    const env = await setupService({
      now: () => iat * 1000,
      respond: async op => {
        if (op.name === 'getEntitlements') return jsonResponse({ token: await sign() })
        balanceCalls += 1
        if (balanceCalls === 1) return jsonResponse({ balance: '100', held: '0', available: '100', monthly_usage: '0' })
        if (balanceCalls === 2) return firstReply.promise
        return jsonResponse({ balance: '70', held: '0', available: '70', monthly_usage: '30' })
      },
    })
    try {
      env.fake.signIn()
      await vi.waitFor(() => {
        expect(env.service.getState().balance?.available).toBe('100')
      })
      const entitlementCalls = env.calls.filter(name => name === 'getEntitlements').length

      // Emit billing-changed event; duplicate is filtered.
      env.ctx.emit('hua/cloud/billing-changed', { operation: 'media', reference: 'task-1', status: 'held' })
      env.ctx.emit('hua/cloud/billing-changed', { operation: 'media', reference: 'task-1', status: 'held' })
      await flushMicrotasks()
      expect(balanceCalls).toBe(2)

      // Different event while balance refresh is in flight queues exactly one trailing refresh.
      env.ctx.emit('hua/cloud/billing-changed', { operation: 'media', reference: 'task-1', status: 'settled' })
      env.ctx.emit('hua/cloud/billing-changed', { operation: 'media', reference: 'task-1', status: 'settled' })
      await flushMicrotasks()
      expect(balanceCalls).toBe(2)

      firstReply.resolve(jsonResponse({ balance: '100', held: '30', available: '70', monthly_usage: '0' }))
      await vi.waitFor(() => {
        expect(env.service.getState().balance?.usedThisMonth).toBe('30')
      })
      expect(balanceCalls).toBe(3)
      expect(env.calls.filter(name => name === 'getEntitlements')).toHaveLength(entitlementCalls)

      // Offline billing event is ignored and not permanently suppressed after reconnect.
      env.fake.goOffline()
      await flushMicrotasks()
      env.ctx.emit('hua/cloud/billing-changed', { operation: 'order', reference: 'ord-2', status: 'granted' })
      await flushMicrotasks()
      expect(balanceCalls).toBe(3)
    } finally {
      await env.dispose()
    }
  })

  it('clears private rows and ignores late responses on sign-out and survives delete failures', async () => {
    const delayed = Promise.withResolvers<Response>()
    let delayEntitlement = false
    const env = await setupService({
      now: () => iat * 1000,
      respond: async op => {
        if (op.name === 'getEntitlements') {
          if (delayEntitlement) return delayed.promise
          return jsonResponse({ token: await sign() })
        }
        return jsonResponse(sampleOverview)
      },
    })
    try {
      env.fake.signIn()
      await vi.waitFor(() => {
        expect(env.service.getState().balanceStale).toBe(false)
      })
      const rows = () => env.database.read(tx => tx.all('SELECT kind FROM cloud_cache'))
      expect(rows()).toHaveLength(2)

      delayEntitlement = true
      void env.service.refresh(new AbortController().signal)
      await flushMicrotasks()

      env.fake.signOut()
      await flushMicrotasks()
      delayed.resolve(jsonResponse({ token: await sign() }))
      await flushMicrotasks()
      expect(env.service.getState()).toEqual(entitlement.emptyEntitlements)
      expect(rows()).toEqual([])

      // Failed delete on sign-out surfaces HUA_ENTITLEMENT_CACHE_UNAVAILABLE and retries on next sign-in.
      delayEntitlement = false
      env.fake.signIn()
      await vi.waitFor(() => {
        expect(env.service.getState().state).toBe('valid')
      })
      env.database.transaction(tx => { tx.exec(`
        CREATE TRIGGER fail_del BEFORE DELETE ON cloud_cache BEGIN SELECT RAISE(ABORT, 'delete failed'); END
      `) })
      env.fake.signOut()
      await flushMicrotasks()
      expect(env.service.getState()).toMatchObject({ state: 'empty', error: 'HUA_ENTITLEMENT_CACHE_UNAVAILABLE' })

      env.database.transaction(tx => { tx.exec('DROP TRIGGER fail_del') })
      const nextIdentity = { ...identity, userId: uuidv7(), accountId: uuidv7() }
      env.fake.signIn(nextIdentity)
      await vi.waitFor(() => {
        expect(env.service.getState().state).toBe('invalid')
      })
      expect(rows()).toHaveLength(1)
      expect(rows()[0]).toEqual({ kind: 'balance' })
    } finally {
      await env.dispose()
    }
  })

  it('fires proactive refresh before exp and transitions state at exp and grace boundaries', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(iat * 1000)
    let entitlementCalls = 0
    const env = await setupService({
      now: () => Date.now(),
      refreshLeadMs: 60_000,
      respond: async op => {
        if (op.name === 'getEntitlements') {
          entitlementCalls += 1
          return jsonResponse({ token: await sign({ iat, exp, grace_until: grace }) })
        }
        return jsonResponse(sampleOverview)
      },
    })
    try {
      const watchAbort = new AbortController()
      const watched: entitlement.EntitlementView['state'][] = []
      const loop = (async () => {
        for await (const view of env.service.watch(watchAbort.signal)) watched.push(view.state)
      })()

      const waitForState = (predicate: (view: entitlement.EntitlementView) => boolean): Promise<entitlement.EntitlementView> =>
        new Promise(resolve => {
          const current = env.service.getState()
          if (predicate(current)) { resolve(current); return }
          const stop = env.ctx.on('hua/entitlement/changed', view => {
            if (predicate(view)) { stop(); resolve(view) }
          })
        })

      const initialValid = waitForState(view => view.state === 'valid' && !view.refreshing)
      env.fake.signIn()
      await initialValid
      expect(entitlementCalls).toBe(1)

      // Advance to proactive refresh point (exp - 60s).
      const refreshed = new Promise<void>(resolve => {
        const stop = env.ctx.on('hua/entitlement/changed', view => {
          if (entitlementCalls === 2 && !view.refreshing) { stop(); resolve() }
        })
      })
      await vi.advanceTimersByTimeAsync((exp - iat) * 1000 - 60_000)
      await refreshed
      expect(entitlementCalls).toBe(2)

      // Advance to exp boundary -> grace.
      const toGrace = waitForState(view => view.state === 'grace')
      await vi.advanceTimersByTimeAsync(60_000)
      await toGrace
      expect(env.service.allowsLocal('preview')).toBe(true)

      // Advance to grace_until boundary -> expired.
      const toExpired = waitForState(view => view.state === 'expired')
      await vi.advanceTimersByTimeAsync((grace - exp) * 1000)
      await toExpired
      expect(env.service.allowsLocal('preview')).toBe(false)

      expect(watched).toContain('valid')
      expect(watched).toContain('grace')
      expect(watched).toContain('expired')
      watchAbort.abort()
      await loop
    } finally {
      await env.dispose()
    }
  })

  it('honors Retry-After on 429 responses and cancels retries on dispose or offline', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(iat * 1000)
    let entitlementCalls = 0
    const env = await setupService({
      now: () => Date.now(),
      retryBackoffMs: 500,
      maxRetryBackoffMs: 5_000,
      respond: async op => {
        if (op.name === 'getEntitlements') {
          entitlementCalls += 1
          if (entitlementCalls === 1) {
            return jsonResponse(
              { code: 'HUA_AUTH_RATE_LIMITED', message: 'slow down', retryable: true },
              { status: 429, headers: { 'Retry-After': '2' } },
            )
          }
          return jsonResponse({ token: await sign() })
        }
        return jsonResponse(sampleOverview)
      },
    })
    try {
      const waitForEvent = (predicate: (view: entitlement.EntitlementView) => boolean): Promise<entitlement.EntitlementView> =>
        new Promise(resolve => {
          const current = env.service.getState()
          if (predicate(current)) { resolve(current); return }
          const stop = env.ctx.on('hua/entitlement/changed', view => {
            if (predicate(view)) { stop(); resolve(view) }
          })
        })

      const firstError = waitForEvent(view => view.error === 'HUA_AUTH_RATE_LIMITED' && !view.refreshing)
      env.fake.signIn()
      await firstError
      expect(entitlementCalls).toBe(1)

      await vi.advanceTimersByTimeAsync(1999)
      await flushMicrotasks()
      expect(entitlementCalls).toBe(1)

      const recovered = waitForEvent(view => view.state === 'valid' && view.error === null && !view.refreshing)
      await vi.advanceTimersByTimeAsync(1)
      await recovered
      expect(entitlementCalls).toBe(2)

      // A scheduled retry is cancelled when going offline before the Retry-After window expires.
      let failingAgain = false
      const offlineEnv = await setupService({
        now: () => Date.now(),
        retryBackoffMs: 500,
        maxRetryBackoffMs: 5_000,
        respond: async op => {
          if (op.name === 'getEntitlements') {
            if (!failingAgain) {
              failingAgain = true
              return new Response('busy', { status: 503, headers: { 'Retry-After': '3' } })
            }
            throw new Error('Retry should have been cancelled while offline')
          }
          return jsonResponse(sampleOverview)
        },
      })
      try {
        offlineEnv.fake.signIn()
        await new Promise<void>(resolve => {
          const stop = offlineEnv.ctx.on('hua/entitlement/changed', view => {
            if (view.error === 'HUA_ACCOUNT_UNAVAILABLE' && !view.refreshing) { stop(); resolve() }
          })
        })
        offlineEnv.fake.goOffline()
        await vi.advanceTimersByTimeAsync(5_000)
        await flushMicrotasks()
        expect(offlineEnv.calls.filter(name => name === 'getEntitlements')).toHaveLength(1)
      } finally {
        await offlineEnv.dispose()
      }
    } finally {
      await env.dispose()
    }
  })
})
