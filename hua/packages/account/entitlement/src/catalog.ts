/** Public signed model and pricing catalog sync backed by cloud_cache. */
import { createHash } from 'node:crypto'
import type { HuaDb } from '@hua/db'
import { uuidv7 } from '@hua/ids'
import { z } from 'zod'
import type { EntitlementKeys } from './token.ts'
import type { CatalogErrorCode } from './types.ts'

export type { CatalogErrorCode } from './types.ts'

/** Public catalog artifact kinds defined by Cloud API. */
export const CATALOG_KINDS = ['models', 'pricing', 'prompts', 'templates'] as const
export type CatalogKind = (typeof CATALOG_KINDS)[number]

const INVALID: CatalogErrorCode = 'HUA_CATALOG_INVALID'
const UNAVAILABLE: CatalogErrorCode = 'HUA_CATALOG_UNAVAILABLE'
const CACHE_UNAVAILABLE: CatalogErrorCode = 'HUA_CATALOG_CACHE_UNAVAILABLE'
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])
const DEFAULT_MAX_ARTIFACT_BYTES = 10 * 1024 * 1024
const MAX_MANIFEST_RESPONSE_BYTES = 1 * 1024 * 1024
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000
const DEFAULT_POLL_INTERVAL_MS = 6 * 60 * 60 * 1000
const DEFAULT_GRACE_MS = 10 * 60 * 1000
const DEFAULT_CHECK_INTERVAL_MS = 60_000
const MAX_TIMER_MS = 2_147_483_647

const positiveInt64 = z.string().max(19).regex(/^[1-9][0-9]*$/)
  .refine(value => value.length < 19 || value <= '9223372036854775807')

const manifestSchema = z.object({
  kind: z.enum(CATALOG_KINDS),
  version: positiveInt64,
  url: z.string().min(1),
  length: positiveInt64,
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  published_at: z.iso.datetime(),
  kid: z.string().min(1),
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
})

const storedPayloadSchema = z.object({
  version: z.literal(1),
  kinds: z.array(z.enum(CATALOG_KINDS)).min(1),
  cursor: z.string().max(19).regex(/^(0|[1-9][0-9]*)$/)
    .refine(value => value.length < 19 || value <= '9223372036854775807'),
  items: z.record(z.string(), z.object({
    manifest: z.record(z.string(), z.unknown()),
    content: z.string(),
  })),
})

/** Validated fields from a signed catalog manifest. */
export interface CatalogManifest {
  readonly kind: CatalogKind
  readonly version: string
  readonly url: string
  readonly length: string
  readonly sha256: string
  readonly published_at: string
  readonly kid: string
  readonly signature: string
}

/** Verified artifact paired with its validated manifest and parsed JSON value. */
export interface VerifiedCatalogEntry {
  readonly manifest: CatalogManifest
  readonly content: string
  readonly data: unknown
}

/** Read-only snapshot of the cached public catalog and sync state. */
export interface CatalogSnapshot {
  readonly cursor: string
  readonly syncing: boolean
  readonly updatedAt: number | null
  /** Last successful check, including an unchanged catalog, is within the poll interval plus renewal grace. */
  readonly current: boolean
  readonly entries: Readonly<Partial<Record<CatalogKind, VerifiedCatalogEntry>>>
  readonly error: CatalogErrorCode | null
}

/** Configuration for {@link CatalogCache}. */
export interface CatalogCacheOptions {
  readonly db: HuaDb
  /** Base origin of Cloud API; HTTPS is required outside loopback development. */
  readonly apiBaseUrl: string
  /** Trusted origins permitted to serve public catalog artifacts. */
  readonly allowedArtifactOrigins: readonly string[]
  /** Fixed set of catalog kinds synced together under one cursor. */
  readonly kinds: readonly CatalogKind[]
  readonly deviceId: string
  readonly clientVersion: string
  readonly clientPlatform?: 'macos' | 'windows' | 'linux'
  /** Returns Ed25519 public keys trusted for the resolved API environment. */
  readonly keysFor: (environment: string) => EntitlementKeys
  readonly fetchImpl?: typeof fetch
  readonly now?: () => number
  readonly maxArtifactBytes?: number
  readonly requestTimeoutMs?: number
  readonly pollIntervalMs?: number
  /** Extra validity after a poll falls due, capped at one polling interval. */
  readonly graceMs?: number
  /** Maximum delay between wall-clock checks and between retries after a failure. */
  readonly checkIntervalMs?: number
  /** Optional schema validator invoked on parsed artifact JSON before commit. */
  readonly validateArtifact?: (kind: CatalogKind, data: unknown) => boolean
}

