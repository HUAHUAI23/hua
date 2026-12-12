import { describe, expect, test } from 'bun:test'
import { MissingToolResultsError } from 'ai'
import { type ModelFailureCode, assertCompleteModelOutput, assertModelOutputSize, attributeModelFailure, finalModelFailure, inheritModelFailureEvidence, isLocalRequestError, knownModelFailure, ModelCallError, modelFailureDetails, providerFailureDetails, rejectWebPageResponses } from './model-errors'
import { streamFailure } from './upstream-failure'
import { quotaExhausted } from '../../modules/growth/quota.service'
import { channelFailure, channelHealthFailure } from '../../modules/ai-routing/failover'
import { ClassifiedChatAssistantError, classifyChatAssistantError } from '../../modules/chat/chat-error-classifier'
import { sanitizedCredentialProviderError } from '../../modules/ai-credentials/credential-errors'
import { scriptFailureCode } from '../../modules/screenwriting/failure-code'
import { modelFailureDiagnostics } from './call-diagnostics'

const evidence = (classificationStatus: 'classified' | 'unclassified') => ({
  errorId: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
  classificationStatus, failureGroup: expect.stringMatching(/^failure_[a-f0-9]{16}$/),
})

test('failure identity survives SDK, sanitizer, final classification and chat wrappers without trusting upstream IDs', () => {
  const raw = Object.assign(new Error('PRIVATE upstream URL and key'), { statusCode: 402, errorId: crypto.randomUUID() })
  const first = modelFailureDiagnostics(raw)
  expect(first.errorId).not.toBe(raw.errorId)
  const sdk = new Error('PRIVATE SDK wrapper', { cause: raw })
  const safe = sanitizedCredentialProviderError(402, sdk)
  const final = finalModelFailure(safe)!
  const chat = classifyChatAssistantError(safe)
  const wrappedChat = new ClassifiedChatAssistantError(chat)
  for (const error of [raw, sdk, safe, final, wrappedChat]) {
    expect(modelFailureDetails(error).errorId).toBe(first.errorId)
    expect(modelFailureDiagnostics(error).errorId).toBe(first.errorId)
    expect(modelFailureDetails(error).classificationStatus).toBe('classified')
    expect(modelFailureDetails(error).failureGroup).toBe(first.failureGroup)
  }
  expect(chat.params?.errorId).toBe(first.errorId)
  expect(JSON.stringify(modelFailureDiagnostics(safe))).not.toContain('PRIVATE')
  expect(JSON.stringify(safe)).not.toContain('PRIVATE')
  expect(modelFailureDiagnostics({ statusCode: 402 }).errorId).not.toBe(first.errorId)
  expect(first).toMatchObject({ ...evidence('classified'), httpStatus: 402 })
})

test('unclassified causes have stable safe groups independent of messages, request IDs and instance identities', () => {
  const first = Object.assign(new Error('PRIVATE input one'), { statusCode: 422, providerCode: 'unique_1', headers: { 'x-request-id': 'request-one' } })
  const second = Object.assign(new Error('PRIVATE input two'), { statusCode: 422, providerCode: 'unique_2', headers: { 'x-request-id': 'request-two' } })
  const a = modelFailureDiagnostics(first), b = modelFailureDiagnostics(second)
  expect(a.errorId).not.toBe(b.errorId)
  expect(a.failureGroup).toBe(b.failureGroup)
  expect(modelFailureDiagnostics({ statusCode: 402 }).failureGroup).not.toBe(a.failureGroup)
  expect(a).toMatchObject(evidence('unclassified'))
  expect(b).toMatchObject(evidence('unclassified'))
  const cyclic: Record<string, unknown> = { message: 'PRIVATE unknown' }; cyclic.cause = cyclic
  const unknown = modelFailureDiagnostics(cyclic)
  const classified = classifyChatAssistantError(cyclic, 'AI_PROVIDER_REQUEST_FAILED')
  expect(classified.params?.errorId).toBe(unknown.errorId)
  expect(classified.automaticRetryable ?? classified.retryable).toBe(false)
  expect(unknown).toEqual({ classificationVersion: 2, ...evidence('unclassified') })
})

