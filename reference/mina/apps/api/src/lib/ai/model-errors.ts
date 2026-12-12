import { AiFailureDetailsSchema, isModelUnavailableFailure, type AiFailureDetails } from '@mina/contracts/schemas/model-call'
import { observeModelResponse } from './model-call-observer'
import { createHash } from 'node:crypto'
import { failureIdentity, inheritFailureIdentity } from './failure-identity'
import { redactUpstreamText } from './upstream-redaction'
import { HttpError } from '../http/http-error'

const carriedFailureDetails = new WeakMap<object, AiFailureDetails>()

/** Trusted local wrappers can carry evidence without exposing a raw cause. */
export function inheritModelFailureEvidence<T extends object>(source: unknown, target: T): T {
  carriedFailureDetails.set(target, modelFailureDetails(source))
  return inheritFailureIdentity(source, target)
}

/** Records whose account the failed call ran on, so the author is told who can fix it. */
export function attributeModelFailure<T>(error: T, credentialSource: NonNullable<AiFailureDetails['credentialSource']>): T {
  if (error && typeof error === 'object') carriedFailureDetails.set(error, { ...modelFailureDetails(error), credentialSource })
  return error
}

/**
 * Mina's own refusals (a membership quota, a missing credential) are application errors, never
 * evidence of what an upstream said: their status and code are ours, not the provider's.
 */
export const isApplicationRefusal = (error: unknown): boolean => error instanceof HttpError

/** Stable failures shared by both workbenches. Never infer success from valid-looking partial text. */
export type ModelFailureCode =
  | 'AI_OUTPUT_EMPTY' | 'AI_OUTPUT_INCOMPLETE' | 'AI_OUTPUT_LIMIT' | 'AI_OUTPUT_FILTERED'
  | 'AI_PROVIDER_QUOTA_EXHAUSTED' | 'AI_PROVIDER_ACCESS_DENIED'
  | 'AI_PROVIDER_TIMEOUT' | 'AI_RETRY_BUDGET_EXHAUSTED'
  | 'AI_PROVIDER_RATE_LIMITED' | 'AI_PROVIDER_AUTH_FAILED' | 'AI_PROVIDER_NETWORK'
  | 'AI_PROVIDER_UNAVAILABLE' | 'AI_MODEL_INVALID' | 'AI_CONTEXT_TOO_LARGE'
  | 'AI_RESPONSE_PERSIST_FAILED'
  /** The model rejected the output limit and every adapted value; see ProviderRequestHints. */
  | 'AI_OUTPUT_LIMIT_REJECTED'
  /** The upstream answered a 4xx for a reason we cannot name more precisely. */
  | 'AI_PROVIDER_REQUEST_REJECTED'
  /** A provider failure with no more specific classification; outcome remains uncertain. */
  | 'AI_PROVIDER_REQUEST_FAILED'
  /**
   * The upstream answered 2xx with a web page: the base URL points at a site, not at its API (a
   * missing `/v1`, a path with the wrong case). Nothing was generated, so another channel may try.
   */
  | 'AI_PROVIDER_ENDPOINT_INVALID'
  /** Text had started to arrive when the stream ended without saying it was done. */
  | 'AI_OUTPUT_INTERRUPTED'

export class ModelCallError extends Error {
  constructor(readonly code: ModelFailureCode, readonly details: Record<string, string | number> = {}) {
    super(`${code}${Object.keys(details).length ? `: ${JSON.stringify(details)}` : ''}`)
    this.name = code
  }
}

/**
 * Only `length` means the answer outgrew the output limit. Any other unfinished stream — one that
 * closed without a finish reason, or never carried an event at all — is the upstream breaking off,
 * which a retry or a connection fix addresses and a shorter request does not.
 */