interface StoredCatalogEntry {
  readonly manifest: Record<string, unknown>
  readonly content: string
}

interface StoredCatalogPayload {
  readonly version: 1
  readonly kinds: readonly CatalogKind[]
  readonly cursor: string
  readonly items: Partial<Record<CatalogKind, StoredCatalogEntry>>
}

class CatalogFailure extends Error {
  constructor(readonly code: CatalogErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'CatalogFailure'
  }
}

/**
 * Validate a signed catalog manifest and verify its Ed25519 signature.
 *
 * The signature covers the JSON serialization of the received object without `signature`,
 * matching the Cloud API manifest signing format.
 *
 * @param raw Parsed JSON value received for one manifest item.
 * @param keys Trusted Ed25519 public keys keyed by `kid`.
 * @param allowedOrigins Allowed artifact origins (normalized `URL.origin` strings).
 * @returns Frozen validated manifest, or `null` when validation or signature verification fails.
 */
export async function verifyCatalogManifest(
  raw: unknown,
  keys: EntitlementKeys,
  allowedOrigins: ReadonlySet<string>,
): Promise<CatalogManifest | null> {
  if (!isRecord(raw)) return null
  const parsed = manifestSchema.safeParse(raw)
  if (!parsed.success) return null
  const manifest = parsed.data
  if (!isTrustedArtifactUrl(manifest.url, allowedOrigins)) return null
  const publicKey = keys.get(manifest.kid)
  if (!publicKey || publicKey.type !== 'public' || publicKey.algorithm.name !== 'Ed25519') return null
  const signatureBytes = Buffer.from(manifest.signature, 'base64url')
  if (signatureBytes.byteLength !== 64 || signatureBytes.toString('base64url') !== manifest.signature) return null
  const { signature: _signature, ...unsigned } = raw
  const data = Buffer.from(JSON.stringify(unsigned), 'utf8')
  let valid = false
  try {
    valid = await globalThis.crypto.subtle.verify('Ed25519', publicKey, signatureBytes, data)
  } catch (_verifyError) {
    // Malformed keys or buffers are treated as failed verification without exposing raw material.
    return null
  }
  return valid ? Object.freeze({ ...manifest }) : null
}

/**
 * Verify that decoded UTF-8 artifact text matches its manifest length and SHA-256 digest and parses as JSON.
 *
 * @param content Exact decoded UTF-8 text of the artifact.
 * @param manifest Verified manifest describing the expected length and digest.
 * @param maxArtifactBytes Upper bound on accepted byte length.
 * @param validateArtifact Optional validator for the parsed JSON value.
 * @returns Frozen entry with parsed JSON data, or `null` on mismatch or parse failure.
 */
export function verifyCatalogArtifactText(
  content: string,
  manifest: CatalogManifest,
  maxArtifactBytes: number,
  validateArtifact?: (kind: CatalogKind, data: unknown) => boolean,
): VerifiedCatalogEntry | null {
  const expectedLength = parseBoundedLength(manifest.length, maxArtifactBytes)
  if (expectedLength === null) return null
  const bytes = Buffer.from(content, 'utf8')
  if (bytes.byteLength !== expectedLength) return null
  if (createHash('sha256').update(bytes).digest('hex') !== manifest.sha256) return null
  let data: unknown
  try {
    data = JSON.parse(content)
  } catch (_parseError) {
    // Corrupt JSON must not replace a previously trusted catalog.
    return null
  }
  if (validateArtifact && !validateArtifact(manifest.kind, data)) return null
  return Object.freeze({ manifest, content, data })
}

