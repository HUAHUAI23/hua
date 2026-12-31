/** Free model listing or HEAD requests to configured relay paths with one deadline. */

import { credentialRef, type CredentialProvider } from '@deepseek-ai/dsh-credentials'
import { authenticate, decodeKeys } from './auth.ts'
import { byokTransport, pathContainsKey, savedKey } from './byok.ts'
import type { GenerationVendors } from './generation-vendors.ts'
import type { ConnectionRecord } from './index.ts'
import { endpointIssue, endpointOperations, validChatId } from './types.ts'
import { endpoint, protocol } from './llm.ts'

/**
 * What a test found out.
 * - `ok`: the address answered with its model list, so the key was accepted.
 * - `unverified`: the address answered but offers no model list, so the key was not checked.
 * - `skipped`: nothing was sent, because the app runs with simulated models.
 * - `unsupported`: nothing was sent, because this kind of connection has no free request.
 * - `auth`: the key was refused, is missing or cannot be read. `keychain`: the system key storage failed.
 * - `quota`: the account has no balance or allowance. `rate_limited`: too many requests.
 * - `unreachable`: no answer from the address. `endpoint`: the answer is not a model API.
 * - `unavailable`: the service reported an error of its own. `cancelled`: the connection changed or is gone.
 */
export type ConnectionTestOutcome =
  | 'ok' | 'unverified' | 'skipped' | 'unsupported' | 'auth' | 'keychain' | 'quota' | 'rate_limited'
  | 'unreachable' | 'endpoint' | 'unavailable' | 'cancelled'

/** Settings-safe diagnostics. Messages never include provider text, URLs or credential details. */
export interface ConnectionTestResult {
  /** Whether the test found no problem; `unverified` counts as no problem. */
  readonly ok: boolean
  readonly outcome: ConnectionTestOutcome
  readonly latencyMs: number
  readonly message: string
  readonly status?: number
  /** Request pathname without origin, credentials or query. */
  readonly path?: string
}

type Diagnostic = Omit<ConnectionTestResult, 'latencyMs'>

const MAX_LISTING_BYTES = 4 * 1024 * 1024
/** Provider error codes for an exhausted account, as sent by providers and relays. */
const QUOTA_ERROR = /insufficient[_ ]?(?:user[_ ]?)?(?:quota|balance|credits?)|accountoverdue|quota[_ ]?exceeded|exceeded_current_quota|credit balance|余额不足|额度不足|欠费/i
/** Some providers answer a bad key with HTTP 400, so the status alone does not identify it. */
const KEY_ERROR = /api_key_invalid|invalid[_ ]?api[_ ]?key|incorrect api key|api key not valid/i

function failure(outcome: ConnectionTestOutcome, message: string): Diagnostic {
  return { ok: false, outcome, message }
}

// Gateways may ignore pagination. Bound the decoded body even for a chunked response.
export async function readText(response: Response): Promise<string | undefined> {
  const reader = response.body?.getReader()
  if (!reader) return undefined
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > MAX_LISTING_BYTES) {
      await reader.cancel()
      return undefined
    }
    text += decoder.decode(value, { stream: true })
  }
  return text + decoder.decode()
}

function isListing(text: string, modelsField: boolean): boolean {
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch (_notJson) {
    // _notJson: a web page or plain text is not a model list.
    return false
  }
  if (!body || typeof body !== 'object') return false
  if (modelsField) return 'models' in body && Array.isArray(body.models)
  return ('data' in body && Array.isArray(body.data))
    || ('models' in body && body.models !== null && typeof body.models === 'object' && !Array.isArray(body.models))
}

export function rejected(status: number, text: string): Diagnostic {
  const result = (outcome: ConnectionTestOutcome, message: string): Diagnostic => ({ ok: false, outcome, status, message: `HTTP ${status}，${message}` })
  if (status === 402 || ([400, 403, 429].includes(status) && QUOTA_ERROR.test(text))) return result('quota', '账户余额或额度不足')
  if (status === 401 || status === 403 || (status === 400 && KEY_ERROR.test(text))) return result('auth', '认证失败，请检查 API 密钥及权限')
  if (status === 429) return result('rate_limited', '请求过于频繁，请稍后重试')
  if (status >= 500) return result('unavailable', '上游服务暂时不可用')
  return result('endpoint', '无法获取模型列表，请检查地址和上游服务')
}

interface ListingRequest {
  readonly modelsField: boolean
  readonly headers: Headers
  /** Addresses to try in order while the previous one offers no model list. */
  readonly urls: readonly string[]
}

