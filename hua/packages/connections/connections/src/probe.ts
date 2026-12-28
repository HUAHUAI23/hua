/** Free connection test: authenticated model-list requests with a deadline shared by keychain and HTTP. */

import { credentialRef, type CredentialProvider } from '@deepseek-ai/dsh-credentials'
import { byokTransport } from './byok.ts'
import type { GenerationVendors } from './generation-vendors.ts'
import type { ConnectionRecord } from './index.ts'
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
}

type Diagnostic = Omit<ConnectionTestResult, 'latencyMs'>

const MAX_LISTING_BYTES = 4 * 1024 * 1024
/** Provider error codes for an exhausted account, as sent by OpenAI, Volcengine, Anthropic and common relays. */
const QUOTA_ERROR = /insufficient[_ ]?(?:user[_ ]?)?(?:quota|balance|credits?)|accountoverdue|quota[_ ]?exceeded|exceeded_current_quota|credit balance|余额不足|额度不足|欠费/i
/** Google answers a bad key with HTTP 400, so the status alone does not identify it. */
const KEY_ERROR = /api_key_invalid|invalid[_ ]?api[_ ]?key|incorrect api key|api key not valid/i

function failure(outcome: ConnectionTestOutcome, message: string): Diagnostic {
  return { ok: false, outcome, message }
}