/**
 * Host cache for signed public model and pricing catalogs.
 *
 * Stores one atomic row in `cloud_cache` with empty `subject` and `account_id`,
 * re-verifies every stored manifest and digest on load, and advances the cursor
 * only after every manifest and artifact in a batch passes verification.
 */
export class CatalogCache {
  private readonly apiBaseUrl: string
  private readonly environment: string
  private readonly allowedOrigins: ReadonlySet<string>
  private readonly kinds: readonly CatalogKind[]
  private readonly kindsKey: string
  private readonly kindSet: ReadonlySet<CatalogKind>
  private readonly clientPlatform: 'macos' | 'windows' | 'linux'
  private readonly fetchImpl: typeof fetch
  private readonly now: () => number
  private readonly maxArtifactBytes: number
  private readonly requestTimeoutMs: number
  private readonly pollIntervalMs: number
  private readonly validityMs: number
  private readonly checkIntervalMs: number

  private cursor = '0'
  private cursorMatchesKinds = false
  private updatedAt: number | null = null
  private checkedAt: number | null = null
  private nextSyncAt: number | null = null
  private entries: Partial<Record<CatalogKind, VerifiedCatalogEntry>> = {}
  private storedEntries: Partial<Record<CatalogKind, StoredCatalogEntry>> = {}
  private error: CatalogErrorCode | null = null
  private diskLoaded = false
  private diskPayload: string | null = null
  private loadRevision = 0
  private loading: Promise<CatalogSnapshot> | null = null
  private pending: {
    promise: Promise<CatalogSnapshot>
    controller: AbortController
  } | null = null
  private readonly listeners = new Set<() => void>()
  private lifecycle = new AbortController()
  private timer: ReturnType<typeof setTimeout> | undefined
  private disposed = false

  constructor(private readonly options: CatalogCacheOptions) {
    this.apiBaseUrl = validateBaseUrl(options.apiBaseUrl, 'apiBaseUrl')
    this.environment = new URL(this.apiBaseUrl).origin
    if (options.allowedArtifactOrigins.length === 0) {
      throw new TypeError('allowedArtifactOrigins must not be empty')
    }
    this.allowedOrigins = new Set(options.allowedArtifactOrigins.map(origin => {
      const normalized = validateBaseUrl(origin, 'allowedArtifactOrigins')
      const url = new URL(normalized)
      if (url.pathname !== '/') throw new TypeError('allowedArtifactOrigins entries must not include a path')
      return url.origin
    }))
    if (options.kinds.length === 0) throw new TypeError('kinds must not be empty')
    const sorted = [...new Set(options.kinds)].sort()
    for (const kind of sorted) {
      if (!CATALOG_KINDS.includes(kind)) throw new TypeError(`Unknown catalog kind: ${kind}`)
    }
    this.kinds = Object.freeze(sorted)
    this.kindsKey = this.kinds.join(',')
    this.kindSet = new Set(this.kinds)
    this.clientPlatform = options.clientPlatform ?? defaultPlatform()
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
    this.now = options.now ?? Date.now
    this.maxArtifactBytes = validatePositiveInt(options.maxArtifactBytes ?? DEFAULT_MAX_ARTIFACT_BYTES, 'maxArtifactBytes', Number.MAX_SAFE_INTEGER)
    this.requestTimeoutMs = validatePositiveInt(options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS, 'requestTimeoutMs', MAX_TIMER_MS)
    this.pollIntervalMs = validatePositiveInt(options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS, 'pollIntervalMs', MAX_TIMER_MS)
    const grace = validatePositiveInt(options.graceMs ?? DEFAULT_GRACE_MS, 'graceMs', MAX_TIMER_MS)
    this.validityMs = this.pollIntervalMs + Math.min(grace, this.pollIntervalMs)
    this.checkIntervalMs = validatePositiveInt(options.checkIntervalMs ?? DEFAULT_CHECK_INTERVAL_MS, 'checkIntervalMs', MAX_TIMER_MS)
  }

  /** Synchronously return the current catalog snapshot without network or disk I/O. */
  getState(): CatalogSnapshot {
    return Object.freeze({
      cursor: this.cursor,
      syncing: this.pending !== null,
      updatedAt: this.updatedAt,
      current: this.freshFor() > 0,
      entries: Object.freeze({ ...this.entries }),
      error: this.error,
    })
  }