export function assertCompleteModelOutput(text: string, finishReason: string | undefined, maxCharacters?: number, allowToolCalls = false): void {
  const details = { finishReason: finishReason ?? 'missing', receivedCharacters: text.length }
  if (finishReason === 'content-filter') throw new ModelCallError('AI_OUTPUT_FILTERED', details)
  if (finishReason === 'length') throw new ModelCallError('AI_OUTPUT_INCOMPLETE', details)
  if (allowToolCalls && finishReason === 'tool-calls') {
    assertModelOutputSize(text, maxCharacters)
    return
  }
  if (!text.trim()) throw new ModelCallError('AI_OUTPUT_EMPTY', details)
  if (finishReason !== 'stop') throw new ModelCallError('AI_OUTPUT_INTERRUPTED', details)
  assertModelOutputSize(text, maxCharacters)
}

const WEB_PAGE_TYPE = /^\s*(?:text\/html|application\/xhtml\+xml)\b/i

/** A 2xx web page where an API answer belongs: relays serve their site for any unknown path. */
export const isWebPageResponse = (response: Pick<Response, 'ok' | 'headers'>): boolean =>
  response.ok && WEB_PAGE_TYPE.test(response.headers.get('content-type') ?? '')

/** The failure for a web page answer; its body is released, it is never read. */
export async function endpointInvalidFailure(response: Response): Promise<ModelCallError> {
  await response.body?.cancel().catch(() => undefined)
  return new ModelCallError('AI_PROVIDER_ENDPOINT_INVALID', { httpStatus: response.status })
}

/** Error bodies are small; a larger one is cut rather than buffered whole. */
const MAX_REDACTED_ERROR_BODY_BYTES = 64 * 1024

/**
 * An error answer with `secrets` masked out of its body, so nothing the SDK builds from it (its
 * message, its `responseBody`) can repeat the key that sent the request. Headers are kept: the
 * retry delay and request id live there.
 */
async function withoutSecrets(response: Response, secrets: readonly string[]): Promise<Response> {
  const bytes = new Uint8Array(await response.arrayBuffer())
  const body = redactUpstreamText(new TextDecoder().decode(bytes.subarray(0, MAX_REDACTED_ERROR_BODY_BYTES)), secrets)
  const headers = new Headers(response.headers)
  headers.delete('content-length')
  headers.delete('content-encoding')
  return new Response(body, { status: response.status, statusText: response.statusText, headers })
}

/**
 * Turns a web page answer into {@link endpointInvalidFailure} before a provider client tries to
 * read it as an API response, where it would parse as an empty stream. With `secrets` (the key the
 * connection sends), an error answer's body is scrubbed of them before anything reads it.
 */
export const rejectWebPageResponses = (inner: typeof fetch, secrets: readonly (string | undefined)[] = []): typeof fetch => {
  const known = secrets.filter((secret): secret is string => Boolean(secret?.trim()))
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const response = await inner(input, init)
    if (isWebPageResponse(response)) throw await endpointInvalidFailure(response)
    return observeModelResponse(!response.ok && known.length ? await withoutSecrets(response, known) : response)
  }) as typeof fetch
}

export function assertModelOutputSize(text: string, maxCharacters?: number): void {
  if (maxCharacters !== undefined && text.length > maxCharacters) {
    throw new ModelCallError('AI_OUTPUT_LIMIT', { receivedCharacters: text.length, maxCharacters })
  }
}

/**
 * What an upstream's rejection says about the request's own size, as numbers and flags only. It
 * lets a channel adapt the output limit and retry a request that was provably not accepted.
 */
export interface ProviderRequestHints {
  /** The output-limit value itself was rejected (too large, out of range). */
  outputLimitRejected?: boolean
  /** Numbers the rejection quoted next to the output limit; the allowed one is among them. */
  limitCandidates?: number[]
  /** The upstream wants `max_completion_tokens` instead of `max_tokens`. */
  tokenParameterRejected?: boolean
  /** Optional request fields the upstream named in its rejection; the call goes again without them. */
  optionalParametersRejected?: string[]
  /** "maximum context length is N": the model's whole window. */
  contextWindow?: number
  /** The prompt's size as the upstream counted it, when it said so. */
  promptTokens?: number
}

