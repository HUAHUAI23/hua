/**
 * The Ark private asset library over Volcengine OpenAPI (`ark.<region>.volcengineapi.com`, version
 * 2024-01-01). It authenticates with an Access Key pair, not the Ark API key used for generation.
 */
import { signVolcengineRequest } from './signer'

const SERVICE = 'ark'
const VERSION = '2024-01-01'
const REQUEST_TIMEOUT_MS = 30_000

export type ArkAssetAction =
  | 'ListAssetGroups'
  | 'GetAssetGroup'
  | 'CreateAssetGroup'
  | 'CreateAsset'
  | 'ListAssets'
  | 'GetAsset'
  | 'DeleteAsset'

/** An answer from the OpenAPI that is not a result: its HTTP status and the error code it named. */
export class ArkOpenApiError extends Error {
  constructor(
    readonly action: ArkAssetAction,
    readonly statusCode: number,
    readonly errorCode: string | undefined,
    message: string,
    readonly requestId?: string,
  ) {
    super(message)
    this.name = 'ArkOpenApiError'
  }
}

export interface ArkAssetCredentials {
  accessKeyId: string
  secretAccessKey: string
  region: string
}

interface Envelope<T> {
  Result?: T
  ResponseMetadata?: { RequestId?: string; Error?: { Code?: string; Message?: string } }
}

export type ArkFetch = (input: string, init: RequestInit) => Promise<Response>

/**
 * Calls per second per account and action, below the published account-level limits (ListAssets,
 * DeleteAsset and the group calls 10, GetAsset 100; CreateAsset depends on the entitlement). The
 * account may be shared with other systems, so this process keeps well under them.
 */
export const ARK_ASSET_CALLS_PER_SECOND: Record<ArkAssetAction, number> = {
  ListAssetGroups: 5,
  GetAssetGroup: 5,
  CreateAssetGroup: 5,
  CreateAsset: 3,
  ListAssets: 5,
  GetAsset: 50,
  DeleteAsset: 5,
}

/** Spaces calls of one access key and action evenly; each caller waits for its own slot. */
export class ArkCallPacer {
  readonly #next = new Map<string, number>()

  constructor(private readonly now: () => number = Date.now, private readonly sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))) {}

  async wait(accessKeyId: string, action: ArkAssetAction): Promise<void> {
    const key = `${accessKeyId}:${action}`
    const now = this.now()
    const at = Math.max(now, this.#next.get(key) ?? 0)
    this.#next.set(key, at + 1000 / ARK_ASSET_CALLS_PER_SECOND[action])
    if (this.#next.size > 1000) for (const [entry, next] of this.#next) if (next < now) this.#next.delete(entry)
    if (at > now) await this.sleep(at - now)
  }
}

/** One per process: every client of the same key shares its pace. */
const sharedPacer = new ArkCallPacer()

export class ArkAssetClient {
  constructor(private readonly fetcher: ArkFetch = (input, init) => fetch(input, init), private readonly pacer: ArkCallPacer = sharedPacer) {}

  async call<T>(credentials: ArkAssetCredentials, action: ArkAssetAction, body: Record<string, unknown>): Promise<T> {
    await this.pacer.wait(credentials.accessKeyId, action)
    const host = `${SERVICE}.${credentials.region}.volcengineapi.com`
    const query = { Action: action, Version: VERSION }
    const payload = JSON.stringify(body)
    const headers = signVolcengineRequest({
      accessKeyId: credentials.accessKeyId,
      secretAccessKey: credentials.secretAccessKey,
      region: credentials.region,
      service: SERVICE,
      host,
      method: 'POST',
      path: '/',
      query,
      body: payload,
    })
    const response = await this.fetcher(`https://${host}/?Action=${action}&Version=${VERSION}`, {
      method: 'POST',
      headers,
      body: payload,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    // Error bodies are not promised to be JSON (a gateway may answer in text or HTML).
    const text = await response.text()
    let envelope: Envelope<T> | undefined
    try { envelope = text ? JSON.parse(text) as Envelope<T> : undefined } catch { envelope = undefined }
    const error = envelope?.ResponseMetadata?.Error
    const requestId = envelope?.ResponseMetadata?.RequestId
    if (error?.Code || error?.Message) {
      throw new ArkOpenApiError(action, response.status, error.Code, error.Message ?? `${action} failed.`, requestId)
    }
    if (!response.ok || !envelope) {
      throw new ArkOpenApiError(action, response.status, undefined, `${action} failed with HTTP ${response.status}.`, requestId)
    }
    // Some actions (deletes) answer with metadata only; callers check the fields they need.
    return (envelope.Result ?? {}) as T
  }
}