  /** Return the currently verified entry for one catalog kind, if cached. */
  getEntry(kind: CatalogKind): VerifiedCatalogEntry | null {
    return this.entries[kind] ?? null
  }

  /** Stream the current snapshot followed by changes until the signal aborts. */
  async *watch(signal: AbortSignal): AsyncIterable<CatalogSnapshot> {
    let next = Promise.withResolvers<void>()
    const wake = (): void => { next.resolve() }
    const stop = (): void => {
      this.listeners.delete(wake)
      wake()
    }
    this.listeners.add(wake)
    signal.addEventListener('abort', stop, { once: true })
    try {
      while (!signal.aborted) {
        yield this.getState()
        await next.promise
        next = Promise.withResolvers<void>()
      }
    } finally {
      signal.removeEventListener('abort', stop)
      this.listeners.delete(wake)
    }
  }

  /** Load and re-verify the persisted public catalog from `cloud_cache`. */
  async load(): Promise<CatalogSnapshot> {
    if (this.disposed) return this.getState()
    if (this.loading) return this.loading
    const revision = ++this.loadRevision
    const task = this.loadFromDisk(revision).finally(() => {
      if (this.loading === task) this.loading = null
    })
    this.loading = task
    return task
  }

  /**
   * Fetch newer signed manifests for the fixed `kinds` set and atomically replace cached entries.
   *
   * Concurrent calls share one in-flight request; aborting one caller does not cancel others.
   * Any manifest, signature, version, redirect, length, digest, JSON or persistence failure keeps
   * the previous trusted entries and cursor untouched.
   *
   * @param signal Caller abort signal.
   * @returns Latest catalog snapshot after the attempt settles.
   */
  async sync(signal: AbortSignal): Promise<CatalogSnapshot> {
    signal.throwIfAborted()
    if (this.disposed) return this.getState()
    if (!this.pending) {
      const controller = new AbortController()
      const combined = AbortSignal.any([controller.signal, this.lifecycle.signal])
      const promise = this.runSync(combined, controller)
      this.pending = { promise, controller }
      this.notify()
    }
    return waitWithSignal(this.pending.promise, signal)
  }

  /**
   * Load from disk, sync immediately, then poll with shorter retries on failure.
   *
   * @returns Disposer that cancels the timer and aborts any in-flight sync.
   */
  start(): () => void {
    this.disposed = false
    if (this.lifecycle.signal.aborted) this.lifecycle = new AbortController()
    this.nextSyncAt = this.now()
    this.refresh()
    return () => { this.stop() }
  }

  /** Stop periodic polling and abort in-flight sync work. */
  stop(): void {
    this.disposed = true
    this.nextSyncAt = null
    clearTimeout(this.timer)
    this.lifecycle.abort()
    this.pending?.controller.abort()
  }