test('final failures agree across chat, step state and trace diagnostics without broadening resend permission', () => {
  const samples = [
    [{ status: '402' }, 'AI_PROVIDER_QUOTA_EXHAUSTED'],
    [{ statusCode: '503', code: 'model_not_found' }, 'AI_MODEL_INVALID'],
    [{ response: { status: '503', data: { code: 'sensitive_words_detected' } } }, 'AI_OUTPUT_FILTERED'],
    [{ status: 503, message: 'content_policy_violation' }, 'AI_OUTPUT_FILTERED'],
    [{ status: '422', code: 'invalid_value', message: 'PRIVATE provider body' }, 'AI_PROVIDER_REQUEST_REJECTED'],
  ] as const
  for (const [sample, code] of samples) {
    for (const error of [sample, new Error('PRIVATE SDK wrapper', { cause: sample }), sanitizedCredentialProviderError(0, sample)]) {
      expect(finalModelFailure(error)?.code).toBe(code)
      const classification = classifyChatAssistantError(error)
      expect(classification.code).toBe(code)
      expect(classification.automaticRetryable ?? classification.retryable).toBe(false)
      expect(scriptFailureCode(error)).toBe(code)
      const diagnostics = modelFailureDiagnostics(error)
      expect(diagnostics.classificationVersion).toBe(2)
      expect(JSON.stringify(diagnostics)).not.toContain('PRIVATE')
      expect(diagnostics.requestOutcome).not.toBe('not_sent')
    }
  }
  expect(knownModelFailure({ status: '422', code: 'invalid_value' })).toBeUndefined()
  expect(providerFailureDetails({ status: '402oops' }).status).toBeUndefined()
  expect(providerFailureDetails({ status: 402.5 }).status).toBeUndefined()
  expect(scriptFailureCode(new TypeError('PRIVATE unexpected exception'))).toBe('SCRIPT_TARGET_FAILED')
  expect(scriptFailureCode(new Error('SCRIPT_DOCUMENT_CONFLICT'))).toBe('SCRIPT_DOCUMENT_CONFLICT')
})

test('nested message-only failures share final classification without changing protocol fallback or exposing provider text', () => {
  const samples = [
    ['invalid api key PRIVATE', 'AI_PROVIDER_AUTH_FAILED'],
    ['requested model demo was not found PRIVATE', 'AI_MODEL_INVALID'],
    ['upstream read timed out PRIVATE', 'AI_PROVIDER_TIMEOUT'],
    ['too many requests PRIVATE', 'AI_PROVIDER_RATE_LIMITED'],
    ['socket disconnected PRIVATE', 'AI_PROVIDER_NETWORK'],
  ] as const
  for (const [message, code] of samples) {
    const sample = { cause: { message }, headers: { 'retry-after': '3' } }
    // Final presentation must not make a protocol fallback send another call.
    expect(knownModelFailure(sample)).toBeUndefined()
    for (const error of [sample, new Error('SDK wrapper', { cause: sample }), sanitizedCredentialProviderError(0, sample)]) {
      expect(finalModelFailure(error)?.code).toBe(code)
      expect(classifyChatAssistantError(error)).toMatchObject({ code, automaticRetryable: false })
      expect(scriptFailureCode(error)).toBe(code)
      const diagnostics = modelFailureDiagnostics(error)
      expect(diagnostics).toMatchObject({ classificationVersion: 2, requestOutcome: 'unknown', retryAfterMs: 3000 })
      expect(JSON.stringify(diagnostics)).not.toContain('PRIVATE')
    }
  }
})

