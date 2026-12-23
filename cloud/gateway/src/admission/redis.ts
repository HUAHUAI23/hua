import { createHash } from 'node:crypto'
import { uuidv7 } from '@hua/ids'
import { GatewayClientDisconnectedError, GatewayHttpError } from './errors.ts'

/** Minimal Redis script executor compatible with `node-redis` v5 clients. */
export interface RedisEvalClient {
  eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>
}

/** Fixed-window request quota for one rate-limit dimension. */
export interface RateLimitRule {
  readonly limit: number
  readonly windowMs: number
}

/** Validated deployment configuration for Redis rate limiting and concurrency admission. */
export interface AdmissionConfig {
  readonly rateLimits: {
    readonly account: RateLimitRule
    readonly device: RateLimitRule
    readonly ip: RateLimitRule
  }
  readonly globalConcurrency: number
  readonly leaseTtlMs: number
  readonly renewIntervalMs?: number
  readonly maxWaitMs: number
  readonly pollIntervalMs: number
  readonly maxWaiters: number
  readonly unavailableRetryAfterSeconds?: number
  readonly keyPrefix?: string
  readonly now?: () => number
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
}

/** Active concurrency slot backed by an expiring Redis lease. */
export interface AdmissionLease {
  readonly id: string
  readonly accountId: string
  readonly expiresAtMs: number
  readonly detached: boolean
  /** Extend the active Redis lease; returns false once expired or released. */
  renew(ttlMs?: number): Promise<boolean>
  /** Immediately free the concurrency slot in Redis; returns true only on first removal. */
  release(): Promise<boolean>
  /** Retain lease ownership beyond the immediate HTTP handler scope. */
  detach(): void
  /** Renew the lease periodically while streaming and release on close, error, cancel, or abort. */
  bindStream(stream: ReadableStream<Uint8Array>, signal?: AbortSignal): ReadableStream<Uint8Array>
}

/** Input required to acquire a priority-ordered concurrency slot. */
export interface SlotRequest {
  readonly accountId: string
  readonly concurrency: number
  readonly priority: number
  readonly signal?: AbortSignal
}

/** Input required to check rate limits and acquire a concurrency slot for a new call. */
export interface AdmissionRequest extends SlotRequest {
  readonly deviceId: string
  readonly ip: string | undefined
}

const RATE_LIMIT_LUA = `
local nowMs = tonumber(ARGV[1])
local limits = { tonumber(ARGV[2]), tonumber(ARGV[4]), tonumber(ARGV[6]) }
local windows = { tonumber(ARGV[3]), tonumber(ARGV[5]), tonumber(ARGV[7]) }
local counts = {}
local resets = {}
local denied = false
local maxRetryMs = 0

for i = 1, 3 do
  local vals = redis.call('HMGET', KEYS[i], 'count', 'reset')
  local count = tonumber(vals[1])
  local reset = tonumber(vals[2])
  if not count or not reset or reset <= nowMs then
    count = 0
    reset = nowMs + windows[i]
  end
  counts[i] = count
  resets[i] = reset
  if count >= limits[i] then
    denied = true
    local waitMs = reset - nowMs
    if waitMs > maxRetryMs then
      maxRetryMs = waitMs
    end
  end
end

if denied then
  local retrySeconds = math.ceil(maxRetryMs / 1000)
  if retrySeconds < 1 then retrySeconds = 1 end
  return { 0, retrySeconds }
end

for i = 1, 3 do
  local nextCount = counts[i] + 1
  local ttlMs = resets[i] - nowMs
  if ttlMs < 1 then ttlMs = 1 end
  redis.call('HSET', KEYS[i], 'count', nextCount, 'reset', resets[i])
  redis.call('PEXPIRE', KEYS[i], ttlMs)
end

return { 1, 0 }
`

