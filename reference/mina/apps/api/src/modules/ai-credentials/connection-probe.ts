/**
 * The "test connection" check shared by account connections and platform channels: a media
 * upstream is asked, in a fixed order, where it lists models and then where its custom request
 * paths go; a language upstream for validation of an empty chat request, without generating,
 * then its model list if the empty request could not establish authentication.
 * A relay that lists no models is also asked, read-only, about a video task that cannot exist.
 * Neither generates an image or video. Results are stable codes only; an
 * upstream body, URL or secret never leaves this function.
 */
import {
  API_FORMAT_OFFICIAL_BASE_URLS,
  PROVIDER_ENDPOINT_OPERATIONS,
  apiFormatOperations,
  endpointUrl,
  type EndpointCapability,
  type MediaApiFormat,
  type ProviderEndpointOperation,
  type ProviderEndpoints,
} from '@mina/contracts/schemas/provider-endpoints'
import { AI_UPSTREAM_DEFINITIONS, upstreamBaseUrl, upstreamSites, type AiUpstream, type SiteUrls } from '@mina/contracts/schemas/ai-upstreams'
import type { CredentialHttpTransport, SafeCredentialRequest, SafeCredentialResponse } from './credential-http-transport'
import { credentialVerificationFailure } from './credential-errors'
import { providerFailureDetails } from '../../lib/ai/model-errors'

/** A media connection is tested in the API format its upstream speaks; a language one as OpenAI-compatible chat. */
export type ProbeFormat = MediaApiFormat | 'openai_compatible'

export interface ConnectionProbeInput {
  format: ProbeFormat
  apiKey: string
  /** A relay's address; absent on the vendor's own API. Required for `openai_compatible`. */
  baseUrl?: string
  /** A relay's custom request paths, tried after its model-list addresses. */
  endpoints?: ProviderEndpoints
  /** The use a media connection serves; an image connection is never asked about video tasks. Absent: any use of its format. */
  capability?: EndpointCapability
}

export interface ConnectionProbeResult {
  ok: boolean
  errorCode?: string
  discoveredModels: string[]
  latencyMs: number
  diagnostics?: ConnectionProbeDiagnostics
}

type ProbeStage = 'chat' | 'chat_auth' | 'models' | 'models_auth'
export interface ConnectionProbeDiagnostics {
  attempts: { stage: ProbeStage; attempt: number; latencyMs: number; status?: number; errorCode?: string; skipped?: boolean }[]
  failureStage?: ProbeStage
}

// One retry across the entire language probe, with a shared deadline rather than a fresh
// timeout budget for every fallback. Only transport timeouts/disconnects are retried.
const CHAT_PROBE_BUDGET_MS = 60_000
const CHAT_REQUEST_TIMEOUT_MS = 30_000

class ProbeRequestFailure extends Error {
  constructor(readonly stage: ProbeStage, readonly code: string) { super(code) }
}

const stageFailureCode = (failure: ProbeRequestFailure): string => failure.code !== 'AI_PROVIDER_TIMEOUT' || failure.stage === 'chat'
  ? failure.code : `AI_PROVIDER_${failure.stage.toUpperCase()}_TIMEOUT`