const outputParameter = String.raw`(?:max_tokens|max_completion_tokens|max_output_tokens|maxoutputtokens|max_new_tokens|max[ _-]?output[ _-]?tokens|completion tokens|output tokens|输出\s*(?:token|长度)|最大输出)`
const limitWords = String.raw`(?:too large|too big|too high|too many|exceed|must be|should be|less than|<=|at most|maximum|range|greater than|cannot be|is invalid|invalid value|not be larger|不能(?:大于|超过)|超过|超出|范围|上限)`
const outputLimitPattern = new RegExp(`${outputParameter}.{0,120}${limitWords}|${limitWords}.{0,60}${outputParameter}`)
const tokenParameterPattern = /(?:unsupported|not supported|unrecognized|unknown|not allowed).{0,40}max_tokens|max_tokens.{0,80}(?:not supported|unsupported|use .?max_completion_tokens)|use .?max_completion_tokens/
const providerCodePattern = /^[a-z][a-z0-9_.:-]{1,63}$/i
const notSentNetworkCodes = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ConnectionRefused', 'FailedToOpenSocket',
  'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN'])
const networkCodes = new Set([...notSentNetworkCodes, 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ConnectionClosed',
  'AI_PROVIDER_CONNECTION_CLOSED', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET'])

const integers = (text: string): number[] => [...text.matchAll(/\d[\d,_]*/g)]
  .map(match => Number(match[0].replace(/[,_]/g, ''))).filter(value => Number.isSafeInteger(value) && value >= 256)

/**
 * Request fields the platform adds only as hints (cache routing, reasoning effort). An upstream that
 * names one in a rejection does not take it; the request is whole without it.
 */
export const OPTIONAL_REQUEST_PARAMETERS = ['prompt_cache_key', 'reasoning_effort'] as const

const requestHintsFrom = (text: string, inherited?: ProviderRequestHints): ProviderRequestHints | undefined => {
  const hints: ProviderRequestHints = { ...inherited }
  if (tokenParameterPattern.test(text)) hints.tokenParameterRejected = true
  const optional = OPTIONAL_REQUEST_PARAMETERS.filter(name => text.toLowerCase().includes(name))
  if (optional.length) hints.optionalParametersRejected = [...new Set([...(hints.optionalParametersRejected ?? []), ...optional])]
  const window = text.match(/maximum (?:context|input) (?:length|window)(?: of this model)? is (\d[\d,]*)/) ?? text.match(/context (?:length|window)(?: limit)?(?: is| of|:)? (\d[\d,]*)/)
  if (window) hints.contextWindow = Number(window[1]!.replace(/,/g, ''))
  const prompt = text.match(/(\d[\d,]*) (?:input tokens|tokens? in (?:the )?(?:messages|prompt)|in the messages)/)
    ?? text.match(/(?:messages|prompt|input) (?:resulted in|has|contains|is) (\d[\d,]*) tokens/)
  if (prompt) hints.promptTokens = Number(prompt[1]!.replace(/,/g, ''))
  const output = text.match(outputLimitPattern)
  if (output && !hints.tokenParameterRejected) {
    hints.outputLimitRejected = true
    // The quoted numbers sit next to the parameter; a prompt size or window is not an output limit.
    const around = text.slice(Math.max(0, output.index! - 40), output.index! + output[0].length + 120)
    const candidates = integers(around).filter(value => value !== hints.contextWindow && value !== hints.promptTokens)
    if (candidates.length) hints.limitCandidates = [...new Set([...(hints.limitCandidates ?? []), ...candidates])].slice(0, 8)
  }
  return Object.keys(hints).length ? hints : undefined
}

/** A rejection caused by the output reservation, not by the input: adapting the limit fixes it. */
export const outputInducedRejection = (hints: ProviderRequestHints | undefined): boolean => Boolean(hints && (hints.outputLimitRejected
  || hints.tokenParameterRejected
  || (hints.contextWindow !== undefined && hints.promptTokens !== undefined && hints.promptTokens < hints.contextWindow)))

/** Only inspect bounded error metadata, never prompts, request bodies or credentials. */
export function providerFailureDetails(error: unknown, now = Date.now()): {
  status?: number; retryAfterMs?: number; requestId?: string; permanentCode?: ModelFailureCode
  providerCode?: string; requestHints?: ProviderRequestHints; networkCode?: string; messageCode?: ModelFailureCode
  /** The upstream said it was too busy to take the request (overloaded, every line busy): nothing was generated. */
  upstreamDeclined?: boolean
} {
  const seen = new Set<object>()
  const messages: string[] = []
  let status: number | undefined, retryAfterMs: number | undefined, requestId: string | undefined
  let providerCode: string | undefined, inheritedHints: ProviderRequestHints | undefined
  let networkCode: string | undefined
  let inheritedMessageCode: ModelFailureCode | undefined
  let inheritedDeclined = false
  const messageCodes: readonly string[] = ['AI_PROVIDER_AUTH_FAILED', 'AI_MODEL_INVALID', 'AI_PROVIDER_TIMEOUT',
    'AI_CONTEXT_TOO_LARGE', 'AI_PROVIDER_RATE_LIMITED', 'AI_PROVIDER_NETWORK', 'AI_PROVIDER_UNAVAILABLE', 'AI_OUTPUT_INTERRUPTED']
  const codeFrom = (value: unknown) => {
    if (providerCode === undefined && typeof value === 'string' && providerCodePattern.test(value) && !value.startsWith('AI_')) providerCode = value
  }
  const bodyCodes = (body: string) => {
    try {
      const parsed = JSON.parse(body) as { error?: { code?: unknown; type?: unknown } | string; code?: unknown; type?: unknown }
      const nested = typeof parsed.error === 'object' && parsed.error ? parsed.error : undefined
      for (const value of [nested?.code, nested?.type, parsed.code, parsed.type]) codeFrom(value)
    } catch { /* A non-JSON body names no provider code. */ }
  }
  const visit = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || seen.has(node) || depth > 4 || isApplicationRefusal(node)) return
    seen.add(node)
    const value = node as Record<string, unknown>
    // A BYOK sanitizer carries only the inferred enum, never its source text.
    if (typeof value.messageCode === 'string' && messageCodes.includes(value.messageCode)) {
      inheritedMessageCode ??= value.messageCode as ModelFailureCode
    }
    if (value.upstreamDeclined === true) inheritedDeclined = true
    for (const candidate of [value.code, value.networkCode]) {
      if (typeof candidate === 'string' && networkCodes.has(candidate)) networkCode ??= candidate
    }
    for (const key of ['statusCode', 'status']) {
      const raw = value[key]
      const candidate = typeof raw === 'string' && /^[1-5]\d{2}$/.test(raw) ? Number(raw) : raw
      if (status === undefined && typeof candidate === 'number' && Number.isInteger(candidate) && candidate >= 100 && candidate <= 599) status = candidate
    }
    for (const key of ['message', 'code', 'type', 'responseBody', 'statusText', 'detail', 'permanentCode']) {
      if (typeof value[key] === 'string') messages.push(value[key].slice(0, 16_384))
    }
    if (typeof value.providerCode === 'string') codeFrom(value.providerCode)
    if (typeof value.responseBody === 'string') bodyCodes(value.responseBody)
    // Our own error objects and SDK `data` both nest the upstream error as { code, type }.
    for (const key of ['code', 'type']) codeFrom(value[key])
    if (value.requestHints && typeof value.requestHints === 'object') inheritedHints = { ...inheritedHints, ...value.requestHints as ProviderRequestHints }
    for (const candidate of [value.responseHeaders, value.headers]) {
      if (!candidate || typeof candidate !== 'object') continue
      try {
        const headers = new Headers(candidate as ConstructorParameters<typeof Headers>[0])
        const after = headers.get('retry-after')
        if (after) {
          const delay = /^\d+(?:\.\d+)?$/.test(after) ? Number(after) * 1000 : Date.parse(after) - now
          if (Number.isFinite(delay) && delay >= 0) retryAfterMs = Math.max(retryAfterMs ?? 0, Math.ceil(delay))
        }
        const id = headers.get('x-request-id') ?? headers.get('request-id')
        if (id && /^[\w.:/-]{1,200}$/.test(id)) requestId = id
      } catch { /* Malformed upstream headers do not hide the original failure. */ }
    }
    if (typeof value.retryAfterMs === 'number' && Number.isFinite(value.retryAfterMs) && value.retryAfterMs >= 0) {
      retryAfterMs = Math.max(retryAfterMs ?? 0, value.retryAfterMs)
    }
    for (const key of ['cause', 'error', 'response', 'data', 'lastError']) visit(value[key], depth + 1)
  }
  visit(error, 0)
  const text = [...messages, providerCode ?? ''].join(' ').toLowerCase()
  const requestHints = status !== 429 ? requestHintsFrom(text, inheritedHints) : inheritedHints
  // A per-minute/per-day quota resets; billing exhaustion requires intervention.
  const temporaryQuota = /per[_ /-]?(?:minute|second|day)|requests?[_ /-]?(?:per|limit)|tokens?[_ /-]?(?:per|limit)|rate[_ ]limit|retry(?:delay| after)|每(?:分钟|秒|日|天)/.test(text)
  // An unpaid account (HTTP 402, 蘑菇云's `insufficient_balance`, new-api's `insufficient_user_quota`, a gateway's "account is in arrears") is the same stop.
  const permanentCode = status === 402 || /insufficient[_ ](?:user[_ ])?quota|insufficient[_ ]balance|billing[_ ]hard[_ ]limit|payment required|余额不足|欠费|in arrears|account.{0,20}overdue|(?:credit|balance).{0,30}(?:exhausted|insufficient)/.test(text)
    || (!temporaryQuota && /quota[_ ]exhausted|exceeded.{0,30}(?:quota|credit|balance)|quota.{0,30}(?:exhausted|insufficient)|配额(?:已)?耗尽/.test(text))
    ? 'AI_PROVIDER_QUOTA_EXHAUSTED' as const
    : isModelUnavailableFailure(undefined, { providerCode }) ? 'AI_MODEL_INVALID' as const
    : /ai_output_filtered|sensitive[_ -]words[_ -]detected|content[_ -](?:policy[_ -]violation|filter(?:ed)?|blocked)|responsibleaipolicyviolation/.test(text)
      ? 'AI_OUTPUT_FILTERED' as const
    : (status === 403 && !/api[_ ]key|unauthorized|invalid[_ ]token/.test(text)) || /not eligible|ineligible|eligibility|account.{0,30}(?:suspended|disabled|not (?:allowed|authorized))|permission[_ ]denied|access[_ ]denied|model.{0,30}access|资格|账号.{0,12}(?:禁用|封禁)/.test(text)
      ? 'AI_PROVIDER_ACCESS_DENIED' as const
      // Checked before the context wording: "maximum context length ... you requested N in the completion" is the output's doing.
      : status !== 429 && requestHints?.tokenParameterRejected ? 'AI_PROVIDER_REQUEST_REJECTED' as const
        : status !== 429 && outputInducedRejection(requestHints) ? 'AI_OUTPUT_LIMIT_REJECTED' as const
          : (status !== 429 && /ai_context_too_large|context[_ -](?:length|window)[_ -]exceeded|maximum context length|(?:input|prompt)[_ -]too[_ -](?:long|large)|input[_ -]token[_ -]limit[_ -]exceeded|too many input tokens|(?:input|prompt).{0,60}(?:exceeds?|exceeded).{0,30}(?:token|context)|(?:输入|上下文).{0,20}(?:过长|超出|超过)/.test(text))
            ? 'AI_CONTEXT_TOO_LARGE' as const : undefined
  // Final classification also accepts recognizable nested SDK messages. Keep
  // this separate from knownModelFailure: protocol fallback/resend decisions
  // must not change just because the final display has a better category.
  const interrupted = INTERRUPTED_WORDS.test(text)
  // Relays word an exhausted upstream as busy or overloaded; that answer says the request was not taken.
  const declined = !interrupted && (inheritedDeclined || DECLINED_WORDS.test(text))
  const messageCode: ModelFailureCode | undefined = /invalid[_ -](?:api[_ -]?key|token)|incorrect[_ -]api[_ -]?key|unauthorized|authentication[_ -]failed/.test(text)
    ? 'AI_PROVIDER_AUTH_FAILED'
    : /model.{0,80}(?:not[_ -]found|does not exist)/.test(text) ? 'AI_MODEL_INVALID'
      : /timeout|timed out/.test(text) ? 'AI_PROVIDER_TIMEOUT'
        : /context.{0,40}(?:length|window|too large)/.test(text) ? 'AI_CONTEXT_TOO_LARGE'
          : /rate[_ -]limit|too many requests/.test(text) ? 'AI_PROVIDER_RATE_LIMITED'
            : interrupted ? 'AI_OUTPUT_INTERRUPTED'
              : declined || UNAVAILABLE_WORDS.test(text) ? 'AI_PROVIDER_UNAVAILABLE'
                : /fetch failed|network|econnreset|enotfound|socket/.test(text) ? 'AI_PROVIDER_NETWORK' : inheritedMessageCode
  return { ...(status !== undefined ? { status } : {}), ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    ...(requestId ? { requestId } : {}), ...(permanentCode ? { permanentCode } : {}),
    ...(providerCode ? { providerCode: providerCode.toLowerCase() } : {}), ...(requestHints ? { requestHints } : {}),
    ...(networkCode ? { networkCode } : {}), ...(messageCode ? { messageCode } : {}),
    ...(declined && messageCode !== 'AI_PROVIDER_RATE_LIMITED' ? { upstreamDeclined: true } : {}) }
}