function listingRequest(record: Pick<ConnectionRecord, 'format' | 'kind'>, base: string, key: string, limit = 1): ListingRequest {
  const headers = new Headers({ accept: 'application/json' })
  const api = protocol(record.format)
  if (api === 'anthropic-messages') {
    headers.set('anthropic-version', '2023-06-01')
    headers.set('x-api-key', key)
    return { modelsField: false, headers, urls: [`${base}/v1/models?limit=${limit}`] }
  }
  if (api === 'google-generative-ai') {
    headers.set('x-goog-api-key', key)
    return { modelsField: true, headers, urls: [`${base}/models?pageSize=${limit}`] }
  }
  headers.set('authorization', `Bearer ${key}`)
  const urls = [`${base}/models`]
  return { modelsField: false, headers, urls }
}

export function mediaListing(plugin: NonNullable<ReturnType<GenerationVendors['get']>>, base: string): ListingRequest {
  const probe = plugin.probe
  if (!probe || typeof probe === 'function') throw new Error('Expected a model listing')
  const headers = new Headers({ accept: 'application/json' })
  const address = new URL(base)
  const prefix = address.pathname === '/' ? probe.root ?? '' : ''
  const urls = [base + prefix + probe.path + (probe.query ? '?' + probe.query : '')]
  if (probe.fallback) urls.push(address.origin + probe.fallback)
  return { modelsField: probe.field === 'models', headers, urls: [...new Set(urls)] }
}

const probeMessages: Record<ConnectionTestOutcome, string> = {
  ok: '连接成功', unverified: '地址可访问，未验证密钥', unsupported: '此厂商不支持测试',
  auth: '请检查密钥', keychain: '无法读取密钥', quota: '余额不足', rate_limited: '请求过于频繁',
  endpoint: '请检查连接地址', unreachable: '无法连接上游', unavailable: '上游服务不可用',
  cancelled: '测试已取消', skipped: '已跳过测试',
}

function diagnosticPath(path: string, key: string): string {
  const masked = path.replaceAll(key, '••••')
  // 混合编码时不回显解码后的路径，避免引入控制字符或改变路径段。
  return pathContainsKey(masked, key) ? '/••••' : masked
}