test('malformed HTTP status and unrecognized evidence remain unknown in both workbenches', () => {
  for (const sample of [{ status: '401oops' }, { status: '404missing' }, { status: 503.5 },
    { cause: { status: '429later' } }, { message: 'PRIVATE unexpected failure' }, { messageCode: 'AI_MADE_UP' }]) {
    expect(finalModelFailure(sample)).toBeUndefined()
    expect(classifyChatAssistantError(sample, 'AI_PROVIDER_REQUEST_FAILED').code).toBe('AI_PROVIDER_REQUEST_FAILED')
    expect(scriptFailureCode(sample, 'AI_PROVIDER_REQUEST_FAILED')).toBe('AI_PROVIDER_REQUEST_FAILED')
    expect(modelFailureDiagnostics(sample)).toEqual({ classificationVersion: 2, ...evidence('unclassified') })
  }
})

test('a relay model_not_found rejection takes precedence over HTTP 503, including sanitized errors', () => {
  for (const statusCode of [400, 404, 503]) {
    const raw = { statusCode, responseBody: JSON.stringify({ error: { code: 'model_not_found', message: 'private upstream detail' } }) }
    for (const error of [raw, sanitizedCredentialProviderError(statusCode, raw)]) {
      expect(knownModelFailure(error)).toMatchObject({ code: 'AI_MODEL_INVALID', details: { httpStatus: statusCode, providerCode: 'model_not_found' } })
      expect(classifyChatAssistantError(error)).toMatchObject({ code: 'AI_MODEL_INVALID', retryable: false, messageKey: 'chat_error_ai_model_invalid' })
      expect(modelFailureDetails(error)).toMatchObject({ httpStatus: statusCode, providerCode: 'model_not_found' })
      expect(JSON.stringify(modelFailureDetails(error))).not.toContain('private')
    }
  }
  expect(knownModelFailure({ statusCode: 503, responseBody: '{"error":{"code":"service_unavailable"}}' })?.code).toBe('AI_PROVIDER_UNAVAILABLE')
})

test('SDK-wrapped connection deadlines retain proof that the request was not sent', () => {
  const original = new ModelCallError('AI_PROVIDER_TIMEOUT', { phase: 'connect', failureSource: 'network', requestOutcome: 'not_sent' })
  const wrapped = new Error('Cannot connect to API', { cause: new Error('SDK fetch failed', { cause: original }) })
  expect(knownModelFailure(wrapped)).toBe(original)
  expect(modelFailureDetails(wrapped)).toEqual({ ...evidence('classified'), phase: 'connect', failureSource: 'network', requestOutcome: 'not_sent' })
  expect(classifyChatAssistantError(wrapped)).toMatchObject({ code: 'AI_PROVIDER_TIMEOUT', automaticRetryable: true })
  expect(channelFailure(wrapped)).toEqual({ fault: 'unavailable' })
})

for (const [networkCode, outcome] of [['ENOTFOUND', 'not_sent'], ['ECONNREFUSED', 'not_sent'], ['ERR_TLS_CERT_ALTNAME_INVALID', 'not_sent'],
  ['ECONNRESET', 'unknown'], ['EPIPE', 'unknown'], ['UND_ERR_HEADERS_TIMEOUT', 'unknown']] as const) {
  test(`nested ${networkCode} retains its network cause and request uncertainty after sanitization`, () => {
    const raw = new Error('SDK wrapped a private URL and secret', { cause: Object.assign(new Error('private connection'), { code: networkCode }) })
    for (const error of [raw, sanitizedCredentialProviderError(0, raw)]) {
      expect(knownModelFailure(error)).toMatchObject({ code: 'AI_PROVIDER_NETWORK', details: { networkCode, failureSource: 'network', requestOutcome: outcome } })
      expect(classifyChatAssistantError(error)).toMatchObject({ code: 'AI_PROVIDER_NETWORK', automaticRetryable: outcome === 'not_sent' })
      expect(modelFailureDetails(error)).toMatchObject({ networkCode, failureSource: 'network', requestOutcome: outcome })
      expect(JSON.stringify(modelFailureDetails(error))).not.toContain('private')
    }
  })
}