  private async loadFromDisk(revision: number): Promise<CatalogSnapshot> {
    let row: Record<string, unknown> | undefined
    try {
      row = this.options.db.read(tx => tx.get(
        `SELECT payload, updated_at FROM cloud_cache WHERE environment = ? AND subject = '' AND account_id = '' AND kind = 'catalog'`,
        [this.environment],
      ))
    } catch (_readError) {
      if (!this.isInactiveLoad(revision)) {
        this.error = CACHE_UNAVAILABLE
        this.notify()
      }
      return this.getState()
    }
    if (this.isInactiveLoad(revision)) return this.getState()
    if (!row) {
      this.diskLoaded = true
      this.diskPayload = null
      if (this.error === CACHE_UNAVAILABLE) {
        this.error = null
        this.notify()
      }
      return this.getState()
    }
    const rawPayload = typeof row.payload === 'string' ? row.payload : null
    const parsed = parseStoredPayload(row.payload)
    if (!parsed) {
      this.diskLoaded = true
      this.diskPayload = rawPayload
      this.error = INVALID
      this.notify()
      return this.getState()
    }
    const keys = this.options.keysFor(this.environment)
    const verified: Partial<Record<CatalogKind, VerifiedCatalogEntry>> = {}
    const stored: Partial<Record<CatalogKind, StoredCatalogEntry>> = {}
    let corrupted = false
    for (const [kindKey, item] of Object.entries(parsed.items)) {
      if (!isCatalogKind(kindKey)) {
        corrupted = true
        break
      }
      const manifest = await verifyCatalogManifest(item.manifest, keys, this.allowedOrigins)
      if (!manifest || manifest.kind !== kindKey) {
        corrupted = true
        break
      }
      const entry = verifyCatalogArtifactText(item.content, manifest, this.maxArtifactBytes, this.options.validateArtifact)
      if (!entry) {
        corrupted = true
        break
      }
      if (BigInt(manifest.version) > BigInt(parsed.cursor)) {
        corrupted = true
        break
      }
      verified[kindKey] = entry
      stored[kindKey] = item
    }
    if (this.isInactiveLoad(revision)) return this.getState()
    if (corrupted) {
      this.diskLoaded = true
      this.diskPayload = rawPayload
      this.error = INVALID
      this.notify()
      return this.getState()
    }
    const storedKindsKey = [...new Set(parsed.kinds)].sort().join(',')
    const kindsMatch = storedKindsKey === this.kindsKey
    this.diskLoaded = true
    this.diskPayload = rawPayload
    this.entries = verified
    this.storedEntries = stored
    this.cursor = kindsMatch ? parsed.cursor : '0'
    this.cursorMatchesKinds = kindsMatch
    this.updatedAt = typeof row.updated_at === 'number' ? row.updated_at : null
    this.checkedAt = this.updatedAt
    this.error = null
    this.notify()
    return this.getState()
  }

  private isInactiveLoad(revision: number): boolean {
    return revision !== this.loadRevision || this.disposed
  }

  private finishPending(controller: AbortController): void {
    if (this.pending?.controller === controller) {
      this.pending = null
      if (this.nextSyncAt !== null) {
        const retry = Math.min(this.checkIntervalMs, this.pollIntervalMs)
        this.nextSyncAt = this.now() + (this.error === null ? this.pollIntervalMs : retry)
      }
      this.notify()
    }
  }