async function listModels(
  record: ConnectionRecord,
  credentials: Pick<CredentialProvider, 'resolve'> | undefined,
  signal: AbortSignal,
  reportPath: (path: string) => void,
  vendors?: GenerationVendors,
  model?: string,
): Promise<Diagnostic> {
  if (record.source !== 'byok') return failure('unsupported', '暂不支持测试云端连接')
  const plugin = vendors?.resolve(record)
  const offer = plugin?.vendor.offers[record.kind]
  if (record.kind !== 'llm' && (!plugin?.probe || !offer
    || (record.format !== offer.format && record.format !== offer.relayFormat))) {
    return failure('unsupported', probeMessages.unsupported)
  }
  const api = plugin ? 'plugin' : protocol(record.format)
  if (!api) return failure('unsupported', '该协议不支持列出模型')
  if (process.env.HUA_MODEL_MODE !== 'real') return failure('skipped', '模拟模式下不会访问上游，请切换到真实模式后重试')
  let base: string
  try {
    base = endpoint(record.baseUrl, api)
  } catch {
    return failure('endpoint', '请检查连接地址，使用 HTTPS 或本机回环地址')
  }
  if (!credentials || !record.secretRef) return failure('auth', '请先配置钥匙串凭据')
  let key: string
  try {
    const saved = savedKey(await credentials.resolve(credentialRef(record.secretRef)))
    if (saved === undefined) return failure('auth', '请检查钥匙串中的 API 密钥')
    key = saved
  } catch {
    return failure('keychain', '无法读取钥匙串，请检查凭据配置')
  }

  signal.throwIfAborted()
  const safePath = (path: string) => Object.values(decodeKeys(record, key)).reduce(diagnosticPath, path)
  if (record.endpoints) {
    const transport = byokTransport(record, key, signal, { request: fetch }, () => { signal.throwIfAborted() }, vendors)
    const name = model && (record.modelAliases?.[model] ?? model.split('/').at(-1))
    const operations = endpointOperations(vendors?.offer(record)?.endpoints)
    if (endpointIssue(operations, record.endpoints)) return failure('endpoint', probeMessages.endpoint)
    for (const operation of operations) {
      const url = transport.customEndpoint(operation, name || 'probe', 'probe')
      if (!url) continue
      const path = safePath(url.pathname)
      reportPath(path)
      // HEAD 不创建收费任务。只支持 POST 的中转和不存在的探测任务都不能验证密钥。
      const response = await transport.request(url, { method: 'HEAD' }).catch(() => undefined)
      if (!response) return { ...failure('unreachable', probeMessages.unreachable), path }
      const { status } = response
      if (response.ok || status === 405 || (operation === 'videoQuery' && status === 404)) continue
      const result = rejected(status, '')
      return { ...result, path, message: `${path} · HTTP ${status} · ${probeMessages[result.outcome]}` }
    }
    return { ok: true, outcome: 'unverified', message: probeMessages.unverified }
  }
  if (typeof plugin?.probe === 'function' && record.kind !== 'llm') {
    const transport = byokTransport(record, key, signal, { request: fetch }, () => { signal.throwIfAborted() }, vendors)
    const { outcome, status } = await plugin.probe({ kind: record.kind, format: record.format, baseUrl: base, signal, transport })
    if (typeof outcome !== 'string' || !Object.hasOwn(probeMessages, outcome)
      || (status !== undefined && (!Number.isInteger(status) || status < 100 || status > 599))) {
      return failure('unavailable', probeMessages.unavailable)
    }
    return { ok: outcome === 'ok' || outcome === 'unverified', outcome, message: probeMessages[outcome],
      ...(status !== undefined && { status }) }
  }
  const { modelsField, headers, urls } = plugin ? mediaListing(plugin, base) : listingRequest(record, base, key)
  let last: Diagnostic = failure('endpoint', '上游未返回有效的模型列表，请检查地址与协议')
  let notFound = 0
  for (const url of urls) {
    const path = safePath(new URL(url).pathname)
    if (record.kind !== 'llm') reportPath(path)
    const request = new Request(url, { method: 'GET', headers, redirect: 'error', signal })
    if (plugin) await authenticate(plugin, record, key, request, signal)
    signal.throwIfAborted()
    const response = await fetch(url, { method: 'GET', headers: request.headers, redirect: 'error', signal }).catch(() => undefined)
    if (!response) return { ...failure('unreachable', probeMessages.unreachable), ...(record.kind !== 'llm' && { path }) }
    const { status } = response
    const text = await readText(response) ?? ''
    if (response.ok && isListing(text, modelsField)) return { ok: true, outcome: 'ok', status, message: '连接成功，已获取模型列表' }
    last = response.ok
      ? { ...failure('endpoint', '上游未返回有效的模型列表，请检查地址与协议'), status }
      : rejected(status, text)
    if (record.kind !== 'llm') last = { ...last, path }
    if (status === 404) notFound++
    // A refused key, an empty account or a failing service is the same at every address.
    if (last.outcome !== 'endpoint') return last
  }
  // Media relays often have no model list at all; generation may still work.
  if (record.kind !== 'llm' && notFound === urls.length) {
    return { ok: true, outcome: 'unverified', status: 404, message: '地址可以访问，但没有提供模型列表，未检查密钥' }
  }
  return last
}

/** Abort on timeout or connection edit, even if the keychain is still locked. */
export async function testConnection(
  record: ConnectionRecord | undefined,
  credentials: Pick<CredentialProvider, 'resolve'> | undefined,
  controller: AbortController,
  timeoutMs: number,
  vendors?: GenerationVendors,
  model?: string,
): Promise<ConnectionTestResult> {
  const start = performance.now()
  if (!record) return { ...failure('cancelled', '找不到该连接'), latencyMs: 0 }
  const { signal } = controller
  const timer = setTimeout(() => { controller.abort('timeout') }, timeoutMs)
  let activePath: string | undefined
  const cancelled = Promise.withResolvers<Diagnostic>()
  signal.addEventListener('abort', () => {
    cancelled.resolve(signal.reason === 'timeout'
      ? { ...failure('unreachable', '连接测试超时，请检查网络后重试'), ...(activePath && { path: activePath }) }
      : failure('cancelled', '连接已更改或测试已取消'))
  }, { once: true })
  try {
    const result = await Promise.race([
      cancelled.promise,
      listModels(record, credentials, signal, path => { activePath = path }, vendors, model).catch(() => failure('unreachable', '无法连接上游，请检查网络和地址')),
    ])
    return { ...result, latencyMs: Math.round(performance.now() - start) }
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}

/** A draft stays in memory for one request. Only model identifiers and safe diagnostics leave the Host. */
export interface ChatProbeInput {
  readonly id?: string
  readonly format: string
  readonly baseUrl?: string
  readonly secret?: string
  /** Omit for discovery. Only an explicit model test sends a billable request. */
  readonly model?: string
}

/** Results of a manual chat probe. */
export interface ChatProbeResult {
  readonly outcome: ConnectionTestOutcome | 'model' | 'empty'
  readonly models?: readonly string[]
}

export function parseReply(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text)
    if (value && typeof value === 'object' && !Array.isArray(value)) return Object.fromEntries(Object.entries(value))
  } catch (_invalidJson) {
    // A login page or incomplete response is not evidence of a successful model call.
  }
  return undefined
}