test('gateway timeouts are upstream uncertainty, not evidence of a failed local network or permission to regenerate', () => {
  for (const status of [408, 504]) {
    const error = { statusCode: status, message: 'gateway timeout' }
    expect(modelFailureDetails(error)).toMatchObject({ httpStatus: status, failureSource: 'upstream', requestOutcome: 'unknown' })
    expect(classifyChatAssistantError(error)).toMatchObject({ code: 'AI_PROVIDER_TIMEOUT', automaticRetryable: false })
    expect(channelFailure(error)).toBeUndefined()
    expect(channelHealthFailure(error)).toEqual({ fault: 'unavailable' })
  }
  expect(modelFailureDetails(new ModelCallError('AI_PROVIDER_TIMEOUT', { phase: 'idle', failureSource: 'local_timeout', requestOutcome: 'unknown' })))
    .toEqual({ ...evidence('classified'), phase: 'idle', failureSource: 'local_timeout', requestOutcome: 'unknown' })
})

test('only a length finish is an output-limit failure', () => {
  expect(() => assertCompleteModelOutput('{"valid":"JSON"}', 'length')).toThrow('AI_OUTPUT_INCOMPLETE')
})
test('failure details preserve bounded output facts for accurate recovery messages', () => {
  expect(modelFailureDetails(new ModelCallError('AI_OUTPUT_INCOMPLETE', { finishReason: 'other', receivedCharacters: 18 })))
    .toMatchObject({ finishReason: 'other', receivedCharacters: 18 })
  expect(modelFailureDetails(new ModelCallError('AI_OUTPUT_LIMIT', { receivedCharacters: 1_000_001, maxCharacters: 1_000_000 })))
    .toMatchObject({ receivedCharacters: 1_000_001, maxCharacters: 1_000_000 })
  expect(modelFailureDetails(new ModelCallError('AI_OUTPUT_INCOMPLETE', { finishReason: 'private upstream value' })).finishReason).toBe('other')
})
for (const finish of ['other', 'unknown', 'tool-calls', undefined]) test(`partial output with finish=${finish} is never a completed document, and is not blamed on the output limit`, () => {
  expect(() => assertCompleteModelOutput('{"valid":"JSON"}', finish)).toThrow('AI_OUTPUT_INTERRUPTED')
  // A stream that carried nothing at all, such as a web page read as a stream, is an empty answer.
  expect(() => assertCompleteModelOutput('', finish)).toThrow('AI_OUTPUT_EMPTY')
})
test('a web page where the API should answer is a named channel fault, released unread', async () => {
  let cancelled = false
  const page = new ReadableStream({ cancel() { cancelled = true } })
  const guarded = rejectWebPageResponses((async () => new Response(page, { headers: { 'content-type': 'text/html; charset=utf-8' } })) as unknown as typeof fetch)
  const error = await guarded('https://relay.test/V1/chat/completions').catch((value: unknown) => value)
  expect(error).toBeInstanceOf(ModelCallError)
  expect(error).toMatchObject({ code: 'AI_PROVIDER_ENDPOINT_INVALID', details: { httpStatus: 200 } })
  expect(cancelled).toBe(true)
  expect(channelFailure(error)).toEqual({ fault: 'endpoint' })
  expect(classifyChatAssistantError(error).code).toBe('AI_PROVIDER_ENDPOINT_INVALID')
  // API answers, streamed or not, and error pages with an HTTP error status pass through untouched.
  for (const [type, status] of [['text/event-stream', 200], ['application/json', 200], ['text/html', 502]] as const) {
    const passthrough = rejectWebPageResponses((async () => new Response('x', { status, headers: { 'content-type': type } })) as unknown as typeof fetch)
    expect((await passthrough('https://relay.test/v1/chat/completions')).status).toBe(status)
  }
})
test('an error answer reaches the SDK with the connection key masked and its headers kept', async () => {
  const key = 'sk-Zx9aQ2lmP0vR7tYk3BnW5cE1'
  const guarded = rejectWebPageResponses((async () => Response.json(
    { error: { message: `Incorrect API key provided: ${key}`, code: 'invalid_api_key' } },
    { status: 401, headers: { 'x-request-id': 'req-123456', 'retry-after': '3' } },
  )) as unknown as typeof fetch, [key])
  const response = await guarded('https://relay.test/v1/chat/completions')
  expect(response.status).toBe(401)
  expect(response.headers.get('x-request-id')).toBe('req-123456')
  expect(await response.json()).toEqual({ error: { message: 'Incorrect API key provided: ***', code: 'invalid_api_key' } })
  // A successful answer is never buffered or rewritten.
  const stream = rejectWebPageResponses((async () => new Response(`data: ${key}`, { headers: { 'content-type': 'text/event-stream' } })) as unknown as typeof fetch, [key])
  expect(await (await stream('https://relay.test/v1/chat/completions')).text()).toBe(`data: ${key}`)
})
test('empty, filtered and oversized outputs fail instead of silently replacing or truncating a draft', () => {
  expect(() => assertCompleteModelOutput(' ', 'stop')).toThrow('AI_OUTPUT_EMPTY')
  expect(() => assertCompleteModelOutput('partial', 'content-filter')).toThrow('AI_OUTPUT_FILTERED')
  expect(() => assertModelOutputSize('abcdef', 5)).toThrow('AI_OUTPUT_LIMIT')
  expect(() => assertCompleteModelOutput('  literal manuscript 🐈  ', 'stop')).not.toThrow()
})
for (const body of ['insufficient_quota', 'You exceeded your current quota, please check your plan and billing details', '账号余额不足']) {
  test(`HTTP 429 quota failure does not automatically retry: ${body}`, () => {
    const raw = { statusCode: 429, responseBody: JSON.stringify({ error: { message: body } }) }
    const error = classifyChatAssistantError(raw)
    expect(error).toMatchObject({ code: 'AI_PROVIDER_QUOTA_EXHAUSTED', automaticRetryable: false })
    expect(classifyChatAssistantError(sanitizedCredentialProviderError(429, raw))).toMatchObject({ code: error.code, automaticRetryable: false })
  })
}
test('a new-api relay out of user quota answers 403, which is billing, not a key problem', () => {
  const raw = { statusCode: 403, responseBody: JSON.stringify({ error: { code: 'insufficient_user_quota', message: '用户额度不足' } }) }
  expect(providerFailureDetails(raw)).toMatchObject({ permanentCode: 'AI_PROVIDER_QUOTA_EXHAUSTED', providerCode: 'insufficient_user_quota' })
  expect(knownModelFailure(raw)).toMatchObject({ code: 'AI_PROVIDER_QUOTA_EXHAUSTED' })
})
test('eligibility is actionable; rate limiting preserves Retry-After without retaining response text', () => {
  expect(classifyChatAssistantError({ status: 400, message: 'User is not eligible to use this model.' }))
    .toMatchObject({ code: 'AI_PROVIDER_ACCESS_DENIED', automaticRetryable: false })
  const raw = { status: 429, message: 'rate limit: secret-provider-details', responseHeaders: { 'Retry-After': '2.5', 'X-Request-ID': 'trace-123', authorization: 'SECRET' } }
  const safe = sanitizedCredentialProviderError(429, raw)
  expect(classifyChatAssistantError(safe)).toMatchObject({ code: 'AI_PROVIDER_RATE_LIMITED', retryAfterMs: 2500 })
  expect(JSON.stringify(safe)).not.toContain('SECRET')
  expect(safe.message).not.toContain('secret-provider-details')
  expect(providerFailureDetails({ response: { headers: { 'retry-after': 'Wed, 16 Sep 2026 00:00:02 GMT' } } }, Date.parse('2026-09-16T00:00:00Z')).retryAfterMs).toBe(2000)
})