// Gateways may ignore pagination. Bound the decoded body even for a chunked response.
async function readText(response: Response): Promise<string | undefined> {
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

function isListing(text: string, google: boolean): boolean {
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch (_notJson) {
    // _notJson: a web page or plain text is not a model list.
    return false
  }
  if (!body || typeof body !== 'object') return false
  if (google) return 'models' in body && Array.isArray(body.models)
  return ('data' in body && Array.isArray(body.data))
    || ('models' in body && body.models !== null && typeof body.models === 'object' && !Array.isArray(body.models))
}

function rejected(status: number, text: string): Diagnostic {
  const result = (outcome: ConnectionTestOutcome, message: string): Diagnostic => ({ ok: false, outcome, status, message: `HTTP ${status}，${message}` })
  if (status === 402 || ([400, 403, 429].includes(status) && QUOTA_ERROR.test(text))) return result('quota', '账户余额或额度不足')
  if (status === 401 || status === 403 || (status === 400 && KEY_ERROR.test(text))) return result('auth', '认证失败，请检查 API 密钥及权限')
  if (status === 429) return result('rate_limited', '请求过于频繁，请稍后重试')
  if (status >= 500) return result('unavailable', '上游服务暂时不可用')
  return result('endpoint', '无法获取模型列表，请检查地址和上游服务')
}

interface ListingRequest {
  readonly google: boolean
  readonly headers: Headers
  /** Addresses to try in order while the previous one offers no model list. */
  readonly urls: readonly string[]
}

function listingRequest(record: ConnectionRecord, base: string, key: string): ListingRequest {
  const headers = new Headers({ accept: 'application/json' })
  const api = protocol(record.format)
  if (api === 'anthropic-messages') {
    headers.set('anthropic-version', '2023-06-01')
    headers.set('x-api-key', key)
    return { google: false, headers, urls: [`${base}/v1/models?limit=1`] }
  }
  if (api === 'google-generative-ai') {
    headers.set('x-goog-api-key', key)
    return { google: true, headers, urls: [`${base}/models?pageSize=1`] }
  }
  headers.set('authorization', `Bearer ${key}`)
  const urls = [`${base}/models`]
  // Relays that resell media models usually list them at the root of their domain.
  if (record.kind !== 'llm') urls.push(`${new URL(base).origin}/v1/models`)
  return { google: false, headers, urls: [...new Set(urls)] }
}

/** Media formats whose services list models with the same Bearer request as OpenAI. */
const LISTING_MEDIA_FORMATS = ['openai-images', 'volcengine-ark']

const probeMessages: Record<ConnectionTestOutcome, string> = {
  ok: '连接成功', unverified: '地址可访问，未验证密钥', unsupported: '此厂商不支持测试',
  auth: '请检查密钥', keychain: '无法读取密钥', quota: '余额不足', rate_limited: '请求过于频繁',
  endpoint: '请检查连接地址', unreachable: '无法连接上游', unavailable: '上游服务不可用',
  cancelled: '测试已取消', skipped: '已跳过测试',
}

async function listModels(
  record: ConnectionRecord,
  credentials: Pick<CredentialProvider, 'resolve'> | undefined,
  signal: AbortSignal,
  vendors?: GenerationVendors,
): Promise<Diagnostic> {
  if (record.source !== 'byok') return failure('unsupported', '暂不支持测试云端连接')
  const plugin = vendors?.get(record.vendor)
  const offer = plugin?.vendor.offers[record.kind]
  if ((record.pluginVendor || plugin) && (!plugin?.probe || !offer
    || (record.format !== offer.format && record.format !== offer.relayFormat))) {
    return failure('unsupported', probeMessages.unsupported)
  }
  const api = plugin ? 'plugin' : record.kind !== 'llm' && LISTING_MEDIA_FORMATS.includes(record.format)
    ? 'openai-completions' : protocol(record.format)
  if (!api) return failure('unsupported', '该协议不支持列出模型')
  if (process.env.HUA_MODEL_MODE !== 'real') return failure('skipped', '模拟模式下不会访问上游，请切换到真实模式后重试')
  let base: string
  try {
    base = endpoint(record.baseUrl, api)
    if (!plugin && record.format === 'openai-images' && new URL(base).pathname === '/') base += '/v1'
  } catch {
    return failure('endpoint', '请检查连接地址，使用 HTTPS 或本机回环地址')
  }
  if (!credentials || !record.secretRef) return failure('auth', '请先配置钥匙串凭据')
  let key: string
  try {
    const credential = await credentials.resolve(credentialRef(record.secretRef))
    if (credential?.source !== 'keychain' || !/^[!-~]+$/.test(credential.value)) return failure('auth', '请检查钥匙串中的 API 密钥')
    key = credential.value
  } catch {
    return failure('keychain', '无法读取钥匙串，请检查凭据配置')
  }

  signal.throwIfAborted()
  if (plugin?.probe && record.kind !== 'llm') {
    const transport = byokTransport(record, key, signal, { request: fetch }, () => { signal.throwIfAborted() })
    const { outcome, status } = await plugin.probe({ kind: record.kind, format: record.format, baseUrl: base, signal, transport })
    if (typeof outcome !== 'string' || !Object.hasOwn(probeMessages, outcome)
      || (status !== undefined && (!Number.isInteger(status) || status < 100 || status > 599))) {
      return failure('unavailable', probeMessages.unavailable)
    }
    return { ok: outcome === 'ok' || outcome === 'unverified', outcome, message: probeMessages[outcome],
      ...(status !== undefined && { status }) }
  }
  const { google, headers, urls } = listingRequest(record, base, key)
  let last: Diagnostic = failure('endpoint', '上游未返回有效的模型列表，请检查地址与协议')
  let notFound = 0
  for (const url of urls) {
    const response = await fetch(url, { method: 'GET', headers, redirect: 'error', signal })
    const { status } = response
    const text = await readText(response) ?? ''
    if (response.ok && isListing(text, google)) return { ok: true, outcome: 'ok', status, message: '连接成功，已获取模型列表' }
    last = response.ok
      ? { ...failure('endpoint', '上游未返回有效的模型列表，请检查地址与协议'), status }
      : rejected(status, text)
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
): Promise<ConnectionTestResult> {
  const start = performance.now()
  if (!record) return { ...failure('cancelled', '找不到该连接'), latencyMs: 0 }
  const { signal } = controller
  const timer = setTimeout(() => { controller.abort('timeout') }, timeoutMs)
  const cancelled = Promise.withResolvers<Diagnostic>()
  signal.addEventListener('abort', () => {
    cancelled.resolve(signal.reason === 'timeout'
      ? failure('unreachable', '连接测试超时，请检查网络后重试')
      : failure('cancelled', '连接已更改或测试已取消'))
  }, { once: true })
  try {
    const result = await Promise.race([
      cancelled.promise,
      listModels(record, credentials, signal, vendors).catch(() => failure('unreachable', '无法连接上游，请检查网络和地址')),
    ])
    return { ...result, latencyMs: Math.round(performance.now() - start) }
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}
