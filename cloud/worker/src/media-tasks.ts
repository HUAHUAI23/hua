/**
 * Lease-based worker scheduler for due gateway media tasks.
 * Claims overdue rows in PostgreSQL without reading platform credentials, then forwards only the
 * task ID and lease version to the gateway's internal processor.
 */
import type { CloudDatabase } from '../../api/src/db/client.ts'
import { ConfigError, deploymentViolations } from '../../api/src/environment.ts'
import { claimDueBatch, type ClaimedLease } from '../../gateway/src/db/leases.ts'

const DEFAULT_BATCH_SIZE = 20
const DEFAULT_LEASE_MS = 60_000
const DEFAULT_TIMEOUT_MS = 45_000

/** Options configuring one `MediaTaskSchedule` worker loop. */
export interface MediaTaskScheduleOptions {
  /** Duration of each claimed work lease in milliseconds. */
  readonly leaseMs?: number
  /** Maximum number of due media tasks claimed per pass. */
  readonly batchSize?: number
  /** Gateway internal dispatcher invoked once per claimed lease. */
  readonly advance: (claim: ClaimedLease) => Promise<void>
}

/** Options configuring the service-authenticated HTTP client to the gateway's internal advance endpoint. */
export interface GatewayAdvanceClientOptions {
  /** Origin or base URL of the internal gateway service. */
  readonly gatewayUrl: string
  /** Shared worker bearer token verified by the gateway's internal router. */
  readonly token: string
  /** Per-dispatch HTTP timeout in milliseconds. */
  readonly timeoutMs?: number
  /** Optional Fetch implementation override for testing. */
  readonly fetchImpl?: typeof fetch
}

/** Parsed optional worker settings enabling media-task dispatch to the gateway. */
export interface MediaWorkerConfig {
  readonly gatewayUrl: string
  readonly token: string
  readonly leaseMs: number
}

function validateGatewayOrigin(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('Invalid Cloud worker configuration for: HUA_CLOUD_GATEWAY_URL')
  }
  const localHttp = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]', 'gateway'].includes(url.hostname)
  if (url.protocol !== 'https:' && !localHttp) {
    throw new Error('Invalid Cloud worker configuration for: HUA_CLOUD_GATEWAY_URL')
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid Cloud worker configuration for: HUA_CLOUD_GATEWAY_URL')
  }
  return url.href.replace(/\/+$/, '')
}

/**
 * Parse optional worker environment variables for dispatching due media tasks to the gateway.
 * Returns `undefined` when neither `HUA_CLOUD_GATEWAY_URL` nor `HUA_CLOUD_WORKER_TOKEN` is set.
 * @param env - Process environment dictionary.
 * @returns Validated gateway URL, service token, and lease duration, or `undefined` when disabled.
 */
export function loadMediaWorkerConfig(
  env: Record<string, string | undefined> = process.env,
): MediaWorkerConfig | undefined {
  const rawUrl = env.HUA_CLOUD_GATEWAY_URL
  const rawToken = env.HUA_CLOUD_WORKER_TOKEN
  if (rawUrl === undefined && rawToken === undefined) return undefined
  const bad: string[] = []
  let gatewayUrl = ''
  if (!rawUrl) {
    bad.push('HUA_CLOUD_GATEWAY_URL')
  } else {
    try {
      gatewayUrl = validateGatewayOrigin(rawUrl)
      if (deploymentViolations(env, ['HUA_CLOUD_GATEWAY_URL']).includes('HUA_CLOUD_GATEWAY_URL')) {
        bad.push('HUA_CLOUD_GATEWAY_URL')
      }
    } catch {
      bad.push('HUA_CLOUD_GATEWAY_URL')
    }
  }
  if (!rawToken || rawToken.trim().length < 32 || /\s/.test(rawToken)) {
    bad.push('HUA_CLOUD_WORKER_TOKEN')
  }
  if (bad.length > 0) {
    throw new ConfigError('Cloud worker', bad)
  }
  return { gatewayUrl, token: rawToken!, leaseMs: DEFAULT_LEASE_MS }
}

/**
 * Build a service-authenticated HTTP dispatcher that forwards claimed task leases to the gateway.
 * Never logs or echoes tokens or response bodies.
 * @param options - Gateway internal URL, shared service token, and optional timeout/fetch override.
 * @returns Dispatcher compatible with {@link MediaTaskScheduleOptions.advance}.
 */
export function createGatewayAdvanceClient(
  options: GatewayAdvanceClientOptions,
): (claim: ClaimedLease) => Promise<void> {
  const baseUrl = validateGatewayOrigin(options.gatewayUrl)
  const token = options.token
  if (token.trim().length === 0 || /\s/.test(token)) {
    throw new Error('Invalid worker service token')
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError('timeoutMs must be a positive safe integer')
  }
  const fetchImpl = options.fetchImpl ?? fetch

  return async (claim: ClaimedLease) => {
    const controller = new AbortController()
    const timer = setTimeout(
      () => controller.abort(new DOMException('Gateway advance timed out', 'TimeoutError')),
      timeoutMs,
    )
    try {
      const response = await fetchImpl(
        `${baseUrl}/internal/media/tasks/${encodeURIComponent(claim.id)}/advance`,
        {
          method: 'POST',
          redirect: 'error',
          signal: controller.signal,
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            lease_version: String(claim.version),
            expires_at: claim.expiresAt.toISOString(),
          }),
        },
      )
      if (!response.ok) {
        await response.body?.cancel().catch((cancelErr: unknown) => { void cancelErr })
        throw new Error(`Gateway internal advance returned HTTP ${response.status}`)
      }
    } finally {
      clearTimeout(timer)
    }
  }
}

/** Claims due `gateway.gateway_tasks` rows and dispatches them to the gateway's internal processor. */
export class MediaTaskSchedule {
  private readonly leaseMs: number
  private readonly batchSize: number

  constructor(
    private readonly db: CloudDatabase,
    private readonly options: MediaTaskScheduleOptions,
  ) {
    this.leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE
    if (!Number.isSafeInteger(this.leaseMs) || this.leaseMs <= 0) {
      throw new RangeError('leaseMs must be a positive safe integer')
    }
    if (!Number.isSafeInteger(this.batchSize) || this.batchSize <= 0) {
      throw new RangeError('batchSize must be a positive safe integer')
    }
  }

  /**
   * Claim one batch of due media tasks and dispatch each claimed lease.
   * Concurrent worker instances skip locked rows and never claim the same task simultaneously.
   * @returns Number of due tasks claimed in this pass.
   */
  async advance(): Promise<number> {
    const claims = await claimDueBatch(this.db, 'media', this.leaseMs, this.batchSize)
    const results = await Promise.allSettled(claims.map(claim => this.options.advance(claim)))
    for (const [index, result] of results.entries()) {
      // An interrupted dispatch leaves the lease to expire so a later pass can take over safely.
      if (result.status === 'rejected') {
        console.error('Media task check interrupted', { taskId: claims[index]?.id })
      }
    }
    return claims.length
  }
}
