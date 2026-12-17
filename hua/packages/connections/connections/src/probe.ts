/** One credentialed model-list request with a deadline shared by keychain and HTTP. */

import { credentialRef, type CredentialProvider } from '@deepseek-ai/dsh-credentials'
import type { ConnectionRecord } from './index.ts'
import { endpoint, protocol } from './llm.ts'

/** Settings-safe diagnostics. Messages never include provider text, URLs or credential details. */
export interface ConnectionTestResult {
  readonly ok: boolean
  readonly latencyMs: number
  readonly message: string
  readonly status?: number
}

type Diagnostic = Omit<ConnectionTestResult, 'latencyMs'>

function failure(message: string): Diagnostic {
  return { ok: false, message }
}

// Gateways may ignore pagination. Bound the decoded listing even for a chunked response.
async function isListing(response: Response, google: boolean): Promise<boolean> {
  const reader = response.body?.getReader()
  if (!reader) return false
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > 4 * 1024 * 1024) {
      await reader.cancel()
      return false
    }
    text += decoder.decode(value, { stream: true })
  }
  const body: unknown = JSON.parse(text + decoder.decode())
  if (!body || typeof body !== 'object') return false
  if (google) return 'models' in body && Array.isArray(body.models)
  return ('data' in body && Array.isArray(body.data))
    || ('models' in body && body.models !== null && typeof body.models === 'object' && !Array.isArray(body.models))
}

async function listModels(
  record: ConnectionRecord,
  credentials: Pick<CredentialProvider, 'resolve'> | undefined,
  signal: AbortSignal,
): Promise<Diagnostic> {
  if (record.source !== 'byok') return failure('暂不支持测试云端连接')
  const api = record.kind === 'image' && record.format === 'openai-images'
    ? 'openai-completions' : protocol(record.format)
  if (!api) return failure('该协议不支持列出模型')
  if (process.env.HUA_MODEL_MODE !== 'real') return failure('模拟模式下不会访问上游，请切换到真实模式后重试')
  let base: string
  try {
    base = endpoint(record.baseUrl, api)
    if (record.format === 'openai-images' && new URL(base).pathname === '/') base += '/v1'
  } catch {
    return failure('请检查连接地址，使用 HTTPS 或本机回环地址')
  }
  if (!credentials || !record.secretRef) return failure('请先配置钥匙串凭据')
  let key: string
  try {
    const credential = await credentials.resolve(credentialRef(record.secretRef))
    if (credential?.source !== 'keychain' || !/^[!-~]+$/.test(credential.value)) return failure('请检查钥匙串中的 API 密钥')
    key = credential.value
  } catch {
    return failure('无法读取钥匙串，请检查凭据配置')
  }

  signal.throwIfAborted()
  const headers = new Headers({ accept: 'application/json' })
  let path = '/models'
  if (api === 'anthropic-messages') {
    path = '/v1/models?limit=1'
    headers.set('anthropic-version', '2023-06-01')
    headers.set('x-api-key', key)
  } else if (api === 'google-generative-ai') {
    path = '/models?pageSize=1'
    headers.set('x-goog-api-key', key)
  } else {
    headers.set('authorization', `Bearer ${key}`)
  }
  const response = await fetch(base + path, { method: 'GET', headers, redirect: 'error', signal })
  const { status } = response
  if (!response.ok) {
    const message = status === 401 || status === 403 ? '认证失败，请检查 API 密钥及权限' : '无法获取模型列表，请检查地址和上游服务'
    return { ok: false, status, message: `HTTP ${status}，${message}` }
  }
  if (!await isListing(response, api === 'google-generative-ai').catch(() => false)) {
    return { ...failure('上游未返回有效的模型列表，请检查地址与协议'), status }
  }
  return { ok: true, status, message: '连接成功，已获取模型列表' }
}

/** Abort on timeout or connection edit, even if the keychain is still locked. */
export async function testConnection(
  record: ConnectionRecord | undefined,
  credentials: Pick<CredentialProvider, 'resolve'> | undefined,
  controller: AbortController,
  timeoutMs: number,
): Promise<ConnectionTestResult> {
  const start = performance.now()
  if (!record) return { ...failure('找不到该连接'), latencyMs: 0 }
  const { signal } = controller
  const timer = setTimeout(() => { controller.abort('timeout') }, timeoutMs)
  const cancelled = Promise.withResolvers<Diagnostic>()
  signal.addEventListener('abort', () => {
    cancelled.resolve(failure(signal.reason === 'timeout' ? '连接测试超时，请检查网络后重试' : '连接已更改或测试已取消'))
  }, { once: true })
  try {
    const result = await Promise.race([
      cancelled.promise,
      listModels(record, credentials, signal).catch(() => failure('无法连接上游，请检查网络和地址')),
    ])
    return { ...result, latencyMs: Math.round(performance.now() - start) }
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}