const ACQUIRE_OR_WAIT_LUA = `
local poolKey = KEYS[1]
local waitExpKey = KEYS[2]
local waitMetaKey = KEYS[3]
local waitSeqKey = KEYS[4]

local nowMs = tonumber(ARGV[1])
local accountId = ARGV[2]
local acctLimit = tonumber(ARGV[3])
local poolLimit = tonumber(ARGV[4])
local priority = tonumber(ARGV[5])
local leaseId = ARGV[6]
local leaseTtlMs = tonumber(ARGV[7])
local ticketId = ARGV[8]
local waiterTtlMs = tonumber(ARGV[9])
local maxWaiters = tonumber(ARGV[10])
local allowEnqueue = tonumber(ARGV[11])

redis.call('ZREMRANGEBYSCORE', poolKey, '-inf', nowMs)

local expiredTickets = redis.call('ZRANGEBYSCORE', waitExpKey, '-inf', nowMs)
for i = 1, #expiredTickets do
  local expired = expiredTickets[i]
  redis.call('ZREM', waitExpKey, expired)
  redis.call('HDEL', waitMetaKey, expired)
end

local activeMembers = redis.call('ZRANGE', poolKey, 0, -1, 'WITHSCORES')
local poolActive = 0
local activeByAcct = {}
local earliestAcctExp = nil
local earliestPoolExp = nil

for i = 1, #activeMembers, 2 do
  local member = activeMembers[i]
  local exp = tonumber(activeMembers[i + 1])
  poolActive = poolActive + 1
  if not earliestPoolExp or exp < earliestPoolExp then
    earliestPoolExp = exp
  end
  local sep = string.find(member, ':', 1, true)
  if sep then
    local acct = string.sub(member, 1, sep - 1)
    activeByAcct[acct] = (activeByAcct[acct] or 0) + 1
    if acct == accountId and (not earliestAcctExp or exp < earliestAcctExp) then
      earliestAcctExp = exp
    end
  end
end

local existingVal = redis.call('HGET', waitMetaKey, ticketId)
local myPrio = priority
local mySeq = math.huge
if existingVal then
  local _, _, prioStr, seqStr = string.match(existingVal, '^([^\t]+)\t([^\t]+)\t([^\t]+)\t([^\t]+)$')
  if prioStr and seqStr then
    myPrio = tonumber(prioStr)
    mySeq = tonumber(seqStr)
  end
end

local rawWaiters = redis.call('HGETALL', waitMetaKey)
local remByAcct = {}
local reservedPool = 0
local liveWaiterCount = 0

for i = 1, #rawWaiters, 2 do
  local wTicket = rawWaiters[i]
  local wVal = rawWaiters[i + 1]
  local wExp = tonumber(redis.call('ZSCORE', waitExpKey, wTicket))
  if not wExp or wExp <= nowMs then
    redis.call('ZREM', waitExpKey, wTicket)
    redis.call('HDEL', waitMetaKey, wTicket)
  else
    liveWaiterCount = liveWaiterCount + 1
    if wTicket ~= ticketId then
      local wAcct, wLimitStr, wPrioStr, wSeqStr = string.match(wVal, '^([^\t]+)\t([^\t]+)\t([^\t]+)\t([^\t]+)$')
      if wAcct and wLimitStr and wPrioStr and wSeqStr then
        local wLimit = tonumber(wLimitStr)
        local wPrio = tonumber(wPrioStr)
        local wSeq = tonumber(wSeqStr)
        if wPrio > myPrio or (wPrio == myPrio and wSeq < mySeq) then
          local rem = remByAcct[wAcct]
          if rem == nil then
            rem = wLimit - (activeByAcct[wAcct] or 0)
            if rem < 0 then rem = 0 end
          end
          if rem > 0 then
            remByAcct[wAcct] = rem - 1
            reservedPool = reservedPool + 1
          else
            remByAcct[wAcct] = 0
          end
        end
      end
    end
  end
end

local myRem = remByAcct[accountId]
if myRem == nil then
  myRem = acctLimit - (activeByAcct[accountId] or 0)
  if myRem < 0 then myRem = 0 end
end

local function refreshWaitTtl()
  local wTail = redis.call('ZRANGE', waitExpKey, -1, -1, 'WITHSCORES')
  if #wTail == 2 then
    local wTtl = math.ceil(tonumber(wTail[2]) - nowMs)
    if wTtl < 1 then wTtl = 1 end
    redis.call('PEXPIRE', waitExpKey, wTtl)
    redis.call('PEXPIRE', waitMetaKey, wTtl)
    local seqTtl = wTtl
    if seqTtl < 60000 then seqTtl = 60000 end
    redis.call('PEXPIRE', waitSeqKey, seqTtl)
  end
end

if myRem > 0 and (poolActive + reservedPool < poolLimit) then
  if existingVal then
    redis.call('ZREM', waitExpKey, ticketId)
    redis.call('HDEL', waitMetaKey, ticketId)
    refreshWaitTtl()
  end
  local expiresAt = nowMs + leaseTtlMs
  local member = accountId .. ':' .. leaseId
  redis.call('ZADD', poolKey, expiresAt, member)
  local tail = redis.call('ZRANGE', poolKey, -1, -1, 'WITHSCORES')
  if #tail == 2 then
    local ttl = math.ceil(tonumber(tail[2]) - nowMs)
    if ttl < 1 then ttl = 1 end
    redis.call('PEXPIRE', poolKey, ttl)
  end
  return { 1, expiresAt }
end

local targetExp = earliestAcctExp
if (activeByAcct[accountId] or 0) < acctLimit and earliestPoolExp then
  targetExp = earliestPoolExp
end
local retrySeconds = 1
if targetExp and targetExp > nowMs then
  retrySeconds = math.ceil((targetExp - nowMs) / 1000)
  if retrySeconds < 1 then retrySeconds = 1 end
end

if allowEnqueue == 0 then
  if existingVal then
    redis.call('ZREM', waitExpKey, ticketId)
    redis.call('HDEL', waitMetaKey, ticketId)
    refreshWaitTtl()
  end
  return { 0, retrySeconds }
end

if existingVal then
  redis.call('ZADD', waitExpKey, nowMs + waiterTtlMs, ticketId)
  refreshWaitTtl()
  return { 2, retrySeconds }
end

if liveWaiterCount >= maxWaiters then
  return { 0, retrySeconds }
end

local seq = redis.call('INCR', waitSeqKey)
local encoded = accountId .. '\t' .. tostring(acctLimit) .. '\t' .. tostring(priority) .. '\t' .. tostring(seq)
redis.call('HSET', waitMetaKey, ticketId, encoded)
redis.call('ZADD', waitExpKey, nowMs + waiterTtlMs, ticketId)
refreshWaitTtl()
return { 2, retrySeconds }
`