/**
 * An upstream (or the relay in front of it) saying it had no capacity for the request: OpenAI's
 * "servers are currently overloaded", a relay's "all lines for this model are temporarily busy".
 * Such an answer is a refusal, not a generation that broke: nothing was produced or billed.
 */
const DECLINED_WORDS = /overloaded|over[_ ]capacity|at capacity|no capacity|(?:temporarily|currently) busy|(?:lines?|channels?|accounts?|upstreams?|servers?|service|model)\b.{0,60}\b(?:are|is) (?:all )?(?:temporarily |currently )?busy|no available (?:channel|account|line|upstream)s?|server[_ ]is[_ ]busy|繁忙|过载|满载|无可用(?:渠道|账号|线路|上游)/
/** The service said it is down for now; whether it had started on the request is not said. */
const UNAVAILABLE_WORDS = /(?:temporarily|currently) unavailable|service unavailable|暂时不可用|服务不可用/
/** Output had begun when the upstream's line dropped; a repeat is a second generation. */
const INTERRUPTED_WORDS = /stream (?:was )?interrupted|(?:line|connection|stream) (?:was )?dropped|after output (?:had )?started|cannot be resumed|中途断开|(?:流|输出)中断/

export function knownModelFailure(error: unknown): ModelCallError | undefined {
  if (isApplicationRefusal(error)) return undefined
  // SDK transport wrappers can put our connection deadline in `cause`; retain its proven
  // phase/outcome instead of reclassifying it from a generic wrapper message.
  const seen = new Set<object>()
  let cause: unknown = error
  for (let depth = 0; cause && typeof cause === 'object' && depth <= 4 && !seen.has(cause); depth++) {
    if (cause instanceof ModelCallError) return cause
    seen.add(cause)
    cause = 'cause' in cause ? cause.cause : undefined
  }
  const details = providerFailureDetails(error)
  const status = details.status
  const value = error instanceof Error ? `${error.name} ${error.message}`.toLowerCase() : ''
  const code = details.permanentCode
    ?? (status === 401 || status === 403 ? 'AI_PROVIDER_AUTH_FAILED'
      : status === 429 ? 'AI_PROVIDER_RATE_LIMITED'
      : status === 408 || status === 504 ? 'AI_PROVIDER_TIMEOUT'
      : details.networkCode ? 'AI_PROVIDER_NETWORK'
      : /timeout|timed out/.test(value) ? 'AI_PROVIDER_TIMEOUT'
      : status === 413 || /context.{0,40}(?:length|window|too large)/.test(value) ? 'AI_CONTEXT_TOO_LARGE'
      : status === 404 ? 'AI_MODEL_INVALID'
      : status !== undefined && status >= 500 ? 'AI_PROVIDER_UNAVAILABLE'
      : /fetch failed|network|econnreset|enotfound|socket/.test(value) ? 'AI_PROVIDER_NETWORK' : undefined)
  const notSent = details.networkCode !== undefined && (notSentNetworkCodes.has(details.networkCode) || details.networkCode === 'UND_ERR_CONNECT_TIMEOUT')
  return code ? new ModelCallError(code, { ...(status ? { httpStatus: status } : {}),
    failureSource: status !== undefined ? 'upstream' : code === 'AI_PROVIDER_NETWORK' ? 'network' : 'upstream',
    requestOutcome: notSent ? 'not_sent' : status !== undefined && status >= 400 && status < 500 && status !== 408 ? 'rejected' : 'unknown',
    ...(details.networkCode ? { networkCode: details.networkCode } : {}),
    ...(details.retryAfterMs !== undefined ? { retryAfterMs: details.retryAfterMs } : {}),
    ...(details.providerCode ? { providerCode: details.providerCode } : {}) }) : undefined
}

