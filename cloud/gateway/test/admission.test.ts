import { describe, expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { createAuthFixture } from '../../api/test/auth-fixture.ts'
import { clientHeaders, device, signIn } from '../../api/test/auth-contract.ts'
import { GatewayClientDisconnectedError, GatewayHttpError } from '../src/admission/errors.ts'
import {
  assertFreshIdempotencyKey,
  authenticateRequest,
  authorizeCapability,
  createOnlineAuthenticator,
  requireOwnedRecord,
} from '../src/admission/identity.ts'
import { RedisAdmission, type AdmissionConfig, type RedisEvalClient } from '../src/admission/redis.ts'
import { hasRedis, withRedis, type LiveRedis } from './redis-fixture.ts'

const redisTest = it.skipIf(!hasRedis)

function createClock(initialMs = Date.parse('2026-12-23T12:00:00Z')) {
  let currentMs = initialMs
  const sleepers = new Set<{ wakeAt: number; resolve: () => void; reject: (err: Error) => void; cleanup: () => void }>()

  function advance(deltaMs: number) {
    currentMs += deltaMs
    for (const item of [...sleepers]) {
      if (item.wakeAt <= currentMs) {
        sleepers.delete(item)
        item.cleanup()
        item.resolve()
      }
    }
  }

  function sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(new GatewayClientDisconnectedError())
    return new Promise((resolve, reject) => {
      const entry = {
        wakeAt: currentMs + ms,
        resolve,
        reject,
        cleanup: () => signal?.removeEventListener('abort', onAbort),
      }
      const onAbort = () => {
        sleepers.delete(entry)
        entry.cleanup()
        reject(new GatewayClientDisconnectedError())
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      sleepers.add(entry)
    })
  }

  return {
    now: () => currentMs,
    advance,
    sleep,
    pendingWaiters: () => sleepers.size,
  }
}

function defaultConfig(
  keyPrefix: string,
  clock: ReturnType<typeof createClock>,
  overrides: Partial<AdmissionConfig> = {},
): AdmissionConfig {
  return {
    rateLimits: {
      account: { limit: 4, windowMs: 60_000 },
      device: { limit: 2, windowMs: 60_000 },
      ip: { limit: 3, windowMs: 60_000 },
    },
    globalConcurrency: 4,
    leaseTtlMs: 3_000,
    renewIntervalMs: 1_000,
    maxWaitMs: 500,
    pollIntervalMs: 50,
    maxWaiters: 8,
    unavailableRetryAfterSeconds: 7,
    keyPrefix,
    now: clock.now,
    sleep: clock.sleep,
    ...overrides,
  }
}

async function expectGatewayError(promise: Promise<unknown>, code: GatewayHttpError['code'], status: GatewayHttpError['status']) {
  let caught: unknown
  try {
    await promise
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(GatewayHttpError)
  const gwError = caught as GatewayHttpError
  expect(gwError.code).toBe(code)
  expect(gwError.status).toBe(status)
  return gwError
}

describe('Online identity and ownership checks', () => {
  it('verifies live CLD-API sessions, rejects forged or revoked devices and hides cross-account records', async () => {
    const authFixture = createAuthFixture()
    const tokens = await signIn(authFixture.app)
    const authenticate = createOnlineAuthenticator(authFixture.auth)

    const validHeaders = new Headers({
      ...clientHeaders,
      Authorization: `Bearer ${tokens.access_token}`,
    })
    const client = await authenticateRequest(validHeaders, authenticate)
    expect(client.deviceId).toBe(device.device_id)
    expect(client.platform).toBe('linux')

    // Forged device ID with another device's valid access token is rejected with 401.
    const forgedHeaders = new Headers(validHeaders)
    forgedHeaders.set('X-Hua-Device-Id', uuidv7())
    await expectGatewayError(authenticateRequest(forgedHeaders, authenticate), 'HUA_GW_AUTH_REQUIRED', 401)

    // Invalid platform or missing client version fails with 400 after authenticating identity.
    const badPlatform = new Headers(validHeaders)
    badPlatform.set('X-Client-Platform', 'android')
    await expectGatewayError(authenticateRequest(badPlatform, authenticate), 'HUA_GW_INVALID_REQUEST', 400)

    // Cross-account and missing records produce identical 404 responses with no leaked details.
    const owned = { id: uuidv7(), accountId: client.accountId, secret: 'sensitive' }
    expect(requireOwnedRecord(owned, client.accountId)).toBe(owned)
    const missingErr = await expectGatewayError(
      Promise.try(() => requireOwnedRecord(undefined, client.accountId)),
      'HUA_GW_NOT_FOUND',
      404,
    )
    const crossAccountErr = await expectGatewayError(
      Promise.try(() => requireOwnedRecord(owned, uuidv7())),
      'HUA_GW_NOT_FOUND',
      404,
    )
    expect(await crossAccountErr.toResponse().json()).toEqual(await missingErr.toResponse().json())
    expect(JSON.stringify(await crossAccountErr.toResponse().json())).not.toContain(client.accountId)

    // Revoking the refresh session immediately invalidates online gateway access before JWT expiry.
    await authFixture.auth.revokeRefreshToken(tokens.refresh_token)
    await expectGatewayError(authenticateRequest(validHeaders, authenticate), 'HUA_GW_AUTH_REQUIRED', 401)
  })

  it('validates capability authorization and first-admission UUIDv7 freshness windows', async () => {
    const accountId = uuidv7()
    const decision = await authorizeCapability(
      async () => ({ models: ['chat-pro'], tier: 'studio', concurrency: 4, priority: 2, entitlementVersion: 3n }),
      accountId,
      'llm',
      'chat-pro',
    )
    expect(decision).toMatchObject({ tier: 'studio', concurrency: 4, priority: 2, entitlementVersion: 3n })

    await expectGatewayError(
      authorizeCapability(
        async () => ({ models: ['other-model'], tier: 'pro', concurrency: 2, priority: 1, entitlementVersion: 1n }),
        accountId,
        'llm',
        'chat-pro',
      ),
      'HUA_GW_NOT_ENTITLED',
      403,
    )
    await expectGatewayError(
      authorizeCapability(
        async () => ({ models: ['chat-pro'], tier: 'free', concurrency: 0, priority: 0, entitlementVersion: 1n }),
        accountId,
        'llm',
        'chat-pro',
      ),
      'HUA_GW_NOT_ENTITLED',
      403,
    )
    const outage = await expectGatewayError(
      authorizeCapability(async () => { throw new Error('db connection timeout') }, accountId, 'llm', 'chat-pro', 9),
      'HUA_GW_ADMISSION_UNAVAILABLE',
      503,
    )
    expect(outage.retryable).toBe(true)
    expect(outage.toResponse().headers.get('Retry-After')).toBe('9')

    const nowMs = Date.parse('2026-12-23T12:00:00Z')
    assertFreshIdempotencyKey(uuidv7(nowMs), nowMs, 60_000)
    assertFreshIdempotencyKey(uuidv7(nowMs - 59_999), nowMs, 60_000)
    expect(() => assertFreshIdempotencyKey(uuidv7(nowMs - 60_000), nowMs, 60_000)).toThrow(GatewayHttpError)
    expect(() => assertFreshIdempotencyKey(uuidv7(nowMs + 1), nowMs, 60_000)).toThrow(GatewayHttpError)
  })
})

describe('Redis admission rate limits, priority concurrency, renewal, and disconnect release', () => {
  it('validates configuration invariants and fails closed with 503 when Redis is unavailable', async () => {
    const clock = createClock()
    const brokenClient: RedisEvalClient = {
      async eval() {
        throw new Error('ECONNREFUSED redis://secret-host:6379')
      },
    }
    expect(() => new RedisAdmission(brokenClient, defaultConfig('bad{prefix}', clock))).toThrow(RangeError)
    expect(() => new RedisAdmission(brokenClient, defaultConfig('gw', clock, { leaseTtlMs: 100, renewIntervalMs: 100 }))).toThrow(RangeError)

    const admission = new RedisAdmission(brokenClient, defaultConfig('gw', clock))
    const err = await expectGatewayError(
      admission.checkRateLimit({ accountId: uuidv7(), deviceId: uuidv7(), ip: '198.51.100.7' }),
      'HUA_GW_ADMISSION_UNAVAILABLE',
      503,
    )
    expect(err.retryable).toBe(true)
    expect(err.toResponse().headers.get('Retry-After')).toBe('7')
    expect(JSON.stringify(await err.toResponse().json())).not.toContain('secret-host')

    const slotErr = await expectGatewayError(
      admission.acquireSlot({ accountId: uuidv7(), concurrency: 2, priority: 1 }),
      'HUA_GW_ADMISSION_UNAVAILABLE',
      503,
    )
    expect(slotErr.retryable).toBe(true)
  })

  redisTest('enforces atomic account, device, and hashed-IP rate limits without burning sibling quotas', () => withRedis(async (redis: LiveRedis, prefix) => {
    const clock = createClock()
    const admission = new RedisAdmission(redis, defaultConfig(prefix, clock, {
      rateLimits: {
        account: { limit: 3, windowMs: 60_000 },
        device: { limit: 2, windowMs: 60_000 },
        ip: { limit: 4, windowMs: 60_000 },
      },
    }))
    const accountA = uuidv7()
    const accountB = uuidv7()
    const device1 = uuidv7()
    const device2 = uuidv7()
    const rawIp = '203.0.113.42'

    await admission.checkRateLimit({ accountId: accountA, deviceId: device1, ip: rawIp })
    await admission.checkRateLimit({ accountId: accountA, deviceId: device1, ip: rawIp })

    // Device 1 is now at 2/2; rejecting Device 1 must NOT consume Account A's 3rd slot or IP's 3rd slot.
    clock.advance(15_000)
    const devLimited = await expectGatewayError(
      admission.checkRateLimit({ accountId: accountA, deviceId: device1, ip: rawIp }),
      'HUA_GW_RATE_LIMITED',
      429,
    )
    expect(devLimited.retryable).toBe(true)
    expect(devLimited.toResponse().headers.get('Retry-After')).toBe('45')

    // Device 2 on Account A can still use Account A's 3rd slot!
    await admission.checkRateLimit({ accountId: accountA, deviceId: device2, ip: rawIp })

    // Now Account A is at 3/3 even on Device 2 and a fresh IP.
    await expectGatewayError(
      admission.checkRateLimit({ accountId: accountA, deviceId: device2, ip: '203.0.113.99' }),
      'HUA_GW_RATE_LIMITED',
      429,
    )

    // Account B on the original IP uses the 4th IP slot, then hits the IP limit (4/4).
    await admission.checkRateLimit({ accountId: accountB, deviceId: uuidv7(), ip: rawIp })
    await expectGatewayError(
      admission.checkRateLimit({ accountId: accountB, deviceId: uuidv7(), ip: rawIp }),
      'HUA_GW_RATE_LIMITED',
      429,
    )
    // Account B on a different IP still succeeds.
    await admission.checkRateLimit({ accountId: accountB, deviceId: uuidv7(), ip: '198.51.100.88' })

    // Raw client IPs are never stored in Redis keys or values.
    const keys = await redis.keys(`{${prefix}}*`)
    expect(keys.length).toBeGreaterThan(0)
    const dump = await Promise.all(keys.map(async key => `${key}=${await redis.dumpKey(key)}`))
    expect(dump.join('\n')).not.toContain(rawIp)

    // Advancing past the 60s window restores Device 1 and Account A.
    clock.advance(45_000)
    await admission.checkRateLimit({ accountId: accountA, deviceId: device1, ip: rawIp })
  }))

  redisTest('admits higher-priority accounts first, preserves FIFO within equal priority, and avoids head-of-line blocking', () => withRedis(async (redis, prefix) => {
    const clock = createClock()
    const admission = new RedisAdmission(redis, defaultConfig(prefix, clock, {
      globalConcurrency: 2,
      leaseTtlMs: 5_000,
      maxWaitMs: 1_000,
      pollIntervalMs: 50,
      maxWaiters: 4,
    }))

    const holder1 = await admission.acquireSlot({ accountId: uuidv7(), concurrency: 2, priority: 1 })
    const vipAccount = uuidv7()
    const holderVip = await admission.acquireSlot({ accountId: vipAccount, concurrency: 1, priority: 10 })

    // Pool is now 2/2 full (holder1 + holderVip). Queue normal1 (prio 1), normal2 (prio 1), then studioVip (prio 5).
    const order: string[] = []
    const normal1 = admission.acquireSlot({ accountId: uuidv7(), concurrency: 2, priority: 1 })
      .then(lease => { order.push('normal1'); return lease })
    await Bun.sleep(5)
    const normal2 = admission.acquireSlot({ accountId: uuidv7(), concurrency: 2, priority: 1 })
      .then(lease => { order.push('normal2'); return lease })
    await Bun.sleep(5)
    const studioVip = admission.acquireSlot({ accountId: uuidv7(), concurrency: 2, priority: 5 })
      .then(lease => { order.push('studioVip'); return lease })
    await Bun.sleep(10)
    expect(clock.pendingWaiters()).toBe(3)

    // Release 1 pool slot: even though normal1 and normal2 queued earlier and wake at the same tick, studioVip wins!
    await holder1.release()
    clock.advance(50)
    const vipLease = await studioVip
    expect(order).toEqual(['studioVip'])

    // Release vipLease: between normal1 and normal2 (both priority 1), normal1 wins by FIFO!
    await vipLease.release()
    clock.advance(50)
    const normal1Lease = await normal1
    expect(order).toEqual(['studioVip', 'normal1'])

    await normal1Lease.release()
    clock.advance(50)
    const normal2Lease = await normal2
    expect(order).toEqual(['studioVip', 'normal1', 'normal2'])

    // Head-of-line check: holderVip has concurrency=1 and already holds 1 slot.
    // Release normal2Lease so pool has 1 free slot (1/2 active). Queue a 2nd request on vipAccount (prio 10, capped at 1/1).
    await normal2Lease.release()
    const cappedVipSecond = admission.acquireSlot({ accountId: vipAccount, concurrency: 1, priority: 10 })
    await Bun.sleep(10)
    expect(clock.pendingWaiters()).toBe(1)

    // A priority-1 account with free account capacity must immediately acquire the free pool slot without being blocked!
    const unblockedNormal = await admission.acquireSlot({ accountId: uuidv7(), concurrency: 1, priority: 1 })
    await unblockedNormal.release()

    // Once holderVip finishes, cappedVipSecond acquires vipAccount's slot.
    await holderVip.release()
    clock.advance(50)
    const secondVipLease = await cappedVipSecond
    await secondVipLease.release()
  }))

  redisTest('enforces per-account concurrency caps, bounded wait timeout, queue capacity, renewal, and disconnect/crash release', () => withRedis(async (redis: LiveRedis, prefix) => {
    const clock = createClock()
    const admission = new RedisAdmission(redis, defaultConfig(prefix, clock, {
      globalConcurrency: 10,
      leaseTtlMs: 1_000,
      renewIntervalMs: 25,
      maxWaitMs: 200,
      pollIntervalMs: 50,
      maxWaiters: 1,
    }))
    const accountId = uuidv7()

    // Acquire the account's single concurrency=1 slot and renew it past its initial 1,000ms TTL.
    const first = await admission.acquireSlot({ accountId, concurrency: 1, priority: 1 })
    clock.advance(700)
    expect(await first.renew(1_000)).toBe(true)
    clock.advance(500) // t = 1,200ms (> original 1,000ms TTL, < renewed 1,700ms expiry)

    // A competing call still sees the renewed slot and times out after maxWaitMs=200ms.
    const pendingTimeout = expectGatewayError(
      admission.acquireSlot({ accountId, concurrency: 1, priority: 1 }),
      'HUA_GW_RATE_LIMITED',
      429,
    )
    for (let step = 0; step < 5; step++) {
      await Bun.sleep(5)
      clock.advance(50)
    }
    const timeoutErr = await pendingTimeout
    expect(timeoutErr.retryable).toBe(true)
    expect(Number(timeoutErr.toResponse().headers.get('Retry-After'))).toBeGreaterThanOrEqual(1)

    // Simulate process crash: stop renewing and never call first.release(). At t >= 1,700ms Redis reclaims the lease!
    clock.advance(300) // t = 1,750ms > 1,700ms
    expect(await first.renew(1_000)).toBe(false)
    const recovered = await admission.acquireSlot({ accountId, concurrency: 1, priority: 1 })
    // Stale first lease cannot release or renew over recovered holder.
    expect(await first.renew(1_000)).toBe(false)
    expect(await first.release()).toBe(false)

    // Queue depth cap (maxWaiters=1): first waiter queues, second waiter overflows immediately with 429.
    const abortWaiter = new AbortController()
    const queuedWaiter = admission.acquireSlot({ accountId, concurrency: 1, priority: 5, signal: abortWaiter.signal })
      .then(() => null, (err: unknown) => err)
    await Bun.sleep(10)
    await expectGatewayError(
      admission.acquireSlot({ accountId, concurrency: 1, priority: 1 }),
      'HUA_GW_RATE_LIMITED',
      429,
    )

    // Client disconnect while queued removes the wait ticket immediately so another waiter can enter the queue.
    abortWaiter.abort()
    expect(await queuedWaiter).toBeInstanceOf(GatewayClientDisconnectedError)
    await Bun.sleep(10)

    const nextWaiter = admission.acquireSlot({ accountId, concurrency: 1, priority: 1 })
    await Bun.sleep(10)
    await recovered.release()
    clock.advance(50)
    const streamLease = await nextWaiter

    // SSE stream disconnect: aborting the client signal immediately releases the Redis slot before leaseTtlMs.
    const streamAbort = new AbortController()
    const encoder = new TextEncoder()
    const rawStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"ok":true}\n\n'))
      },
    })
    const bound = streamLease.bindStream(rawStream, streamAbort.signal)
    const reader = bound.getReader()
    const firstChunk = await reader.read()
    expect(firstChunk.done).toBe(false)

    streamAbort.abort()
    await Bun.sleep(15)

    // Slot is immediately available without advancing clock to leaseTtlMs!
    const afterDisconnect = await admission.acquireSlot({ accountId, concurrency: 1, priority: 1 })
    await afterDisconnect.release()

    // Redis retains no active slots, task payloads, or ledger state after release.
    const remainingKeys = await redis.keys(`{${prefix}}:slot:*`)
    expect(remainingKeys).toEqual([])
  }))
})