  private async runSync(signal: AbortSignal, controller: AbortController): Promise<CatalogSnapshot> {
    const finish = (): CatalogSnapshot => {
      this.finishPending(controller)
      return this.getState()
    }
    try {
      if (!this.diskLoaded || this.loading) {
        await waitWithSignal(this.load(), signal)
        signal.throwIfAborted()
        if (!this.diskLoaded) return finish()
      }
      if (this.disposed) return finish()
      const startCursor = this.cursor
      const startMatchesKinds = this.cursorMatchesKinds
      const startPayload = this.diskPayload
      const startEntries = { ...this.entries }
      const startStored = { ...this.storedEntries }
      const url = new URL('/v1/catalog/latest', this.apiBaseUrl)
      url.searchParams.set('kinds', this.kindsKey)
      url.searchParams.set('since', startCursor)
      const response = await this.fetchWithTimeout(url.toString(), signal, true)
      if (isRedirect(response)) {
        discardBody(response)
        throw new CatalogFailure(INVALID, 'Unexpected catalog redirect')
      }
      if (!response.ok) {
        discardBody(response)
        throw new CatalogFailure(UNAVAILABLE, `Catalog service returned ${response.status}`)
      }
      const rawBody = await readJsonResponse(response, signal, MAX_MANIFEST_RESPONSE_BYTES, UNAVAILABLE, INVALID)
      if (!isRecord(rawBody) || !Array.isArray(rawBody.items)) {
        throw new CatalogFailure(INVALID, 'Invalid catalog response payload')
      }
      if (rawBody.items.length === 0) {
        if (!signal.aborted && this.pending?.controller === controller) {
          this.error = null
          this.checkedAt = this.now()
        }
        return finish()
      }

      const keys = this.options.keysFor(this.environment)
      const seen = new Set<CatalogKind>()
      const stagedVerified: Array<{ kind: CatalogKind; entry: VerifiedCatalogEntry; rawManifest: Record<string, unknown> }> = []
      let maxVersion = BigInt(startCursor)

      for (const rawItem of rawBody.items) {
        signal.throwIfAborted()
        if (!isRecord(rawItem)) throw new CatalogFailure(INVALID, 'Catalog manifest must be an object')
        const manifest = await verifyCatalogManifest(rawItem, keys, this.allowedOrigins)
        if (!manifest) throw new CatalogFailure(INVALID, 'Catalog manifest verification failed')
        if (!this.kindSet.has(manifest.kind) || seen.has(manifest.kind)) {
          throw new CatalogFailure(INVALID, 'Unexpected or duplicate catalog kind')
        }
        seen.add(manifest.kind)
        const itemVersion = BigInt(manifest.version)
        const previous = startEntries[manifest.kind]
        if (startMatchesKinds) {
          if (itemVersion <= BigInt(startCursor)) {
            throw new CatalogFailure(INVALID, 'Catalog version is not newer than cached cursor')
          }
        } else if (previous) {
          const previousVersion = BigInt(previous.manifest.version)
          if (itemVersion < previousVersion) {
            throw new CatalogFailure(INVALID, 'Catalog version regressed')
          }
          if (itemVersion === previousVersion && manifest.sha256 !== previous.manifest.sha256) {
            throw new CatalogFailure(INVALID, 'Catalog version content mismatch')
          }
        }
        const entry = await this.downloadArtifact(manifest, signal)
        stagedVerified.push({ kind: manifest.kind, entry, rawManifest: rawItem })
        if (itemVersion > maxVersion) maxVersion = itemVersion
      }

      signal.throwIfAborted()
      const nextEntries: Partial<Record<CatalogKind, VerifiedCatalogEntry>> = {}
      const nextStored: Partial<Record<CatalogKind, StoredCatalogEntry>> = {}
      for (const [kindKey, entry] of Object.entries(startEntries)) {
        if (!isCatalogKind(kindKey) || !this.kindSet.has(kindKey)) continue
        const storedEntry = startStored[kindKey]
        if (!storedEntry) continue
        if (!startMatchesKinds && BigInt(entry.manifest.version) > maxVersion) continue
        nextEntries[kindKey] = entry
        nextStored[kindKey] = storedEntry
      }
      for (const { kind, entry, rawManifest } of stagedVerified) {
        nextEntries[kind] = entry
        nextStored[kind] = { manifest: rawManifest, content: entry.content }
      }
      const nextCursor = maxVersion.toString()
      const payload: StoredCatalogPayload = {
        version: 1,
        kinds: [...this.kinds],
        cursor: nextCursor,
        items: nextStored,
      }
      const nextPayloadJson = JSON.stringify(payload)
      const now = this.now()
      try {
        this.options.db.transaction(tx => {
          const current = tx.get(
            `SELECT payload FROM cloud_cache WHERE environment = ? AND subject = '' AND account_id = '' AND kind = 'catalog'`,
            [this.environment],
          )
          const currentPayload = typeof current?.payload === 'string' ? current.payload : null
          if (currentPayload !== startPayload) {
            this.diskLoaded = false
            throw new CatalogFailure(CACHE_UNAVAILABLE, 'Catalog cache changed during sync')
          }
          tx.run(`
            INSERT INTO cloud_cache (id, environment, subject, account_id, kind, payload, created_at, updated_at)
            VALUES (?, ?, '', '', 'catalog', ?, ?, ?)
            ON CONFLICT(environment, subject, account_id, kind)
            DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at
          `, [uuidv7(), this.environment, nextPayloadJson, now, now])
        })
      } catch (error) {
        if (error instanceof CatalogFailure) throw error
        throw new CatalogFailure(CACHE_UNAVAILABLE, 'Failed to persist catalog cache', { cause: error })
      }
      // Prevent any in-flight disk load started before this commit from overwriting fresher state.
      this.loadRevision++
      this.diskLoaded = true
      this.diskPayload = nextPayloadJson
      this.entries = nextEntries
      this.storedEntries = nextStored
      this.cursor = nextCursor
      this.cursorMatchesKinds = true
      this.updatedAt = now
      this.checkedAt = now
      this.error = null
      return finish()
    } catch (error) {
      if (signal.aborted) {
        this.finishPending(controller)
        throw signal.reason ?? error
      }
      const code = error instanceof CatalogFailure ? error.code : UNAVAILABLE
      if (!this.disposed) this.error = code
      return finish()
    } finally {
      this.finishPending(controller)
    }
  }

