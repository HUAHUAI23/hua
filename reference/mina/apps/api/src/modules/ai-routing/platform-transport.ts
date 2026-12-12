/**
 * Plain fetch for the connection test of platform channels. Unlike an account's connection, an
 * administrator's channel may legitimately point at an internal or plain-HTTP gateway, exactly as
 * the platform's generation traffic does, so it is not held to the public-HTTPS pinning rules.
 */
import type { CredentialHttpTransport, SafeCredentialRequest, SafeCredentialResponse } from '../ai-credentials/credential-http-transport'

const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_RESPONSE_LIMIT = 2 * 1024 * 1024

export class FetchChannelTransport implements CredentialHttpTransport {
  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  async request(input: SafeCredentialRequest): Promise<SafeCredentialResponse> {
    const timeout = AbortSignal.timeout(input.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    const response = await this.fetchImpl(input.url, {
      method: input.method ?? 'GET',
      ...(input.headers ? { headers: input.headers } : {}),
      ...(input.body !== undefined ? { body: input.body } : {}),
      redirect: 'manual',
      signal: input.signal ? AbortSignal.any([input.signal, timeout]) : timeout,
    })
    const body = new Uint8Array(await response.arrayBuffer())
    const limit = input.maxResponseBytes ?? DEFAULT_RESPONSE_LIMIT
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers.entries()),
      // A model list larger than the limit is still an answer; only its size is cut.
      body: body.byteLength > limit ? body.slice(0, limit) : body,
    }
  }
}