const RENEW_SLOT_LUA = `
local poolKey = KEYS[1]
local nowMs = tonumber(ARGV[1])
local member = ARGV[2]
local leaseTtlMs = tonumber(ARGV[3])

local current = tonumber(redis.call('ZSCORE', poolKey, member))
if not current or current <= nowMs then
  if current then
    redis.call('ZREM', poolKey, member)
  end
  return { 0, 0 }
end

local nextExp = nowMs + leaseTtlMs
if current > nextExp then
  nextExp = current
end
redis.call('ZADD', poolKey, nextExp, member)
local tail = redis.call('ZRANGE', poolKey, -1, -1, 'WITHSCORES')
if #tail == 2 then
  local ttl = math.ceil(tonumber(tail[2]) - nowMs)
  if ttl < 1 then ttl = 1 end
  redis.call('PEXPIRE', poolKey, ttl)
end
return { 1, nextExp }
`

const RELEASE_SLOT_LUA = `
return redis.call('ZREM', KEYS[1], ARGV[1])
`

const CANCEL_WAIT_LUA = `
redis.call('ZREM', KEYS[1], ARGV[1])
return redis.call('HDEL', KEYS[2], ARGV[1])
`

function assertPositiveInt(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive safe integer`)
  }
}

function assertNonNegativeInt(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer`)
  }
}

function validateRule(rule: RateLimitRule, label: string): void {
  assertPositiveInt(rule.limit, `${label}.limit`)
  assertPositiveInt(rule.windowMs, `${label}.windowMs`)
}

function hashIp(ip: string): string {
  return createHash('sha256').update(ip).digest('hex')
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new GatewayClientDisconnectedError())
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(new GatewayClientDisconnectedError())
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    timer.unref?.()
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function parseTuple(result: unknown, expectedLength: number): number[] {
  if (!Array.isArray(result) || result.length !== expectedLength) {
    throw new Error('Unexpected Redis admission reply')
  }
  return result.map(item => {
    const num = Number(item)
    if (!Number.isSafeInteger(num)) throw new Error('Invalid Redis admission counter')
    return num
  })
}