export function advertisedModels(body: Record<string, unknown>, modelsField: boolean, key: string): ChatProbeResult {
  const entries = modelsField ? body.models : body.data
  const ids = new Set<string>()
  if (!Array.isArray(entries)) return { outcome: 'unsupported' }
  for (const value of entries) {
    const item: unknown = value
    if (!item || typeof item !== 'object') continue
    const id: unknown = modelsField && 'name' in item ? item.name : 'id' in item ? item.id : undefined
    if (typeof id !== 'string' || id.includes(key)) continue
    const model = modelsField ? id.replace(/^models\//u, '') : id
    if (validChatId(model)) ids.add(model)
  }
  return ids.size ? { outcome: 'ok', models: [...ids] } : { outcome: 'empty' }
}

function chatRequest(api: string, base: string, model: string) {
  const messages = [{ role: 'user', content: 'Hi' }]
  switch (api) {
    case 'anthropic-messages':
      return { url: `${base}/v1/messages`, data: { model, messages, max_tokens: 1 }, field: 'content' }
    case 'google-generative-ai':
      return {
        url: `${base}/models/${model.split('/').map(encodeURIComponent).join('/')}:generateContent`,
        data: { contents: [{ parts: [{ text: 'Hi' }] }], generationConfig: { maxOutputTokens: 1 } }, field: 'candidates',
      }
    case 'openai-responses':
      return { url: `${base}/responses`, data: { model, input: 'Hi', max_output_tokens: 16 }, field: 'output' }
    default:
      return { url: `${base}/chat/completions`, data: { model, messages, max_tokens: 1 }, field: 'choices' }
  }
}

/** Check a draft without saving it, retrying, following redirects, or returning upstream error text. */
export async function probeChat(
  input: ChatProbeInput, saved: ConnectionRecord | undefined, credentials: Pick<CredentialProvider, 'resolve'>,
  signal: AbortSignal,
): Promise<ChatProbeResult> {
  const api = protocol(input.format)
  if (!api) return { outcome: 'unsupported' }
  if (process.env.HUA_MODEL_MODE !== 'real') return { outcome: 'skipped' }
  const address = input.baseUrl ?? saved?.baseUrl
  if (!address) return { outcome: 'endpoint' }
  let base: string
  try {
    base = endpoint(address, api)
  } catch {
    return { outcome: 'endpoint' }
  }
  let key = input.secret
  if (key === undefined && saved?.secretRef && new URL(saved.baseUrl).origin === new URL(base).origin) {
    try {
      key = savedKey(await credentials.resolve(credentialRef(saved.secretRef)))
    } catch {
      return { outcome: 'keychain' }
    }
  }
  if (!key || !/^[!-~]+$/u.test(key)) return { outcome: 'auth' }
  const { urls, headers, modelsField } = listingRequest({ format: input.format, kind: 'llm' }, base, key, 1000)
  if (input.model !== undefined && !validChatId(input.model)) return { outcome: 'model' }
  const test = input.model === undefined ? undefined : chatRequest(api, base, input.model)
  if (test) headers.set('content-type', 'application/json')
  signal.throwIfAborted()
  const url = test?.url ?? urls[0]
  if (!url) return { outcome: 'unsupported' }
  const response = await fetch(url, {
    headers, signal, redirect: 'error',
    ...(test && { method: 'POST', body: JSON.stringify(test.data) }),
  })
  const text = await readText(response) ?? ''
  const status = response.status
  if (!response.ok) {
    const { outcome } = rejected(status, text)
    if (!test && [404, 405, 501].includes(status)) return { outcome: 'unsupported' }
    if (test && (status === 404 || (outcome === 'endpoint' && /model[_ -]?(?:not[_ -]?found|invalid)|invalid[_ -]?model|model.*(?:not exist|not supported|unknown)|模型.*不存在/iu.test(text)))) {
      return { outcome: 'model' }
    }
    return { outcome }
  }
  const body = parseReply(text)
  if (!body) return { outcome: 'endpoint' }
  if (!test) return advertisedModels(body, modelsField, key)
  const output = body[test.field]
  return { outcome: Array.isArray(output) && output.length > 0 ? 'ok' : 'unavailable' }
}