const chatProbeRequests = (
  transport: CredentialHttpTransport,
  diagnostics: ConnectionProbeDiagnostics,
  now: () => number,
) => {
  const deadline = now() + CHAT_PROBE_BUDGET_MS
  let retried = false
  return async (stage: ProbeStage, input: SafeCredentialRequest): Promise<SafeCredentialResponse> => {
    for (let attempt = 1; ; attempt++) {
      const remaining = deadline - now()
      if (remaining <= 0) {
        diagnostics.attempts.push({ stage, attempt, latencyMs: 0, errorCode: 'AI_PROVIDER_TIMEOUT', skipped: true })
        throw new ProbeRequestFailure(stage, 'AI_PROVIDER_TIMEOUT')
      }
      const startedAt = now()
      const timeoutMs = Math.min(CHAT_REQUEST_TIMEOUT_MS, remaining)
      try {
        const response = await transport.request({ ...input, timeoutMs, connectTimeoutMs: timeoutMs })
        diagnostics.attempts.push({ stage, attempt, status: response.status, latencyMs: Math.max(0, Math.round(now() - startedAt)) })
        return response
      } catch (error) {
        const code = credentialVerificationFailure(error)
        diagnostics.attempts.push({ stage, attempt, errorCode: code, latencyMs: Math.max(0, Math.round(now() - startedAt)) })
        const transportCode = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
        const transient = code === 'AI_PROVIDER_TIMEOUT'
          || ['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'AI_PROVIDER_CONNECTION_CLOSED', 'EAI_AGAIN'].includes(transportCode)
        if (!retried && transient && now() < deadline) { retried = true; continue }
        throw new ProbeRequestFailure(stage, code)
      }
    }
  }
}
type ChatProbeRequest = ReturnType<typeof chatProbeRequests>

/**
 * A relay that answered every model-list address with 404 or its web site: reachable, key not
 * rejected, but nothing to check it against. Callers report it as a notice, never as a failure.
 */
export const MODELS_UNLISTED = 'AI_PROVIDER_MODELS_UNLISTED'

/** The API answered, but its response does not prove that it checked this key. */
export const AUTH_UNVERIFIED = 'AI_PROVIDER_AUTH_UNVERIFIED'

/** The relay answered, but not on this custom path: it serves no such request. */
export const PATH_NOT_FOUND = 'AI_PROVIDER_PATH_NOT_FOUND'

const isWebPage = (response: SafeCredentialResponse): boolean => {
  const contentType = Object.entries(response.headers).find(([name]) => name.toLowerCase() === 'content-type')?.[1] ?? ''
  return /^\s*(?:text\/html|application\/xhtml\+xml)\b/i.test(contentType)
}

const jsonBody = (response: SafeCredentialResponse): Record<string, unknown> | undefined => {
  try {
    const value: unknown = JSON.parse(Buffer.from(response.body).toString('utf8'))
    return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined
  } catch { return undefined }
}

const failureCode = (status: number, chat: boolean): string =>
  status === 401 ? 'AI_PROVIDER_AUTH_FAILED'
    : status === 403 ? 'AI_PROVIDER_PERMISSION_DENIED'
    : status === 404 ? chat ? 'AI_PROVIDER_CHAT_NOT_FOUND' : 'AI_PROVIDER_MODELS_NOT_FOUND'
    : status === 429 ? 'AI_PROVIDER_RATE_LIMITED'
    : status >= 500 ? 'AI_PROVIDER_SERVER_ERROR'
    : 'AI_PROVIDER_REQUEST_REJECTED'

// A value no upstream knows, so a query can never touch a real task.
const PROBE_PLACEHOLDER = 'mina-connection-test'

/** `task`: the format's own task-query path, asked about a task that cannot exist. */
type MediaAttempt = { kind: 'list'; url: string } | { kind: 'path'; operation: ProviderEndpointOperation } | { kind: 'task' }
/** One attempt's answer: the models it listed, the path it proved live, or why it proved nothing. */
type MediaOutcome = { models: string[] } | { live: true } | { miss: string }

/**
 * Where a media upstream is asked, in order, until one answers. The official API lists its models
 * in one known place. A relay is asked first where most relays list models — its domain's
 * `/v1/models` — then the format's own listing below and beside its address, then the custom
 * request paths themselves, where its requests really go, and last, for a video connection on
 * the format's own query path, a task that cannot exist: a gateway with no model list still
 * checks the key there.
 */
const mediaAttempts = (format: MediaApiFormat, baseUrl: string | undefined, endpoints: ProviderEndpoints, capability: EndpointCapability | undefined): MediaAttempt[] => {
  const nativePath = format === 'google-genai' ? '/v1beta/models' : '/models'
  if (!baseUrl) return [{ kind: 'list', url: `${API_FORMAT_OFFICIAL_BASE_URLS[format]}${nativePath}` }]
  const origin = new URL(baseUrl).origin
  const lists = [...new Set([`${origin}/v1/models`, `${baseUrl}${nativePath}`, `${origin}${nativePath}`])]
  return [
    ...lists.map((url): MediaAttempt => ({ kind: 'list', url })),
    ...PROVIDER_ENDPOINT_OPERATIONS.filter(operation => endpoints[operation]).map((operation): MediaAttempt => ({ kind: 'path', operation })),
    ...capability !== 'image' && apiFormatOperations[format].videoQuery && !endpoints.videoQuery ? [{ kind: 'task' } as const] : [],
  ]
}

const listOutcome = (response: SafeCredentialResponse): MediaOutcome => {
  if (isWebPage(response)) return { miss: 'AI_PROVIDER_ENDPOINT_INVALID' }
  if (response.status < 200 || response.status >= 300) return { miss: failureCode(response.status, false) }
  const payload = jsonBody(response)
  if (!payload || payload.error != null) return { miss: 'AI_PROVIDER_INVALID_RESPONSE' }
  const entries = Array.isArray(payload.data) ? payload.data : Array.isArray(payload.models) ? payload.models : undefined
  if (!entries) return { miss: 'AI_PROVIDER_INVALID_RESPONSE' }
  const field = Array.isArray(payload.data) ? 'id' : 'name'
  // A protected empty list is valid. A catch-all or malformed list is not evidence of authentication.
  if (entries.some(item => !item || typeof item !== 'object' || typeof item[field] !== 'string' || !item[field].trim())) {
    return { miss: 'AI_PROVIDER_INVALID_RESPONSE' }
  }
  return { models: [...new Set(entries.map(item => field === 'name' ? item[field].replace(/^models\//, '') : item[field])
    .filter((model: string) => model.length > 0 && model.length <= 300))].slice(0, 200) }
}

/**
 * A custom path is tried without generating anything: a submission path gets an empty body and a
 * query path a task id that cannot exist. An API error in JSON (a missing prompt, an unknown task)
 * means the path is live and the key got through; its web page, or a plain-text 404/405, means the
 * relay serves no such request.
 */
const pathOutcome = (response: SafeCredentialResponse): MediaOutcome => {
  if (isWebPage(response)) return { miss: 'AI_PROVIDER_ENDPOINT_INVALID' }
  if (response.status === 429) return { miss: 'AI_PROVIDER_RATE_LIMITED' }
  if (response.status >= 500) return { miss: 'AI_PROVIDER_SERVER_ERROR' }
  if (!jsonBody(response) && (response.status === 404 || response.status === 405)) return { miss: PATH_NOT_FOUND }
  return { live: true }
}

const sameAnswer = (a: SafeCredentialResponse, b: SafeCredentialResponse): boolean =>
  a.status === b.status && Buffer.from(a.body).equals(Buffer.from(b.body))

/**
 * A task that cannot exist, looked up on the format's own query path. Only a contrast proves
 * anything: the path must answer in JSON, differently from the paths this host does not serve,
 * and must refuse the same lookup without a key — then the key is what got it through. Anything
 * less proves nothing, so it never turns into a failure.
 */
const taskOutcome = async (
  response: SafeCredentialResponse,
  unserved: readonly SafeCredentialResponse[],
  withoutKey: () => Promise<SafeCredentialResponse>,
): Promise<MediaOutcome> => {
  if (isWebPage(response)) return { miss: 'AI_PROVIDER_ENDPOINT_INVALID' }
  if (response.status === 429 || response.status >= 500 || !jsonBody(response) || unserved.some(other => sameAnswer(other, response))) return { miss: MODELS_UNLISTED }
  const anonymous = await withoutKey()
  return anonymous.status === 401 || anonymous.status === 403 ? { live: true } : { miss: MODELS_UNLISTED }
}

/**
 * Why nothing answered. A custom path that failed is the most specific finding. Otherwise a relay
 * whose every address was its web site is a wrong address, a busy or failing one says so, and one
 * that simply lists no models is only a notice. The official API reports what it said.
 */
const mediaConclusion = (relay: boolean, misses: { kind: MediaAttempt['kind']; code: string }[]): string => {
  if (!relay) return misses[0]?.code ?? 'AI_PROVIDER_UNAVAILABLE'
  const path = misses.find(miss => miss.kind === 'path')
  if (path) return path.code
  if (misses.every(miss => miss.code === 'AI_PROVIDER_ENDPOINT_INVALID')) return 'AI_PROVIDER_ENDPOINT_INVALID'
  const transient = misses.find(miss => miss.kind === 'list' && (miss.code === 'AI_PROVIDER_RATE_LIMITED' || miss.code === 'AI_PROVIDER_SERVER_ERROR'))
  return transient?.code ?? MODELS_UNLISTED
}

const probeMedia = async (
  transport: CredentialHttpTransport,
  format: MediaApiFormat,
  apiKey: string,
  baseUrl: string | undefined,
  endpoints: ProviderEndpoints,
  capability: EndpointCapability | undefined,
  latency: () => number,
): Promise<ConnectionProbeResult> => {
  const headers = { ...(format === 'google-genai' ? { 'x-goog-api-key': apiKey } : { authorization: `Bearer ${apiKey}` }), accept: 'application/json' }
  const misses: { kind: MediaAttempt['kind']; code: string }[] = []
  // What the host answers where it lists nothing: a task lookup answering the same is not served either.
  const unserved: SafeCredentialResponse[] = []
  const taskUrl = () => endpointUrl(format, 'videoQuery', baseUrl!, {}, { id: PROBE_PLACEHOLDER })
  const send = (attempt: MediaAttempt) => {
    if (attempt.kind === 'list') return transport.request({ url: attempt.url, headers })
    if (attempt.kind === 'task') return transport.request({ url: taskUrl(), headers })
    const url = endpointUrl(format, attempt.operation, baseUrl!, endpoints, { model: PROBE_PLACEHOLDER, id: PROBE_PLACEHOLDER })
    return attempt.operation === 'videoQuery'
      ? transport.request({ url, headers })
      : transport.request({ url, method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: '{}' })
  }
  for (const attempt of mediaAttempts(format, baseUrl, endpoints, capability)) {
    const response = await send(attempt)
    // A rejected key is conclusive wherever it is said; nothing further can change it.
    if (response.status === 401 || response.status === 403) return { ok: false, errorCode: failureCode(response.status, false), discoveredModels: [], latencyMs: latency() }
    const outcome = attempt.kind === 'list' ? listOutcome(response)
      : attempt.kind === 'task' ? await taskOutcome(response, unserved, () => transport.request({ url: taskUrl(), headers: { accept: 'application/json' } }))
      : pathOutcome(response)
    if (attempt.kind === 'list' && response.status === 404) unserved.push(response)
    if ('models' in outcome) return { ok: true, discoveredModels: outcome.models, latencyMs: latency() }
    if ('live' in outcome) return { ok: true, discoveredModels: [], latencyMs: latency() }
    misses.push({ kind: attempt.kind, code: outcome.miss })
  }
  return { ok: false, errorCode: mediaConclusion(Boolean(baseUrl), misses), discoveredModels: [], latencyMs: latency() }
}

/** Recognize an API refusal, never a web page or a JSON catch-all for unknown paths. */
const chatApiRefusal = (response: SafeCredentialResponse): boolean => {
  if (response.status < 400 || response.status >= 500 || response.status === 401) return false
  const error = jsonBody(response)?.error
  if (!error || typeof error !== 'object' || Array.isArray(error)) return false
  // Billing and model availability belong to real calls, not connection verification. Only
  // accept these API refusals when the authentication control below proves the key got through.
  const { permanentCode } = providerFailureDetails({ statusCode: response.status, responseBody: Buffer.from(response.body).toString('utf8') })
  if (permanentCode === 'AI_PROVIDER_QUOTA_EXHAUSTED' || permanentCode === 'AI_MODEL_INVALID') return true
  if (response.status !== 400 && response.status !== 422) return false
  const { code, message, param } = error as Record<string, unknown>
  return code === 'MissingParameter' || code === 'missing_required_parameter'
    || ((param === 'model' || param === 'messages') && typeof message === 'string')
    || (typeof message === 'string' && /\b(?:model|messages)\b|模型|消息/i.test(message)
      && /required|missing|must|provide|empty|blank|缺少|必填|为空|不能为空/i.test(message))
}

/**
 * Model-restricted gateways can check access to the absent model before validating the empty
 * request. This says nothing about the key's access to a real model. A protected model list may
 * prove authentication instead; an unrelated 403 (account/region/WAF) must remain a refusal.
 */
const chatModelPermissionRefusal = (response: SafeCredentialResponse): boolean => {
  if (response.status !== 403) return false
  const error = jsonBody(response)?.error
  if (!error || typeof error !== 'object' || Array.isArray(error)) return false
  const { code, message } = error as Record<string, unknown>
  return code === 'model_not_allowed' || code === 'model_access_denied'
    || (typeof message === 'string' && /\bmodel\b|模型/i.test(message)
      && /not allowed|no permission|permission denied|access denied|access.{0,20}denied|无权|没有权限|无权限/i.test(message))
}

/**
 * Some gateways reject an empty chat request in their own format, or validate parameters before
 * authentication. Their optional model list can prove the key instead, but only on this same
 * base URL and only when an anonymous request is rejected. A public list proves nothing about
 * a key; a missing list must not undo what the chat endpoint already established.
 */
const chatModelListAuthenticates = async (
  send: ChatProbeRequest,
  baseUrl: string,
  apiKey: string,
): Promise<boolean> => {
  const url = new URL('models', `${baseUrl}/`).toString()
  const headers = { accept: 'application/json' }
  const response = await send('models', { url, headers: { ...headers, authorization: `Bearer ${apiKey}` } })
  if (response.status === 429 || response.status >= 500) throw new ProbeRequestFailure('models', failureCode(response.status, false))
  if (!('models' in listOutcome(response))) return false
  const anonymous = await send('models_auth', { url, headers })
  if (anonymous.status === 429 || anonymous.status >= 500) throw new ProbeRequestFailure('models_auth', failureCode(anonymous.status, false))
  return anonymous.status === 401 && !isWebPage(anonymous)
}

/**
 * No model and no messages: this request cannot generate. A validation error only proves
 * authentication when the same request without the key is refused as unauthenticated.
 * If this is inconclusive, try the same base URL's protected model list. Neither path ever
 * selects a model. If no authentication check is conclusive, keep the connection unverified.
 */
const probeChat = async (
  transport: CredentialHttpTransport,
  input: ConnectionProbeInput,
  baseUrl: string | undefined,
  latency: () => number,
  now: () => number,
): Promise<ConnectionProbeResult> => {
  const url = new URL('chat/completions', `${baseUrl ?? ''}/`).toString()
  const headers = { accept: 'application/json', 'content-type': 'application/json' }
  const request = { url, method: 'POST' as const, body: '{}' }
  const diagnostics: ConnectionProbeDiagnostics = { attempts: [] }
  const send = chatProbeRequests(transport, diagnostics, now)
  const result = (errorCode?: string, failureStage?: ProbeStage): ConnectionProbeResult => ({
    ok: !errorCode, ...(errorCode ? { errorCode } : {}), discoveredModels: [], latencyMs: latency(),
    diagnostics: { ...diagnostics, ...(failureStage ? { failureStage } : {}) },
  })
  try {
    const response = await send('chat', { ...request, headers: { ...headers, authorization: `Bearer ${input.apiKey}` } })
    if (isWebPage(response)) return result('AI_PROVIDER_ENDPOINT_INVALID', 'chat')
    const recognized = chatApiRefusal(response)
    let controlFailure: ProbeRequestFailure | undefined
    if (recognized) {
      try {
        const anonymous = await send('chat_auth', { ...request, headers })
        // A 403 may be a permission or regional restriction, so only a clear 401 proves the contrast.
        if (anonymous.status === 401 && !isWebPage(anonymous)) return result()
        if (anonymous.status === 429 || anonymous.status >= 500) controlFailure = new ProbeRequestFailure('chat_auth', failureCode(anonymous.status, true))
      } catch (error) {
        // A protected model list can still prove authentication, but must not hide this
        // transport error when that fallback is inconclusive as well.
        if (!(error instanceof ProbeRequestFailure)) throw error
        controlFailure = error
      }
    }
    // Only model/parameter refusals can use this fallback. Do not conceal bad addresses,
    // rejected keys, account/region restrictions, rate limits or outages with another API.
    const unknownValidation = (response.status === 400 || response.status === 422) && Boolean(jsonBody(response)?.error)
    const modelPermission = chatModelPermissionRefusal(response)
    if (baseUrl && (recognized || unknownValidation || modelPermission)
      && await chatModelListAuthenticates(send, baseUrl, input.apiKey)) return result()
    if (controlFailure) throw controlFailure
    return result(recognized || modelPermission ? AUTH_UNVERIFIED : response.status >= 200 && response.status < 300
      ? 'AI_PROVIDER_INVALID_CHAT_RESPONSE' : failureCode(response.status, true), 'chat')
  } catch (error) {
    if (!(error instanceof ProbeRequestFailure)) throw error
    return result(stageFailureCode(error), error.stage)
  }
}

/**
 * The models an OpenAI-compatible address lists for a key, to pick a language model from. Ids
 * only; a failure is a stable code, never the upstream's body.
 */
export const listUpstreamModels = async (
  transport: CredentialHttpTransport,
  baseUrl: string,
  apiKey: string,
): Promise<{ models: string[]; errorCode?: string }> => {
  try {
    const response = await transport.request({ url: `${baseUrl.replace(/\/+$/, '')}/models`, headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' } })
    if (response.status < 200 || response.status >= 300) return { models: [], errorCode: failureCode(response.status, false) }
    const outcome = listOutcome(response)
    return 'models' in outcome ? { models: [...outcome.models].sort((a, b) => a.localeCompare(b)) } : { models: [], errorCode: 'miss' in outcome ? outcome.miss : 'AI_PROVIDER_INVALID_RESPONSE' }
  } catch (failure) {
    return { models: [], errorCode: credentialVerificationFailure(failure) }
  }
}

/**
 * Where a media connection is tested: nowhere special on the vendor's own API (its listing), at
 * its one address on a relay, or at every site of a relay that the connection's models use — a
 * relay that serves images and videos from different hosts must answer on both.
 */
export const mediaProbeAddresses = (upstream: AiUpstream, provider: string, input: { baseUrl?: string | undefined; siteUrls?: SiteUrls | undefined; models: readonly string[] }): (string | undefined)[] => {
  if (AI_UPSTREAM_DEFINITIONS[upstream].kind === 'official') return [undefined]
  const sites = upstreamSites(upstream, provider)
  if (!sites.length) return [upstreamBaseUrl(upstream, provider, input.baseUrl)]
  const used = sites.filter(site => !input.models.length || site.models.some(model => input.models.includes(model)))
  return (used.length ? used : sites).map(site => upstreamBaseUrl(upstream, provider, undefined, site.models[0], input.siteUrls))
}

/** Tests each address in turn; the first that fails is the answer, and every one must pass. */
export const probeMediaAddresses = async (
  transport: CredentialHttpTransport,
  input: Omit<ConnectionProbeInput, 'baseUrl'> & { addresses: (string | undefined)[] },
): Promise<ConnectionProbeResult> => {
  const { addresses, ...rest } = input
  const models = new Set<string>()
  let latencyMs = 0
  for (const address of addresses) {
    const result = await probeConnection(transport, { ...rest, ...(address ? { baseUrl: address } : {}) })
    latencyMs += result.latencyMs
    if (!result.ok) return { ...result, latencyMs }
    for (const model of result.discoveredModels) models.add(model)
  }
  return { ok: true, discoveredModels: [...models].slice(0, 200), latencyMs }
}

export const probeConnection = async (
  transport: CredentialHttpTransport,
  input: ConnectionProbeInput,
  now: () => number = Date.now,
): Promise<ConnectionProbeResult> => {
  const startedAt = now()
  const latency = () => Math.max(0, Math.round(now() - startedAt))
  const baseUrl = input.baseUrl?.replace(/\/+$/, '') || undefined
  try {
    return input.format === 'openai_compatible'
      ? await probeChat(transport, input, baseUrl, latency, now)
      : await probeMedia(transport, input.format, input.apiKey, baseUrl, input.endpoints ?? {}, input.capability, latency)
  } catch (failure) {
    return { ok: false, errorCode: credentialVerificationFailure(failure), discoveredModels: [], latencyMs: latency() }
  }
}