  private async downloadArtifact(manifest: CatalogManifest, signal: AbortSignal): Promise<VerifiedCatalogEntry> {
    const expectedLength = parseBoundedLength(manifest.length, this.maxArtifactBytes)
    if (expectedLength === null) throw new CatalogFailure(INVALID, 'Catalog artifact exceeds size limit')
    const response = await this.fetchWithTimeout(manifest.url, signal, false)
    if (isRedirect(response)) {
      discardBody(response)
      throw new CatalogFailure(INVALID, 'Unexpected catalog artifact redirect')
    }
    if (!response.ok) {
      discardBody(response)
      throw new CatalogFailure(UNAVAILABLE, `Catalog artifact returned ${response.status}`)
    }
    const bytes = await readResponseBytes(response, expectedLength, true, signal, UNAVAILABLE)
    let content: string
    try {
      content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    } catch (error) {
      throw new CatalogFailure(INVALID, 'Catalog artifact is not valid UTF-8', { cause: error })
    }
    const entry = verifyCatalogArtifactText(content, manifest, this.maxArtifactBytes, this.options.validateArtifact)
    if (!entry) throw new CatalogFailure(INVALID, 'Catalog artifact failed verification')
    return entry
  }

  private async fetchWithTimeout(url: string, signal: AbortSignal, includeClientHeaders: boolean): Promise<Response> {
    const timeout = AbortSignal.timeout(this.requestTimeoutMs)
    const requestSignal = AbortSignal.any([signal, timeout])
    const headers = includeClientHeaders
      ? new Headers({
        'X-Hua-Device-Id': this.options.deviceId,
        'X-Client-Platform': this.clientPlatform,
        'X-Client-Version': this.options.clientVersion,
      })
      : new Headers()
    try {
      return await this.fetchImpl(url, { method: 'GET', headers, signal: requestSignal, redirect: 'error' })
    } catch (error) {
      signal.throwIfAborted()
      throw new CatalogFailure(UNAVAILABLE, 'Catalog request failed', { cause: timeout.aborted ? timeout.reason : error })
    }
  }

  private freshFor(): number {
    if (this.checkedAt === null) return 0
    const age = this.now() - this.checkedAt
    return age < 0 ? 0 : Math.max(0, this.validityMs - age)
  }

  private refresh(): void {
    void this.sync(this.lifecycle.signal).catch((_aborted: unknown) => {
      // Sync records non-abort failures in snapshot state; lifecycle abort stops polling cleanly.
    })
  }

  private schedule(): void {
    clearTimeout(this.timer)
    if (this.disposed) return
    const remaining = this.freshFor()
    const due = this.pending ? null : this.nextSyncAt
    if (remaining === 0 && due === null) return
    const untilPoll = due === null ? Infinity : Math.max(0, due - this.now())
    const wait = Math.min(this.checkIntervalMs, remaining || Infinity, untilPoll)
    this.timer = setTimeout(() => {
      // Sleep can advance the wall clock without advancing the timer.
      const expired = remaining > 0 && this.freshFor() === 0
      if (due !== null && (expired || this.now() >= due)) this.refresh()
      else if (expired) this.notify()
      else this.schedule()
    }, wait).unref()
  }

  private notify(): void {
    this.schedule()
    for (const wake of this.listeners) wake()
  }
}

