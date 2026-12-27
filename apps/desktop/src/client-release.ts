/** Anonymous, signed client release checks in the desktop main process. */
import { createPublicKey, verify } from 'node:crypto'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { gt, valid } from 'semver'
import { z } from 'zod'
import type { PackagedCloud } from './cloud-environment.ts'
import type { UpdateState } from './update-state.ts'

/** Signed installation metadata after target, origin and replay checks. */
export interface VerifiedRelease {
  readonly version: string
  readonly minimumVersion: string
  readonly mandatory: boolean
  readonly notes: string
  readonly url: string
  readonly length: number
  readonly sha256: string
  readonly publishedAt: string
}

/** A mandatory flag only applies to versions newer than the running application. */
export type ReleaseDecision =
  | { readonly kind: 'none' }
  | { readonly kind: 'optional' | 'mandatory'; readonly release: VerifiedRelease }

/** The package selects the environment and trusted installation origins. */
interface Target {
  readonly platform: 'windows' | 'macos'
  readonly arch: 'x64' | 'arm64'
  readonly channel: 'stable' | 'nightly'
  readonly currentVersion: string
}

type ConnectedCloud = Exclude<PackagedCloud, { environment: 'none' }> & {
  readonly artifactOrigins?: readonly string[]
}

const manifest = z.object({
  platform: z.string(), arch: z.string(), channel: z.string(),
  version: z.string(), minimum_version: z.string(), mandatory: z.boolean(), notes: z.string(),
  url: z.string(), length: z.string().regex(/^[1-9]\d{0,15}$/u),
  sha256: z.string().regex(/^[0-9a-f]{64}$/u), published_at: z.iso.datetime(),
  kid: z.string().min(1), signature: z.string().regex(/^[\w-]{86}$/u),
})

/** HTTP failures preserve the server's retry instructions for the polling coordinator. */
export class ClientReleaseError extends HarnessError {
  constructor(
    code: 'HUA_UPDATE_MANIFEST_INVALID' | 'HUA_UPDATE_UNAVAILABLE',
    readonly status?: number,
    readonly retryAfter?: string | null,
    options?: ErrorOptions,
  ) {
    super('Desktop update check failed', code, options)
  }
}

function invalid(): never {
  throw new ClientReleaseError('HUA_UPDATE_MANIFEST_INVALID')
}

async function readBody(response: Response): Promise<unknown> {
  const limit = 64 * 1024
  const reader = response.body?.getReader()
  if (!reader) return invalid()
  const bytes = Buffer.alloc(limit)
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (size + value.byteLength > limit) {
      await reader.cancel()
      return invalid()
    }
    bytes.set(value, size)
    size += value.byteLength
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)))
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) return invalid()
    throw error
  }
}

function version(value: string): boolean {
  return /^\d/u.test(value) && value.trim() === value && valid(value) !== null
}

function authenticate(raw: unknown, cloud: ConnectedCloud, target: Target): VerifiedRelease {
  const parsed = manifest.safeParse(raw)
  if (!parsed.success || !Number.isSafeInteger(Number(parsed.data.length))) return invalid()
  const data = parsed.data
  const key = cloud.catalogPublicKeys.find(candidate => candidate.kid === data.kid)
  if (!key) return invalid()
  // The schema strips extensions and reorders properties. Signatures cover the original object.
  if (!raw || typeof raw !== 'object' || !('signature' in raw)) return invalid()
  const { signature: _signature, ...unsigned } = raw
  const { signature } = data
  const bytes = Buffer.from(signature, 'base64url')
  const publicKey = createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: key.x } })
  if (bytes.toString('base64url') !== signature || !verify(null, Buffer.from(JSON.stringify(unsigned)), publicKey, bytes)) {
    return invalid()
  }
  if ('kind' in unsigned || data.platform !== target.platform || data.arch !== target.arch
    || data.channel !== target.channel) return invalid()
  if (!version(data.version) || !version(data.minimum_version) || gt(data.minimum_version, data.version)) return invalid()
  const url = URL.parse(data.url)
  const origins = cloud.artifactOrigins?.length ? cloud.artifactOrigins : [new URL(cloud.apiBaseUrl).origin]
  if (url?.protocol !== 'https:' || url.username || url.password || !origins.includes(url.origin)) return invalid()
  return {
    version: data.version, minimumVersion: data.minimum_version, mandatory: data.mandatory,
    notes: data.notes, url: data.url, length: Number(data.length), sha256: data.sha256, publishedAt: data.published_at,
  }
}

/** One source per installed version and target. The initiating signal cancels the shared check. */
export class ClientReleaseSource {
  #pending: Promise<ReleaseDecision> | undefined

  constructor(
    private readonly cloud: ConnectedCloud | Extract<PackagedCloud, { environment: 'none' }>,
    private readonly target: Target,
    private readonly state: UpdateState,
  ) {}

  /**
   * @param signal - Cancellation for the request.
   * @returns A shared decision, without downloading any installation bytes.
   */
  check(signal: AbortSignal): Promise<ReleaseDecision> {
    this.#pending ??= this.#check(signal).finally(() => {
      this.#pending = undefined
    })
    return this.#pending
  }

  async #check(signal: AbortSignal): Promise<ReleaseDecision> {
    const { cloud, target, state } = this
    if (cloud.environment === 'none') return { kind: 'none' }
    signal.throwIfAborted()
    const { platform, arch, channel, currentVersion } = target
    if (!version(currentVersion)) return invalid()
    const query = new URLSearchParams({ platform, arch, channel })
    const url = cloud.apiBaseUrl.replace(/\/$/u, '') + '/v1/client/latest?' + query.toString()
    const { deviceId } = await state.read()
    let body: unknown
    try {
      const response = await fetch(url, {
        signal, credentials: 'omit', redirect: 'error',
        headers: { 'X-Client-Platform': platform, 'X-Client-Version': currentVersion, 'X-Hua-Device-Id': deviceId },
      })
      if (response.status !== 200 && response.status !== 404) {
        await response.body?.cancel()
        throw new ClientReleaseError('HUA_UPDATE_UNAVAILABLE', response.status, response.headers.get('Retry-After'))
      }
      body = await readBody(response)
      if (response.status === 404) {
        if (z.object({ code: z.literal('HUA_CLIENT_NOT_FOUND') }).safeParse(body).success) return { kind: 'none' }
        throw new ClientReleaseError('HUA_UPDATE_UNAVAILABLE', response.status)
      }
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof HarnessError) throw error
      throw new ClientReleaseError('HUA_UPDATE_UNAVAILABLE', undefined, undefined, { cause: error })
    }
    signal.throwIfAborted()
    const release = authenticate(body, cloud, target)
    const scope = [cloud.environment, platform, arch, channel].join('/')
    if (!await state.accept(scope, release.publishedAt)) return invalid()
    if (!gt(release.version, currentVersion)) return { kind: 'none' }
    const required = release.mandatory || gt(release.minimumVersion, currentVersion)
    return { kind: required ? 'mandatory' : 'optional', release }
  }
}
