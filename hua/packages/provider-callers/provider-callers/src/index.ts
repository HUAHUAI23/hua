/** Runtime-neutral HTTP and provider caller contracts shared by Node and Bun. */

import type { ConnectionId, GenTaskId } from '@hua/ids'
import type { ModelKey } from '@hua/contracts'

export { GoogleVeoCaller } from './google-genai/veo.ts'
export {
  VOLCENGINE_SEEDANCE_1_5_PRO_KEY,
  VOLCENGINE_SEEDANCE_1_5_PRO_MODEL,
  VOLCENGINE_SEEDANCE_2_0_FAST_KEY,
  VOLCENGINE_SEEDANCE_2_0_FAST_MODEL,
  VOLCENGINE_SEEDANCE_2_0_KEY,
  VOLCENGINE_SEEDANCE_2_0_MINI_KEY,
  VOLCENGINE_SEEDANCE_2_0_MINI_MODEL,
  VOLCENGINE_SEEDANCE_2_0_MODEL,
  VOLCENGINE_SEEDANCE_2_5_FLASH_KEY,
  VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL,
  VOLCENGINE_SEEDANCE_2_5_KEY,
  VOLCENGINE_SEEDANCE_2_5_MODEL,
  VOLCENGINE_SEEDANCE_KEYS,
  VolcengineArkSeedanceCaller,
  type SeedanceCallerOptions,
} from './volcengine-ark/seedance.ts'

export {
  GOOGLE_GENAI_FORMAT,
  GOOGLE_GENAI_IMAGE_MODELS,
  GOOGLE_GENAI_OFFICIAL_BASE_URL,
  createGoogleGenaiImageCallers,
} from './google-genai/image.ts'

/** Named API format implemented by a provider adapter. */
export type ApiFormat = string & {}

/** A source selected when a generation task is created. */
export type ConnectionSource = 'byok' | 'cloud'

/** Injected HTTP transport. Implementations own fetch, retries, proxying, and tracing. */
export interface HttpTransport {
  /**
   * @param input - Absolute provider URL or a Request accepted by the host runtime.
   * @param init - Standard Fetch API request options.
   * @returns The provider response.
   */
  readonly request: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
}

/** One input media reference attached to a provider task. */
export interface ProviderTaskMedia {
  readonly mediaObjectId: string
  readonly kind: string
  readonly role?: string
  readonly metadata?: {
    readonly mimeType?: string
    readonly hasAlpha?: boolean
    readonly durationSeconds?: number
  }
}

/** Runtime-neutral callback resolving a local media object into a provider-ready HTTPS or data URL. */
export type ProviderMediaResolver = (
  media: ProviderTaskMedia,
  signal?: AbortSignal,
) => Promise<string> | string

/** Provider request context. No Node or Bun API is reachable from this contract. */
export interface ProviderCallContext {
  readonly connectionId: ConnectionId
  readonly source: ConnectionSource
  readonly transport: HttpTransport
  /** Validated endpoint prefix for the adapter's provider-specific path. */
  readonly baseUrl?: string
  /** Resolve a configured relay URL on this route, or defer to the caller's own default. */
  readonly customEndpoint?: (operation: 'imageGeneration' | 'imageEdit' | 'videoCreate' | 'videoQuery' | 'videoCancel', model: string, id?: string) => URL | undefined
  /** The upstream's own model names by model key, for relays that rename models. */
  readonly modelAliases?: Readonly<Record<string, string>>
  /** 连接的普通配置，不含签名器使用的密钥。 */
  readonly settings?: Readonly<Record<string, string>>
  /** Local task identity, never sent automatically to a provider. */
  readonly taskId?: GenTaskId
  /** Stable for the lifetime of one paid submission. */
  readonly submissionToken?: string
  readonly providerTaskId?: string
  readonly signal?: AbortSignal
  readonly headers?: Readonly<Record<string, string>>
  /** Pinned cloud account identity persisted with the task, when `source === 'cloud'`. */
  readonly cloudAccountId?: string
  /** Pinned cloud environment origin persisted with the task, when `source === 'cloud'`. */
  readonly cloudEnvironment?: string
  /** Optional host/gateway callback for resolving input media objects into HTTPS or data URLs. */
  readonly resolveMedia?: ProviderMediaResolver
}