async function readResponseBytes(
  response: Response,
  limitBytes: number,
  exactLength: boolean,
  signal: AbortSignal,
  readError: CatalogErrorCode,
): Promise<Uint8Array> {
  if (!response.body) throw new CatalogFailure(INVALID, 'Catalog response body is missing')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let received = 0
  try {
    while (true) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      received += value.byteLength
      if (received > limitBytes) {
        await reader.cancel().catch((_cancelError: unknown) => {
          // Cancelling an oversized stream must preserve the size-mismatch failure.
        })
        throw new CatalogFailure(INVALID, 'Catalog response exceeded byte limit')
      }
      chunks.push(value)
    }
  } catch (error) {
    if (error instanceof CatalogFailure) throw error
    signal.throwIfAborted()
    throw new CatalogFailure(readError, 'Catalog response download interrupted', { cause: error })
  }
  if (exactLength && received !== limitBytes) throw new CatalogFailure(INVALID, 'Catalog artifact length mismatch')
  const combined = new Uint8Array(received)
  let offset = 0
  for (const chunk of chunks) {
    combined.set(chunk, offset)
    offset += chunk.byteLength
  }
  return combined
}

async function readJsonResponse(
  response: Response,
  signal: AbortSignal,
  maxBytes: number,
  readError: CatalogErrorCode,
  parseError: CatalogErrorCode,
): Promise<unknown> {
  const bytes = await readResponseBytes(response, maxBytes, false, signal, readError)
  let body: string
  try {
    body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch (error) {
    throw new CatalogFailure(parseError, 'Invalid catalog UTF-8 response', { cause: error })
  }
  try {
    return JSON.parse(body)
  } catch (error) {
    throw new CatalogFailure(parseError, 'Invalid catalog JSON response', { cause: error })
  }
}

function parseStoredPayload(raw: unknown): StoredCatalogPayload | null {
  if (typeof raw !== 'string') return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (_parseError) {
    // Corrupt JSON in cloud_cache is discarded without exposing raw bytes.
    return null
  }
  const result = storedPayloadSchema.safeParse(parsed)
  if (!result.success) return null
  const items: Partial<Record<CatalogKind, StoredCatalogEntry>> = {}
  for (const [key, value] of Object.entries(result.data.items)) {
    if (!isCatalogKind(key)) return null
    items[key] = value
  }
  return { version: result.data.version, kinds: result.data.kinds, cursor: result.data.cursor, items }
}

function parseBoundedLength(raw: string, maxArtifactBytes: number): number | null {
  const length = BigInt(raw)
  if (length <= 0n || length > BigInt(maxArtifactBytes) || length > BigInt(Number.MAX_SAFE_INTEGER)) return null
  return Number(length)
}

function validateBaseUrl(value: string, field: string): string {
  const url = new URL(value)
  if (url.username || url.password || url.search || url.hash) {
    throw new TypeError(`${field} must not contain credentials, a query, or a fragment`)
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))) {
    throw new TypeError(`${field} must use HTTPS outside loopback development`)
  }
  return url.toString().replace(/\/$/u, '')
}

function isTrustedArtifactUrl(value: string, allowedOrigins: ReadonlySet<string>): boolean {
  let url: URL
  try {
    url = new URL(value)
  } catch (_invalidUrl) {
    // Invalid URLs are rejected during manifest validation.
    return false
  }
  if (url.username || url.password || url.hash) return false
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))) return false
  return allowedOrigins.has(url.origin)
}

function validatePositiveInt(value: number, field: string, max: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new TypeError(`${field} must be an integer between 1 and ${max}`)
  }
  return value
}

function isRedirect(response: Response): boolean {
  return response.redirected || [301, 302, 303, 307, 308].includes(response.status)
}

function discardBody(response: Response): void {
  void response.body?.cancel().catch((_cancelError: unknown) => {
    // Discarding an unused error or redirect body cannot change the rejection.
  })
}

function waitWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(toAbortError(signal.reason))
  const cancelled = Promise.withResolvers<never>()
  const abort = (): void => { cancelled.reject(toAbortError(signal.reason)) }
  signal.addEventListener('abort', abort, { once: true })
  return Promise.race([promise, cancelled.promise]).finally(() => {
    signal.removeEventListener('abort', abort)
  })
}

function toAbortError(reason: unknown): Error {
  return reason instanceof Error ? reason : new DOMException('The operation was aborted.', 'AbortError')
}

function isCatalogKind(value: string): value is CatalogKind {
  return (CATALOG_KINDS as readonly string[]).includes(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function defaultPlatform(): 'macos' | 'windows' | 'linux' {
  return process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux'
}