/**
 * The final word on a provider failure: a known failure, or — when the upstream answered a 4xx for
 * a reason we cannot name — a stable "rejected" code instead of an untranslatable message. Kept
 * apart from {@link knownModelFailure}, which callers use to decide that nothing else is worth
 * trying: a plain 400 may still be a structured-output rejection with a fallback.
 */
export function finalModelFailure(error: unknown): ModelCallError | undefined {
  const known = knownModelFailure(error)
  const details = providerFailureDetails(error)
  // A 5xx is an outcome nobody can vouch for, unless the answer says the upstream was too busy to take it.
  if (known?.code === 'AI_PROVIDER_UNAVAILABLE' && details.upstreamDeclined) {
    return inheritFailureIdentity(error, new ModelCallError('AI_PROVIDER_UNAVAILABLE', { ...known.details, requestOutcome: 'rejected' }))
  }
  if (known) return inheritFailureIdentity(error, known)
  const failure = details.status !== undefined && details.status >= 400 && details.status < 500
    ? new ModelCallError('AI_PROVIDER_REQUEST_REJECTED', { httpStatus: details.status, failureSource: 'upstream', requestOutcome: 'rejected', ...(details.providerCode ? { providerCode: details.providerCode } : {}) })
    : details.messageCode ? new ModelCallError(details.messageCode, {
      failureSource: details.messageCode === 'AI_PROVIDER_NETWORK' ? 'network' : 'upstream',
      requestOutcome: details.upstreamDeclined && details.messageCode === 'AI_PROVIDER_UNAVAILABLE' ? 'rejected' : 'unknown',
      ...(details.status !== undefined ? { httpStatus: details.status } : {}),
      ...(details.providerCode ? { providerCode: details.providerCode } : {}),
      ...(details.retryAfterMs !== undefined ? { retryAfterMs: details.retryAfterMs } : {}),
    }) : undefined
  return failure ? inheritFailureIdentity(error, failure) : undefined
}