test('resettable quota remains a temporary rate limit; an explicit billing code still wins', () => {
  for (const message of ['You exceeded your quota for requests per minute', 'Quota exhausted for tokens_per_day', 'RESOURCE_EXHAUSTED: quota exceeded, retry after 30 seconds']) {
    expect(classifyChatAssistantError({ status: 429, message })).toMatchObject({ code: 'AI_PROVIDER_RATE_LIMITED' })
  }
  expect(classifyChatAssistantError({ status: 429, message: 'insufficient_quota; also see rate limit documentation' }))
    .toMatchObject({ code: 'AI_PROVIDER_QUOTA_EXHAUSTED', automaticRetryable: false })
})

test('provider context errors survive SDK wrappers and BYOK sanitization without leaking response bodies', () => {
  for (const error of [
    { statusCode: 400, responseBody: JSON.stringify({ error: { code: 'context_length_exceeded', message: 'private upstream body' } }) },
    { statusCode: 400, data: { error: { type: 'invalid_request_error', message: 'input length exceeds the maximum token count' } } },
    { cause: { statusCode: 400, data: { code: 'prompt_too_long' } } },
    { statusCode: 400, message: '本次输入超过上下文限制' },
  ]) {
    expect(knownModelFailure(error)).toMatchObject({ code: 'AI_CONTEXT_TOO_LARGE' })
    const safe = sanitizedCredentialProviderError(400, error)
    expect(knownModelFailure(safe)).toMatchObject({ code: 'AI_CONTEXT_TOO_LARGE' })
    expect(JSON.stringify(knownModelFailure(error))).not.toContain('private')
    expect(classifyChatAssistantError(safe)).toMatchObject({ code: 'AI_CONTEXT_TOO_LARGE', retryable: false })
  }
  expect(knownModelFailure({ statusCode: 429, data: { error: { code: 'insufficient_quota' } } }))
    .toMatchObject({ code: 'AI_PROVIDER_QUOTA_EXHAUSTED' })
  expect(knownModelFailure({ statusCode: 429, message: 'request too large for tokens per minute' }))
    .toMatchObject({ code: 'AI_PROVIDER_RATE_LIMITED' })
})

