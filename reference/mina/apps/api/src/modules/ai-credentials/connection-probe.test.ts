import { describe, expect, test } from 'bun:test'
import { AUTH_UNVERIFIED, listUpstreamModels, probeConnection } from './connection-probe'
import type { CredentialHttpTransport, SafeCredentialResponse } from './credential-http-transport'

const json = (status: number, payload: unknown): SafeCredentialResponse => ({
  status, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify(payload)),
})
const validation = json(400, { error: { code: 'MissingParameter', message: 'Missing model parameter' } })
const unauthorized = json(401, { error: { code: 'AuthenticationError' } })
const baseUrl = 'https://ark.cn-beijing.volces.com/api/plan/v3/'

function subject(send: CredentialHttpTransport['request']) {
  const requests: Parameters<CredentialHttpTransport['request']>[0][] = []
  const transport: CredentialHttpTransport = { async request(input) { requests.push(input); return send(input) } }
  return { requests, run: () => probeConnection(transport, { format: 'openai_compatible', apiKey: 'private-key', baseUrl }) }
}

describe('language connection probes', () => {
  test.each([
    validation,
    json(400, { error: { type: 'invalid_model', message: 'model name is empty' } }),
    json(400, { error: { type: 'invalid_request_error', message: '模型不能为空' } }),
    json(400, { error: { type: 'invalid_request_error', message: "You must provide a model parameter" } }),
    json(422, { error: { message: 'messages is required', param: 'messages' } }),
    json(402, { error: { code: 'insufficient_balance', message: 'Balance exhausted' } }),
    json(403, { error: { type: 'new_api_error', message: '用户余额不足' } }),
    json(429, { error: { code: 'insufficient_quota', message: 'Quota exhausted' } }),
    json(404, { error: { code: 'model_not_found', message: 'Model unavailable' } }),
  ])('verifies authentication without model discovery or generation (status $status)', async response => {
    const s = subject(async input => input.headers?.authorization ? response : unauthorized)
    expect(await s.run()).toMatchObject({ ok: true, discoveredModels: [] })
    expect(s.requests).toHaveLength(2)
    for (const request of s.requests) {
      expect(request).toMatchObject({ method: 'POST', url: `${baseUrl}chat/completions`, body: '{}' })
      expect(JSON.parse(String(request.body))).toEqual({})
    }
    expect(s.requests[0]!.headers?.authorization).toBe('Bearer private-key')
    expect(s.requests[1]!.headers).not.toHaveProperty('authorization')
  })

  test.each([
    validation,
    json(403, { error: { code: 'AccessDenied' } }),
    json(200, { choices: [] }),
    json(429, { error: { code: 'rate_limit_exceeded' } }),
    json(503, { error: { code: 'ServerError' } }),
    { ...unauthorized, headers: { 'content-type': 'text/html' }, body: Buffer.from('<html>sign in</html>') },
  ])('an inconclusive authentication control stays unverified (status $status)', async control => {
    const s = subject(async input => input.headers?.authorization ? validation : control)
    expect(await s.run()).toMatchObject({ ok: false, errorCode: control.status >= 500 ? 'AI_PROVIDER_SERVER_ERROR' : control.status === 429 ? 'AI_PROVIDER_RATE_LIMITED' : AUTH_UNVERIFIED })
    expect(s.requests).toHaveLength(3)
  })

  test('a control request timeout does not turn a reachable connection into an invalid key', async () => {
    const s = subject(async input => {
      if (input.headers?.authorization) return validation
      throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })
    })
    expect(await s.run()).toMatchObject({ ok: false, errorCode: 'AI_PROVIDER_CHAT_AUTH_TIMEOUT', diagnostics: { failureStage: 'chat_auth' } })
  })

  test.each([
    [json(401, { error: { code: 'AuthenticationError', message: 'private-key rejected' } }), 'AI_PROVIDER_AUTH_FAILED'],
    [json(403, { error: { code: 'AccessDenied' } }), 'AI_PROVIDER_PERMISSION_DENIED'],
    [json(404, {}), 'AI_PROVIDER_CHAT_NOT_FOUND'],
    [json(400, {}), 'AI_PROVIDER_REQUEST_REJECTED'],
    [json(429, { error: { code: 'rate_limit_exceeded' } }), 'AI_PROVIDER_RATE_LIMITED'],
    [json(503, { error: { code: 'ServerError' } }), 'AI_PROVIDER_SERVER_ERROR'],
    [json(200, { data: [] }), 'AI_PROVIDER_INVALID_CHAT_RESPONSE'],
    [json(200, { choices: [{ message: { role: 'assistant', content: 'OK' } }] }), 'AI_PROVIDER_INVALID_CHAT_RESPONSE'],
    [{ status: 200, headers: { 'Content-Type': 'text/html' }, body: Buffer.from('<html>private-key</html>') }, 'AI_PROVIDER_ENDPOINT_INVALID'],
    [{ status: 400, headers: {}, body: Buffer.from('not json') }, 'AI_PROVIDER_REQUEST_REJECTED'],
  ] as const)('rejects authentication, wrong paths, catch-alls and transient errors', async (response, errorCode) => {
    const s = subject(async () => response)
    const result = await s.run()
    expect(result).toMatchObject({ ok: false, errorCode })
    expect(s.requests).toHaveLength(1)
    expect(JSON.stringify(result)).not.toContain('private-key')
  })

  test('a primary network timeout remains a connection error', async () => {
    const s = subject(async () => { throw Object.assign(new Error('private-key'), { code: 'ETIMEDOUT' }) })
    expect(await s.run()).toMatchObject({ ok: false, errorCode: 'AI_PROVIDER_TIMEOUT' })
  })

  test('an unrecognized empty-request error falls back to the same base URL model list with an authentication control', async () => {
    const s = subject(async input => {
      if (input.method === 'POST') return json(400, { error: { type: 'invalid_request', message: 'Empty payload not allowed' } })
      return input.headers?.authorization ? json(200, { data: [{ id: 'writer' }] }) : unauthorized
    })
    expect(await s.run()).toMatchObject({ ok: true, discoveredModels: [] })
    expect(s.requests.map(request => [request.method ?? 'GET', request.url, request.body])).toEqual([
      ['POST', `${baseUrl}chat/completions`, '{}'],
      ['GET', `${baseUrl}models`, undefined],
      ['GET', `${baseUrl}models`, undefined],
    ])
    expect(s.requests[1]!.headers?.authorization).toBe('Bearer private-key')
    expect(s.requests[2]!.headers).not.toHaveProperty('authorization')
  })

  test('a gateway validating parameters before keys can still verify through its protected model list', async () => {
    const s = subject(async input => input.method === 'POST' ? validation
      : input.headers?.authorization ? json(200, { data: [] }) : unauthorized)
    expect(await s.run()).toMatchObject({ ok: true, discoveredModels: [] })
    expect(s.requests.map(request => request.url)).toEqual([
      `${baseUrl}chat/completions`, `${baseUrl}chat/completions`, `${baseUrl}models`, `${baseUrl}models`,
    ])
  })

  test.each([
    json(401, { error: { code: 'AuthenticationError' } }),
    json(403, { error: { code: 'AccessDenied' } }),
    json(404, {}),
    json(429, { error: { code: 'rate_limit_exceeded' } }),
    json(503, { error: { code: 'ServerError' } }),
    json(200, { choices: [] }),
    { status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from('<html>models</html>') },
  ])('an unavailable or invalid optional model list does not invalidate a reachable connection (status $status)', async models => {
    const s = subject(async input => input.method === 'POST' ? validation : models)
    expect(await s.run()).toMatchObject({ ok: false, errorCode: models.status >= 500 ? 'AI_PROVIDER_SERVER_ERROR' : models.status === 429 ? 'AI_PROVIDER_RATE_LIMITED' : AUTH_UNVERIFIED })
    expect(s.requests).toHaveLength(3)
  })

  test.each([
    json(200, { data: [{ id: 'writer' }] }),
    json(403, { error: { code: 'AccessDenied' } }),
    json(429, { error: { code: 'rate_limit_exceeded' } }),
    json(503, { error: { code: 'ServerError' } }),
    { ...unauthorized, headers: { 'content-type': 'text/html' }, body: Buffer.from('<html>sign in</html>') },
  ])('the model list must reject anonymous access to prove authentication (control status $status)', async anonymousModels => {
    const s = subject(async input => input.method === 'POST' ? validation
      : input.headers?.authorization ? json(200, { data: [{ id: 'writer' }] }) : anonymousModels)
    expect(await s.run()).toMatchObject({ ok: false, errorCode: anonymousModels.status >= 500 ? 'AI_PROVIDER_SERVER_ERROR' : anonymousModels.status === 429 ? 'AI_PROVIDER_RATE_LIMITED' : AUTH_UNVERIFIED })
    expect(s.requests).toHaveLength(4)
  })

  test('a failed model-list fallback retains the original unrecognized request diagnostic', async () => {
    const s = subject(async input => input.method === 'POST'
      ? json(400, { error: { code: 'BadRequest', message: 'Unknown route' } }) : json(404, {}))
    expect(await s.run()).toMatchObject({ ok: false, errorCode: 'AI_PROVIDER_REQUEST_REJECTED' })
    expect(s.requests).toHaveLength(2)
    expect(s.requests[1]!.url).toBe(`${baseUrl}models`)
  })

  test.each([
    { type: 'new_api_error', message: '该令牌无权访问模型  (request id: example)' },
    { type: 'new_api_error', message: 'Token is not allowed to access model: ' },
    { message: 'Access to this model is denied' },
    { code: 'model_not_allowed' },
    { code: 'model_access_denied' },
  ])('a model-restricted key authenticates through its protected model list', async error => {
    const s = subject(async input => input.method === 'POST' ? json(403, { error })
      : input.headers?.authorization ? json(200, { data: [{ id: 'writer' }] }) : unauthorized)
    expect(await s.run()).toMatchObject({ ok: true, discoveredModels: [] })
    expect(s.requests.map(input => [input.method ?? 'GET', input.url, input.body])).toEqual([
      ['POST', `${baseUrl}chat/completions`, '{}'],
      ['GET', `${baseUrl}models`, undefined],
      ['GET', `${baseUrl}models`, undefined],
    ])
    expect(s.requests[1]!.headers?.authorization).toBe('Bearer private-key')
    expect(s.requests[2]!.headers).not.toHaveProperty('authorization')
  })

  test.each([
    { code: 'AccessDenied' },
    { message: 'Account suspended' },
    { message: 'Region not supported' },
    { message: 'Permission denied' },
    { message: 'Forbidden by security policy' },
  ])('an unrelated 403 is not hidden by a working models endpoint', async error => {
    const s = subject(async input => input.method === 'POST' ? json(403, { error })
      : input.headers?.authorization ? json(200, { data: [] }) : unauthorized)
    expect(await s.run()).toMatchObject({ ok: false, errorCode: 'AI_PROVIDER_PERMISSION_DENIED' })
    expect(s.requests).toHaveLength(1)
  })

  test.each([
    json(200, { data: [] }),
    json(403, { error: { code: 'AccessDenied' } }),
    json(429, { error: { code: 'rate_limit_exceeded' } }),
    json(503, { error: { code: 'ServerError' } }),
    { ...unauthorized, headers: { 'content-type': 'text/html' }, body: Buffer.from('<html>login</html>') },
  ])('a model permission refusal is inconclusive without authentication proof, or reports the control outage', async anonymous => {
    const s = subject(async input => input.method === 'POST'
      ? json(403, { error: { message: '该令牌无权访问模型 ' } })
      : input.headers?.authorization ? json(200, { data: [] }) : anonymous)
    expect(await s.run()).toMatchObject({ ok: false, errorCode: anonymous.status >= 500 ? 'AI_PROVIDER_SERVER_ERROR' : anonymous.status === 429 ? 'AI_PROVIDER_RATE_LIMITED' : AUTH_UNVERIFIED })
    expect(s.requests).toHaveLength(3)
  })

  test.each([
    null, [], 'models', {}, { data: null }, { data: {} }, { data: [null] },
    { data: ['writer'] }, { data: [{}] }, { data: [{ id: 123 }] }, { data: [{ id: ' ' }] },
    { models: [{ name: null }] }, { data: [], error: { message: 'denied' } },
  ].map(payload => [payload]))('a malformed model list cannot prove authentication', async payload => {
    const s = subject(async input => input.method === 'POST' ? validation
      : input.headers?.authorization ? json(200, payload) : unauthorized)
    expect(await s.run()).toMatchObject({ ok: false, errorCode: AUTH_UNVERIFIED })
    expect(s.requests).toHaveLength(3)
  })

  test.each([
    { data: [] }, { data: [{ id: 'writer' }] }, { models: [{ name: 'models/writer' }] }, { data: [], error: null },
  ])('protected OpenAI and Google model lists both prove authentication', async payload => {
    const s = subject(async input => input.method === 'POST' ? json(400, { error: { message: 'empty payload' } })
      : input.headers?.authorization ? json(200, payload) : unauthorized)
    expect(await s.run()).toMatchObject({ ok: true, discoveredModels: [] })
  })

  test.each(['list', 'control'])('a model list %s timeout reports the actual failed stage instead of a permission denial', async phase => {
    const s = subject(async input => {
      if (input.method === 'POST') return json(403, { error: { message: '该令牌无权访问模型 ' } })
      if (phase === 'list' || !input.headers?.authorization) throw Object.assign(new Error('private-key timeout'), { code: 'ETIMEDOUT' })
      return json(200, { data: [] })
    })
    const result = await s.run()
    expect(result).toMatchObject({ ok: false, errorCode: phase === 'list' ? 'AI_PROVIDER_MODELS_TIMEOUT' : 'AI_PROVIDER_MODELS_AUTH_TIMEOUT', diagnostics: { failureStage: phase === 'list' ? 'models' : 'models_auth' } })
    expect(JSON.stringify(result)).not.toContain('private-key')
  })

  test.each([
    ['ENOTFOUND', 'AI_ENDPOINT_DNS'], ['EAI_AGAIN', 'AI_ENDPOINT_DNS'],
    ['CERT_HAS_EXPIRED', 'AI_PROVIDER_TLS_FAILED'], ['ERR_TLS_CERT_ALTNAME_INVALID', 'AI_PROVIDER_TLS_FAILED'],
    ['ECONNRESET', 'AI_PROVIDER_UNAVAILABLE'], ['AI_PROVIDER_TIMEOUT', 'AI_PROVIDER_TIMEOUT'],
  ])('primary network failure %s is reported without trying another API', async (code, expected) => {
    const s = subject(async () => { throw Object.assign(new Error('private-key'), { code }) })
    expect(await s.run()).toMatchObject({ ok: false, errorCode: expected })
    expect(s.requests).toHaveLength(['EAI_AGAIN', 'ECONNRESET', 'AI_PROVIDER_TIMEOUT'].includes(code) ? 2 : 1)
  })

  test.each(['chat', 'chat_auth', 'models', 'models_auth'])('a transient timeout in %s recovers with one safe retry', async stage => {
    let failed = false
    let time = 0
    const requests: Parameters<CredentialHttpTransport['request']>[0][] = []
    const result = await probeConnection({ async request(input) {
      requests.push(input)
      const current = input.method === 'POST' ? input.headers?.authorization ? 'chat' : 'chat_auth'
        : input.headers?.authorization ? 'models' : 'models_auth'
      time += 125
      if (stage === current && !failed) {
        failed = true
        throw Object.assign(new Error('private-key upstream-private-body'), { code: 'ETIMEDOUT' })
      }
      if (current === 'chat') return validation
      if (current === 'chat_auth') return stage === 'chat' || stage === 'chat_auth' ? unauthorized : validation
      return current === 'models' ? json(200, { data: [] }) : unauthorized
    } }, { format: 'openai_compatible', apiKey: 'private-key', baseUrl }, () => time)
    expect(result).toMatchObject({ ok: true, latencyMs: requests.length * 125 })
    expect(result.diagnostics?.failureStage).toBeUndefined()
    expect(result.diagnostics?.attempts.filter(attempt => attempt.stage === stage)).toEqual([
      { stage, attempt: 1, latencyMs: 125, errorCode: 'AI_PROVIDER_TIMEOUT' },
      { stage, attempt: 2, latencyMs: 125, status: stage === 'chat' ? 400 : stage === 'models' ? 200 : 401 },
    ])
    for (const request of requests) {
      if (request.method === 'POST') expect(request.body).toBe('{}')
      else expect(request.body).toBeUndefined()
    }
    expect(JSON.stringify(result)).not.toMatch(/private-key|upstream-private-body|https:/)
  })

  test('all fallback stages share one retry allowance', async () => {
    let chatAttempts = 0
    const s = subject(async input => {
      if (input.method === 'POST' && input.headers?.authorization) {
        if (++chatAttempts === 1) throw Object.assign(new Error('reset'), { code: 'ECONNRESET' })
        return validation
      }
      if (input.method === 'POST') throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })
      return input.headers?.authorization ? json(200, { data: [] }) : unauthorized
    })
    const result = await s.run()
    expect(result.ok).toBe(true)
    expect(s.requests).toHaveLength(5)
    expect(result.diagnostics?.attempts.filter(attempt => attempt.attempt === 2)).toHaveLength(1)
    expect(result.diagnostics?.attempts.filter(attempt => attempt.stage === 'chat_auth')).toHaveLength(1)
  })

  test.each([401, 403])('a real %s after a timeout is never hidden by retries or model fallback', async status => {
    let attempts = 0
    const s = subject(async () => {
      if (++attempts === 1) throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })
      return json(status, { error: { code: 'AccessDenied' } })
    })
    expect(await s.run()).toMatchObject({ ok: false, errorCode: status === 401 ? 'AI_PROVIDER_AUTH_FAILED' : 'AI_PROVIDER_PERMISSION_DENIED' })
    expect(s.requests).toHaveLength(2)
    expect(s.requests.every(request => request.method === 'POST')).toBe(true)
  })

  test('a slow fallback clamps the retry to the remaining budget and skips further requests', async () => {
    let time = 0
    const timeouts: number[] = []
    const result = await probeConnection({ async request(input) {
      timeouts.push(input.timeoutMs!)
      expect(input.connectTimeoutMs).toBe(input.timeoutMs)
      if (input.method === 'POST') {
        time += 20_000
        return json(403, { error: { code: 'model_not_allowed' } })
      }
      time += input.timeoutMs!
      if (timeouts.length === 2) throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })
      return json(200, { data: [] })
    } }, { format: 'openai_compatible', apiKey: 'private-key', baseUrl }, () => time)
    expect(timeouts).toEqual([30_000, 30_000, 10_000])
    expect(result).toMatchObject({ ok: false, errorCode: 'AI_PROVIDER_MODELS_AUTH_TIMEOUT', latencyMs: 60_000,
      diagnostics: { failureStage: 'models_auth' } })
    expect(result.diagnostics?.attempts.at(-1)).toEqual({ stage: 'models_auth', attempt: 1, latencyMs: 0, errorCode: 'AI_PROVIDER_TIMEOUT', skipped: true })
  })

  test('a request that consumes the whole budget is not retried', async () => {
    let time = 0
    let requests = 0
    const result = await probeConnection({ async request() {
      requests++
      time = 60_000
      throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })
    } }, { format: 'openai_compatible', apiKey: 'private-key', baseUrl }, () => time)
    expect(result).toMatchObject({ ok: false, errorCode: 'AI_PROVIDER_TIMEOUT', latencyMs: 60_000 })
    expect(requests).toBe(1)
  })

  test('model discovery remains an independent authenticated models request', async () => {
    const requests: Parameters<CredentialHttpTransport['request']>[0][] = []
    const result = await listUpstreamModels({ async request(input) {
      requests.push(input)
      return json(200, { data: [{ id: 'writer' }, { id: 'reader' }, { id: 'writer' }] })
    } }, baseUrl, 'discovery-key')
    expect(result).toEqual({ models: ['reader', 'writer'] })
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ url: `${baseUrl}models`, headers: { authorization: 'Bearer discovery-key' } })
    expect(requests[0]).not.toHaveProperty('body')
  })
})