/** The bounded facts an author may see about a failure: status, the upstream's error id, timing. */
export function modelFailureDetails(error: unknown): AiFailureDetails {
  const carried = error && typeof error === 'object' ? carriedFailureDetails.get(error) : undefined
  if (carried) return { ...carried }
  const known = finalModelFailure(error)
  const details = known?.details ?? {}
  const phase = typeof details.phase === 'string' && ['connect', 'first_chunk', 'idle', 'total', 'queue'].includes(details.phase)
    ? details.phase as AiFailureDetails['phase'] : undefined
  const finishReason = typeof details.finishReason === 'string'
    ? (['length', 'stop', 'content-filter', 'tool-calls', 'error'].includes(details.finishReason) ? details.finishReason : 'other') as AiFailureDetails['finishReason']
    : undefined
  return AiFailureDetailsSchema.parse({
    errorId: failureIdentity(error),
    classificationStatus: known && known.code !== 'AI_PROVIDER_REQUEST_FAILED' && known.code !== 'AI_PROVIDER_REQUEST_REJECTED'
      ? 'classified' : 'unclassified',
    // Group by bounded semantic facts. Messages, request IDs and arbitrary
    // provider codes would make groups private or unbounded in cardinality.
    failureGroup: `failure_${createHash('sha256').update(JSON.stringify([
      known?.code ?? 'unknown', details.httpStatus ?? null,
      ['network', 'upstream', 'local_timeout'].includes(String(details.failureSource)) ? details.failureSource : null,
      phase ?? null,
    ])).digest('hex').slice(0, 16)}`,
    ...(typeof details.httpStatus === 'number' ? { httpStatus: details.httpStatus } : {}),
    ...(typeof details.providerCode === 'string' ? { providerCode: details.providerCode.slice(0, 64) } : {}),
    ...(typeof details.retryAfterMs === 'number' ? { retryAfterMs: Math.round(details.retryAfterMs) } : {}),
    ...(finishReason ? { finishReason } : {}),
    ...(typeof details.receivedCharacters === 'number' && Number.isSafeInteger(details.receivedCharacters) && details.receivedCharacters >= 0
      ? { receivedCharacters: details.receivedCharacters } : {}),
    ...(typeof details.maxCharacters === 'number' && Number.isSafeInteger(details.maxCharacters) && details.maxCharacters > 0
      ? { maxCharacters: details.maxCharacters } : {}),
    ...(phase ? { phase } : {}),
    ...(details.networkCode ? { networkCode: details.networkCode } : {}),
    ...(details.failureSource ? { failureSource: details.failureSource } : {}),
    ...(details.requestOutcome ? { requestOutcome: details.requestOutcome } : {}),
  })
}

/** The SDK's own refusals of a request it built: thrown before anything is sent to an upstream. */
const LOCAL_REQUEST_ERRORS = new Set(['AI_MissingToolResultsError', 'AI_InvalidPromptError', 'AI_InvalidMessageRoleError',
  'AI_InvalidArgumentError', 'AI_InvalidDataContentError', 'AI_MessageConversionError'])

/**
 * A request the SDK refused to send (a tool call without its result, a malformed message): a fault
 * of the request Mina built, never of the upstream or the connection, and repeating it as is fails again.
 */
export function isLocalRequestError(error: unknown): boolean {
  const seen = new Set<object>()
  for (let node: unknown = error, depth = 0; node && typeof node === 'object' && depth <= 4 && !seen.has(node); depth += 1) {
    seen.add(node)
    if (LOCAL_REQUEST_ERRORS.has(String((node as { name?: unknown }).name))) return true
    node = (node as { cause?: unknown }).cause
  }
  return false
}