/**
 * Redis-backed gateway admission controller enforcing account/device/IP rate limits
 * and priority-ordered concurrency leases without persisting task or ledger records in Redis.
 */
export class RedisAdmission {
  readonly #client: RedisEvalClient
  readonly #rateLimits: AdmissionConfig['rateLimits']
  readonly #globalConcurrency: number
  readonly #leaseTtlMs: number
  readonly #renewIntervalMs: number
  readonly #maxWaitMs: number
  readonly #pollIntervalMs: number
  readonly #maxWaiters: number
  readonly #unavailableRetryAfterSeconds: number
  readonly #tag: string
  readonly #now: () => number
  readonly #sleep: (ms: number, signal?: AbortSignal) => Promise<void>

  constructor(client: RedisEvalClient, config: AdmissionConfig) {
    validateRule(config.rateLimits.account, 'rateLimits.account')
    validateRule(config.rateLimits.device, 'rateLimits.device')
    validateRule(config.rateLimits.ip, 'rateLimits.ip')
    assertPositiveInt(config.globalConcurrency, 'globalConcurrency')
    assertPositiveInt(config.leaseTtlMs, 'leaseTtlMs')
    assertNonNegativeInt(config.maxWaitMs, 'maxWaitMs')
    assertPositiveInt(config.pollIntervalMs, 'pollIntervalMs')
    assertNonNegativeInt(config.maxWaiters, 'maxWaiters')

    const renewIntervalMs = config.renewIntervalMs ?? Math.max(1, Math.floor(config.leaseTtlMs / 3))
    assertPositiveInt(renewIntervalMs, 'renewIntervalMs')
    if (config.leaseTtlMs > 1 && renewIntervalMs >= config.leaseTtlMs) {
      throw new RangeError('renewIntervalMs must be smaller than leaseTtlMs')
    }

    const unavailableRetry = config.unavailableRetryAfterSeconds ?? 5
    assertPositiveInt(unavailableRetry, 'unavailableRetryAfterSeconds')

    const prefix = (config.keyPrefix ?? 'hua:gw').trim()
    if (!prefix || prefix.includes('{') || prefix.includes('}')) {
      throw new RangeError('keyPrefix must be a non-empty string without Redis hash-tag braces')
    }

    this.#client = client
    this.#rateLimits = config.rateLimits
    this.#globalConcurrency = config.globalConcurrency
    this.#leaseTtlMs = config.leaseTtlMs
    this.#renewIntervalMs = renewIntervalMs
    this.#maxWaitMs = config.maxWaitMs
    this.#pollIntervalMs = config.pollIntervalMs
    this.#maxWaiters = config.maxWaiters
    this.#unavailableRetryAfterSeconds = unavailableRetry
    this.#tag = `{${prefix}}`
    this.#now = config.now ?? (() => Date.now())
    this.#sleep = config.sleep ?? defaultSleep
  }

  get #poolKey(): string { return `${this.#tag}:slot:pool` }
  get #waitExpKey(): string { return `${this.#tag}:wait:exp` }
  get #waitMetaKey(): string { return `${this.#tag}:wait:meta` }
  get #waitSeqKey(): string { return `${this.#tag}:wait:seq` }