test('output-limit rejections are told apart from a prompt that does not fit, also after BYOK sanitizing', () => {
  const cases: Array<[unknown, ModelFailureCode]> = [
    [{ statusCode: 400, responseBody: JSON.stringify({ error: { message: 'max_tokens is too large: 65536. This model supports at most 16384 completion tokens.', code: 'invalid_value' } }) }, 'AI_OUTPUT_LIMIT_REJECTED'],
    [{ statusCode: 400, responseBody: JSON.stringify({ error: { message: 'Invalid max_tokens value, the valid range of max_tokens is [1, 8192]' } }) }, 'AI_OUTPUT_LIMIT_REJECTED'],
    [{ statusCode: 400, responseBody: JSON.stringify({ message: "This model's maximum context length is 32768 tokens. However, you requested 70000 tokens (4464 in the messages, 65536 in the completion)." }) }, 'AI_OUTPUT_LIMIT_REJECTED'],
    [{ statusCode: 400, responseBody: JSON.stringify({ error: { message: "This model's maximum context length is 128000 tokens. However, your messages resulted in 130000 tokens.", code: 'context_length_exceeded' } }) }, 'AI_CONTEXT_TOO_LARGE'],
    [{ statusCode: 400, responseBody: JSON.stringify({ error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead." } }) }, 'AI_PROVIDER_REQUEST_REJECTED'],
  ]
  for (const [error, code] of cases) {
    expect(knownModelFailure(error)?.code).toBe(code)
    expect(knownModelFailure(sanitizedCredentialProviderError(400, error))?.code).toBe(code)
  }
  const hints = providerFailureDetails(sanitizedCredentialProviderError(400, cases[0]![0])).requestHints
  expect(hints).toMatchObject({ outputLimitRejected: true, limitCandidates: [65_536, 16_384] })
})

test('an unexplained 400 still reaches the author as a stable code with its status and the upstream error id', () => {
  const error = { statusCode: 400, responseBody: JSON.stringify({ error: { message: 'secret upstream sentence', code: 'invalid_value' } }) }
  // Not "known": a plain 400 may still be a structured-output rejection with a fallback.
  expect(knownModelFailure(error)).toBeUndefined()
  const final = finalModelFailure(error)!
  expect(final.code).toBe('AI_PROVIDER_REQUEST_REJECTED')
  expect(modelFailureDetails(error)).toEqual({ ...evidence('unclassified'), httpStatus: 400, providerCode: 'invalid_value', failureSource: 'upstream', requestOutcome: 'rejected' })
  expect(JSON.stringify(final)).not.toContain('secret')
  expect(modelFailureDetails(new ModelCallError('AI_PROVIDER_TIMEOUT', { phase: 'first_chunk', elapsedMs: 120_000 }))).toEqual({ ...evidence('classified'), phase: 'first_chunk' })
})

test('unfamiliar HTTP refusals share one final category without turning local errors into provider errors', () => {
  for (const status of [409, 415, 418, 425, 451]) {
    const error = { statusCode: String(status), responseBody: '{"error":{"code":"unfamiliar_rejection","message":"PRIVATE_INPUT"}}' }
    expect(finalModelFailure(error)?.code).toBe('AI_PROVIDER_REQUEST_REJECTED')
    expect(classifyChatAssistantError(error).code).toBe('AI_PROVIDER_REQUEST_REJECTED')
    expect(modelFailureDetails(error)).toMatchObject({ httpStatus: status, providerCode: 'unfamiliar_rejection', requestOutcome: 'rejected' })
    expect(JSON.stringify(finalModelFailure(error))).not.toContain('PRIVATE_INPUT')
  }
  expect(finalModelFailure(new Error('local programmer error'))).toBeUndefined()
})

test('Mina\'s own refusal is never read as an upstream answer, even wrapped by the SDK', () => {
  // A membership quota is HTTP 429 with a lower-case-able code: it must not become "the provider rate-limited you".
  const refusal = quotaExhausted('token', '2026-11-06T15:28:27.216Z')
  for (const error of [refusal, new Error('call failed', { cause: refusal })]) {
    expect(providerFailureDetails(error)).toEqual({})
    expect(knownModelFailure(error)).toBeUndefined()
    expect(finalModelFailure(error)).toBeUndefined()
    const diagnostics = modelFailureDiagnostics(error)
    expect(diagnostics).not.toHaveProperty('httpStatus')
    expect(diagnostics).not.toHaveProperty('providerCode')
    expect(diagnostics).not.toHaveProperty('failureSource')
  }
})

test('a failure carries whose account the call ran on through later wrappers', () => {
  const failure = attributeModelFailure(new ModelCallError('AI_PROVIDER_QUOTA_EXHAUSTED', { httpStatus: 402, failureSource: 'upstream' }), 'user')
  expect(modelFailureDetails(failure)).toMatchObject({ credentialSource: 'user', httpStatus: 402 })
  expect(modelFailureDetails(inheritModelFailureEvidence(failure, new Error('wrapped')))).toMatchObject({ credentialSource: 'user' })
})

describe('relay words about capacity', () => {
  const streamed = (message: string) => streamFailure({ error: { message, type: 'server_error' } })

  test.each([
    'Our servers are currently overloaded. Please try again later.',
    'All lines for this model are temporarily busy, please retry later. Not related to your account; you can also switch to another model or group.',
  ])('a stream error saying the upstream is busy is a refusal that may be repeated: %s', (message) => {
    const failure = finalModelFailure(streamed(message))
    expect(failure?.code).toBe('AI_PROVIDER_UNAVAILABLE')
    expect(failure?.details.requestOutcome).toBe('rejected')
    const classification = classifyChatAssistantError(streamed(message), 'AI_PROVIDER_REQUEST_FAILED')
    expect(classification).toMatchObject({ code: 'AI_PROVIDER_UNAVAILABLE', messageKey: 'chat_error_ai_provider_busy', automaticRetryable: true })
    expect(channelHealthFailure(streamed(message))).toEqual({ fault: 'unavailable' })
  })

  test('an HTTP 503 whose body says overloaded is a refusal; a bare 502 stays uncertain', () => {
    const overloaded = Object.assign(new Error('Service Unavailable'), { statusCode: 503, responseBody: JSON.stringify({ error: { message: 'The server is overloaded', type: 'server_is_overloaded' } }) })
    expect(finalModelFailure(overloaded)?.details).toMatchObject({ httpStatus: 503, requestOutcome: 'rejected' })
    expect(finalModelFailure(sanitizedCredentialProviderError(503, overloaded))?.details.requestOutcome).toBe('rejected')
    expect(channelFailure(overloaded)).toMatchObject({ fault: 'unavailable', status: 503 })
    const bare = Object.assign(new Error('Bad Gateway'), { statusCode: 502, responseBody: JSON.stringify({ error: { message: 'Upstream request failed', type: 'upstream_error' } }) })
    expect(finalModelFailure(bare)?.details).toMatchObject({ httpStatus: 502, requestOutcome: 'unknown' })
    expect(classifyChatAssistantError(bare)).toMatchObject({ messageKey: 'chat_error_ai_provider_unavailable', automaticRetryable: false })
  })

  test('a relay saying its other lines also failed is an outage of unknown outcome', () => {
    const failure = finalModelFailure(streamed('Upstream service temporarily unavailable, please retry. Other lines were tried automatically and also failed; not related to your account.'))
    expect(failure?.code).toBe('AI_PROVIDER_UNAVAILABLE')
    expect(failure?.details.requestOutcome).toBe('unknown')
  })

  test('a line that dropped after output started is an interrupted answer, never repeated automatically', () => {
    const error = streamed('Upstream stream interrupted, please resend the request. The line dropped after output started and cannot be resumed; not related to your account.')
    expect(finalModelFailure(error)?.code).toBe('AI_OUTPUT_INTERRUPTED')
    expect(classifyChatAssistantError(error, 'AI_PROVIDER_REQUEST_FAILED')).toMatchObject({ code: 'AI_OUTPUT_INTERRUPTED', automaticRetryable: false })
  })

  test('a stream error keeps the upstream code in diagnostics; a tagged connection failure keeps its request id', () => {
    expect(modelFailureDiagnostics(streamed('Our servers are currently overloaded.')).providerCode).toBe('server_error')
    const reduced = Object.assign(new Error('The user-configured AI provider request failed.'), {
      statusCode: 502, upstreamDetail: { httpStatus: 502, code: 'upstream_error', requestId: 'bd17242e-1019-4e4a-974f-b7b3601b6259' },
    })
    expect(modelFailureDiagnostics(reduced)).toMatchObject({ providerCode: 'upstream_error', providerRequestId: 'bd17242e-1019-4e4a-974f-b7b3601b6259' })
  })
})

test('the SDK refusing to build a request is recognised as local, through wrappers', () => {
  const missing = new MissingToolResultsError({ toolCallIds: ['call_1'] })
  expect(isLocalRequestError(missing)).toBe(true)
  expect(isLocalRequestError(new Error('wrapped', { cause: missing }))).toBe(true)
  expect(isLocalRequestError(Object.assign(new Error('Bad Gateway'), { statusCode: 502 }))).toBe(false)
})