/** A successful provider output reference returned by a caller. */
export interface ProviderOutput {
  readonly url?: string
  readonly mediaObjectId?: string
  /** Logical output slot identifier persisted with the task result. */
  readonly slot?: string
  /** Lowercase hex SHA-256 digest verified before importing into local media storage. */
  readonly sha256?: string
  /** Expiration of the download URL in Unix milliseconds. */
  readonly expiresAt?: number
  readonly bytes?: number
  readonly mimeType?: string
}

/** Result returned after a provider start request or read-only token lookup. */
export interface ProviderStart {
  /** Minimum delay before the next poll, in milliseconds. */
  readonly retryAfterMs?: number
  readonly status: 'succeeded' | 'running' | 'failed' | 'cancelled'
  readonly providerTaskId?: string
  readonly outputs?: readonly ProviderOutput[]
  readonly usage?: Readonly<Record<string, number>>
  readonly errorCode?: string
  readonly errorMessage?: string
  /** True when the gateway is reconciling billing or upstream outcome in the background. */
  readonly reconciling?: boolean
}

/** Result returned by an asynchronous provider poll. */
export interface ProviderPoll {
  /** Minimum delay before the next poll, in milliseconds. */
  readonly retryAfterMs?: number
  readonly status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  readonly providerTaskId: string
  readonly outputs?: readonly ProviderOutput[]
  readonly usage?: Readonly<Record<string, number>>
  readonly errorCode?: string
  readonly errorMessage?: string
  /** True when the gateway accepted a cancellation request (202) that is not yet terminal. */
  readonly cancelPending?: boolean
  /** True when the gateway is reconciling billing or upstream outcome in the background. */
  readonly reconciling?: boolean
}

/** The caller-ready task surface exposed to provider adapters. */
export interface ProviderTask {
  readonly model: ModelKey
  readonly config: Readonly<Record<string, unknown>>
  readonly media: readonly ProviderTaskMedia[]
  readonly mode: 'sync' | 'async'
  readonly pricingInput: Readonly<Record<string, number | string | boolean>>
}

/** One API-format/model implementation. */
export interface ModelCaller {
  readonly format: ApiFormat
  readonly key: ModelKey | '*'
  /** Throw the error `start` would throw for an invalid task, without resolving media or sending a request. */
  readonly validate?: (task: ProviderTask) => void
  /** Start one validated task through the injected transport. */
  readonly start: (task: ProviderTask, context: ProviderCallContext) => Promise<ProviderStart>
  /** Poll an asynchronous task when the provider supports it. */
  readonly poll?: (task: ProviderTask, context: ProviderCallContext) => Promise<ProviderPoll>
  /** Only available on relays with a configured video query path. */
  readonly cancelRelay?: (task: ProviderTask, context: ProviderCallContext) => Promise<void>
  /** Resolve only after the provider confirms cancellation. Reject an unknown outcome. */
  readonly cancel?: (task: ProviderTask, context: ProviderCallContext) => Promise<void>
}

/** Create a transport from an explicitly supplied Fetch implementation. */
export function createHttpTransport(fetchImpl: typeof fetch): HttpTransport {
  return { request: (input, init) => fetchImpl(input, init) }
}

export {
  PROVIDER_ERROR_CODES,
  ProviderCallerError,
  assertNotCancelled,
  parseRetryAfterMs,
  sanitizeProviderCode,
  sanitizeRequestId,
  type ProviderCallerErrorOptions,
  type ProviderErrorCode,
} from './errors.ts'

export {
  VOLCENGINE_ARK_FORMAT,
  VOLCENGINE_ARK_IMAGE_GENERATION_PATH,
  VOLCENGINE_ARK_OFFICIAL_BASE_URL,
  VOLCENGINE_SEEDREAM_5_5_KEY,
  VOLCENGINE_SEEDREAM_5_5_MODEL,
  VOLCENGINE_SEEDREAM_5_PRO_KEY,
  VOLCENGINE_SEEDREAM_5_PRO_MODEL,
  buildVolcengineSeedream55Request,
  buildVolcengineSeedreamProRequest,
  createVolcengineArkSeedream55Caller,
  createVolcengineArkSeedreamCallers,
  createVolcengineArkSeedreamProCaller,
  parseVolcengineSeedream55Response,
  parseVolcengineSeedreamProResponse,
  resolveArkEndpoint,
  sendArkJsonRequest,
  type ArkJsonResponse,
  type VolcengineArkSeedreamCallerOptions,
  type VolcengineSeedream55RequestParams,
  type VolcengineSeedreamProRequestParams,
} from './volcengine-ark/index.ts'