  #unavailable(): GatewayHttpError {
    return new GatewayHttpError('HUA_GW_ADMISSION_UNAVAILABLE', 'Gateway admission is temporarily unavailable', {
      retryable: true,
      retryAfterSeconds: this.#unavailableRetryAfterSeconds,
    })
  }

  async #eval(script: string, keys: string[], args: string[]): Promise<unknown> {
    try {
      return await this.#client.eval(script, { keys, arguments: args })
    } catch {
      throw this.#unavailable()
    }
  }

  /**
   * Atomically check and consume per-account, per-device, and hashed per-IP rate limits.
   * @param input - Authenticated account, device, and client IP address.
   */
  async checkRateLimit(input: { readonly accountId: string; readonly deviceId: string; readonly ip: string | undefined }): Promise<void> {
    const normalizedIp = input.ip?.trim()
    if (!normalizedIp) throw this.#unavailable()
    if (!input.accountId.trim() || !input.deviceId.trim() || input.accountId.includes(':')) {
      throw new GatewayHttpError('HUA_GW_INVALID_REQUEST', 'Invalid admission identity')
    }
    const nowMs = this.#now()
    const keys = [
      `${this.#tag}:rl:acct:${input.accountId}`,
      `${this.#tag}:rl:dev:${input.deviceId}`,
      `${this.#tag}:rl:ip:${hashIp(normalizedIp)}`,
    ]
    const args = [
      String(nowMs),
      String(this.#rateLimits.account.limit),
      String(this.#rateLimits.account.windowMs),
      String(this.#rateLimits.device.limit),
      String(this.#rateLimits.device.windowMs),
      String(this.#rateLimits.ip.limit),
      String(this.#rateLimits.ip.windowMs),
    ]
    const [allowed, retryAfterSeconds] = parseTuple(await this.#eval(RATE_LIMIT_LUA, keys, args), 2)
    if (allowed !== 1) {
      throw new GatewayHttpError('HUA_GW_RATE_LIMITED', 'Too many requests', {
        retryable: true,
        retryAfterSeconds: Math.max(1, retryAfterSeconds ?? 1),
      })
    }
  }

  /**
   * Acquire a priority-ordered concurrency slot lease in Redis with bounded waiting.
   * @param request - Account ID, entitled concurrency cap, priority, and optional abort signal.
   * @returns Active lease supporting monotonic renewal, explicit release, and SSE stream binding.
   */
  async acquireSlot(request: SlotRequest): Promise<AdmissionLease> {
    if (!request.accountId.trim() || request.accountId.includes(':')) {
      throw new GatewayHttpError('HUA_GW_INVALID_REQUEST', 'Invalid account ID for admission')
    }
    if (!Number.isSafeInteger(request.concurrency) || request.concurrency < 1) {
      throw new GatewayHttpError('HUA_GW_NOT_ENTITLED', 'The account has no concurrency quota')
    }
    if (!Number.isSafeInteger(request.priority)) {
      throw new RangeError('priority must be a safe integer')
    }
    if (request.signal?.aborted) {
      throw new GatewayClientDisconnectedError()
    }

    const startedAt = this.#now()
    const deadlineMs = startedAt + this.#maxWaitMs
    const leaseId = uuidv7(startedAt)
    const ticketId = uuidv7(startedAt)
    const waiterTtlMs = Math.max(this.#pollIntervalMs * 3, Math.min(this.#leaseTtlMs, Math.max(1, this.#maxWaitMs)))
    const keys = [this.#poolKey, this.#waitExpKey, this.#waitMetaKey, this.#waitSeqKey]
    let enqueued = false

    try {
      while (true) {
        if (request.signal?.aborted) {
          throw new GatewayClientDisconnectedError()
        }
        const nowMs = this.#now()
        const remainingWaitMs = deadlineMs - nowMs
        const canEnqueue = remainingWaitMs > 0 && this.#maxWaiters > 0
        const raw = await this.#eval(ACQUIRE_OR_WAIT_LUA, keys, [
          String(nowMs),
          request.accountId,
          String(request.concurrency),
          String(this.#globalConcurrency),
          String(request.priority),
          leaseId,
          String(this.#leaseTtlMs),
          ticketId,
          String(waiterTtlMs),
          String(this.#maxWaiters),
          canEnqueue ? '1' : '0',
        ])
        const [state, value] = parseTuple(raw, 2)

        if (state === 1) {
          enqueued = false
          const lease = this.#createLease(request.accountId, leaseId, value!)
          if (request.signal?.aborted) {
            await lease.release().catch((releaseErr: unknown) => { void releaseErr })
            throw new GatewayClientDisconnectedError()
          }
          return lease
        }

        if (state === 0 || remainingWaitMs <= 0) {
          enqueued = false
          throw new GatewayHttpError('HUA_GW_RATE_LIMITED', 'Concurrency limit reached', {
            retryable: true,
            retryAfterSeconds: Math.max(1, value ?? 1),
          })
        }

        enqueued = true
        await this.#sleep(Math.min(this.#pollIntervalMs, remainingWaitMs), request.signal)
      }
    } finally {
      if (enqueued) {
        await this.#cancelWait(ticketId).catch((cancelErr: unknown) => { void cancelErr })
      }
    }
  }

  /**
   * Run `fn` under an acquired lease with periodic renewal and automatic release unless detached.
   * @param lease - Acquired concurrency lease.
   * @param fn - Asynchronous work to execute while holding the lease.
   * @param signal - Optional client abort signal.
   * @returns Result returned by `fn`.
   */
  async runWithLease<T>(lease: AdmissionLease, fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const timer = setInterval(() => {
      void lease.renew().catch((renewErr: unknown) => { void renewErr })
    }, this.#renewIntervalMs)
    timer.unref?.()
    const onAbort = () => {
      clearInterval(timer)
      if (!lease.detached) {
        void lease.release().catch((releaseErr: unknown) => { void releaseErr })
      }
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      return await fn()
    } finally {
      clearInterval(timer)
      signal?.removeEventListener('abort', onAbort)
      if (!lease.detached) {
        await lease.release().catch((releaseErr: unknown) => { void releaseErr })
      }
    }
  }

  async #cancelWait(ticketId: string): Promise<void> {
    await this.#eval(CANCEL_WAIT_LUA, [this.#waitExpKey, this.#waitMetaKey], [ticketId])
  }

  #createLease(accountId: string, leaseId: string, initialExpiresAtMs: number): AdmissionLease {
    const member = `${accountId}:${leaseId}`
    let expiresAtMs = initialExpiresAtMs
    let released = false
    let detached = false

    const lease: AdmissionLease = {
      id: leaseId,
      accountId,
      get expiresAtMs() { return expiresAtMs },
      get detached() { return detached },
      detach: () => {
        detached = true
      },
      renew: async (ttlMs = this.#leaseTtlMs) => {
        assertPositiveInt(ttlMs, 'ttlMs')
        if (released) return false
        const [ok, nextExp] = parseTuple(
          await this.#eval(RENEW_SLOT_LUA, [this.#poolKey], [String(this.#now()), member, String(ttlMs)]),
          2,
        )
        if (ok !== 1) return false
        expiresAtMs = nextExp!
        return true
      },
      release: async () => {
        if (released) return false
        released = true
        const raw = await this.#eval(RELEASE_SLOT_LUA, [this.#poolKey], [member])
        const removed = Number(raw)
        if (!Number.isSafeInteger(removed)) throw this.#unavailable()
        return removed === 1
      },
      bindStream: (stream, signal) => {
        detached = true
        const reader = stream.getReader()
        let settled = false
        const timer = setInterval(() => {
          void lease.renew().catch((renewErr: unknown) => { void renewErr })
        }, this.#renewIntervalMs)
        timer.unref?.()

        const cleanup = async (cancelUpstream: boolean, reason?: unknown) => {
          if (settled) return
          settled = true
          clearInterval(timer)
          signal?.removeEventListener('abort', onAbort)
          const releaseTask = lease.release()
          await Promise.allSettled([
            releaseTask,
            ...(cancelUpstream ? [Promise.try(() => reader.cancel(reason))] : []),
          ])
        }

        const onAbort = () => {
          void cleanup(true, new GatewayClientDisconnectedError())
        }
        signal?.addEventListener('abort', onAbort, { once: true })
        if (signal?.aborted) {
          onAbort()
        }

        return new ReadableStream<Uint8Array>({
          async pull(controller) {
            if (signal?.aborted) {
              await cleanup(true, new GatewayClientDisconnectedError())
              controller.error(new GatewayClientDisconnectedError())
              return
            }
            try {
              const chunk = await reader.read()
              if (chunk.done) {
                await cleanup(false)
                controller.close()
                return
              }
              controller.enqueue(chunk.value)
            } catch (error) {
              await cleanup(false)
              controller.error(error)
            }
          },
          async cancel(reason) {
            await cleanup(true, reason)
          },
        })
      },
    }
    return lease
  }
}
