/**
 * WeChat Pay API v3 transport: RSA-SHA256 (`WECHATPAY2-SHA256-RSA2048`) request signing,
 * response and callback signature verification, and `AEAD_AES_256_GCM` resource decryption.
 */
import {
  createDecipheriv, createPrivateKey, createPublicKey, createSign, createVerify, randomBytes,
  X509Certificate, type KeyObject,
} from 'node:crypto'
import { PaymentGatewayError } from '../gateway.ts'

export const WECHAT_PAY_GATEWAY_URL = 'https://api.mch.weixin.qq.com'

const DEFAULT_TIMEOUT_MS = 15_000
const MAX_CLOCK_SKEW_SECONDS = 300
const GCM_NONCE_BYTES = 12
const GCM_TAG_BYTES = 16
const SIGNATURE_HEADERS = ['wechatpay-signature', 'wechatpay-serial', 'wechatpay-timestamp', 'wechatpay-nonce'] as const
const RETRYABLE_PROVIDER_CODES = new Set([
  'SYSTEM_ERROR', 'SYSTEMERROR', 'BANK_ERROR', 'BANKERROR', 'FREQUENCY_LIMITED', 'RATELIMIT_EXCEEDED',
])

export type WechatFetch = (input: string, init: RequestInit) => Promise<Response>

const armor = (body: string, label: string) =>
  `-----BEGIN ${label}-----\n${body.match(/.{1,64}/g)!.join('\n')}\n-----END ${label}-----\n`

/**
 * Loads a merchant API private key from PEM or bare Base64 in PKCS#8 or PKCS#1 encoding.
 * @param text - PEM or bare Base64 private key material.
 * @returns Parsed RSA private key object.
 */
export function loadWechatPrivateKey(text: string): KeyObject {
  const value = text.trim()
  if (value.includes('-----BEGIN')) return createPrivateKey(value)
  const body = value.replace(/\s+/g, '')
  if (!body) throw new Error('Invalid merchant private key')
  try {
    return createPrivateKey(armor(body, 'PRIVATE KEY'))
  } catch {
    return createPrivateKey(armor(body, 'RSA PRIVATE KEY'))
  }
}

/**
 * Loads a WeChat Pay platform public key (PEM or bare Base64) or legacy X.509 platform certificate.
 * Never fetches trust material dynamically from callback headers.
 * @param text - PEM public key, bare Base64 SubjectPublicKeyInfo, or PEM X.509 certificate.
 * @returns Parsed platform public key object.
 */
export function loadWechatPlatformKey(text: string): KeyObject {
  const value = text.trim()
  if (value.includes('CERTIFICATE')) return new X509Certificate(value).publicKey
  if (value.includes('-----BEGIN')) return createPublicKey(value)
  const body = value.replace(/\s+/g, '')
  if (!body) throw new Error('Invalid WeChat platform public key')
  try {
    return createPublicKey(armor(body, 'PUBLIC KEY'))
  } catch {
    return createPublicKey(armor(body, 'RSA PUBLIC KEY'))
  }
}

/**
 * Builds the canonical multi-line signing string for an outgoing WeChat Pay API v3 request.
 * @param method - Uppercase HTTP method.
 * @param path - Request path and query string starting with `/`.
 * @param timestamp - Unix epoch seconds as decimal text.
 * @param nonce - Per-request random nonce.
 * @param body - Exact serialized JSON request body, or empty string when omitted.
 * @returns Canonical message signed under `WECHATPAY2-SHA256-RSA2048`.
 */
export function wechatSignatureMessage(
  method: string, path: string, timestamp: string, nonce: string, body: string,
): string {
  return `${method}\n${path}\n${timestamp}\n${nonce}\n${body}\n`
}

/**
 * Verifies a Base64 `RSA-SHA256` signature from WeChat Pay, rejecting `WECHATPAY/SIGNTEST/` probes.
 * @param message - Canonical signed text.
 * @param signature - Base64 signature header value.
 * @param key - Configured WeChat Pay platform public key.
 * @returns `true` when the signature verifies against `key`.
 */
export function verifyWechatSignature(message: string, signature: string, key: KeyObject): boolean {
  if (signature.startsWith('WECHATPAY/SIGNTEST/')) return false
  try {
    return createVerify('RSA-SHA256').update(message, 'utf8').verify(key, signature, 'base64')
  } catch {
    return false
  }
}

function headerValue(headers: Headers | Readonly<Record<string, string>>, lowerName: string): string | undefined {
  if (headers instanceof Headers) return headers.get(lowerName) ?? undefined
  if (lowerName in headers) return headers[lowerName]
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lowerName) return value
  }
  return undefined
}

function matchesKeyId(serial: string | undefined, keyId: string): boolean {
  if (!serial) return false
  return keyId.startsWith('PUB_KEY_ID_') ? serial === keyId : serial.toUpperCase() === keyId.toUpperCase()
}

/**
 * Checks key identifier, 5-minute timestamp freshness, and RSA-SHA256 signature on a response or
 * callback message, including empty `204` bodies.
 * @param body - Exact raw HTTP payload text.
 * @param headers - Response `Headers` or callback header map.
 * @param key - Configured WeChat Pay platform public key.
 * @param keyId - Expected `PUB_KEY_ID_...` or platform certificate hex serial number.
 * @param now - Current epoch milliseconds.
 * @returns `true` when headers and signature are fresh and authentic.
 */
export function verifyWechatMessage(
  body: string,
  headers: Headers | Readonly<Record<string, string>>,
  key: KeyObject,
  keyId: string,
  now: number,
): boolean {
  const timestamp = headerValue(headers, 'wechatpay-timestamp') ?? ''
  const nonce = headerValue(headers, 'wechatpay-nonce')
  const signature = headerValue(headers, 'wechatpay-signature')
  const serial = headerValue(headers, 'wechatpay-serial')
  const signatureType = headerValue(headers, 'wechatpay-signature-type')
  return Boolean(
    /^\d{10,}$/.test(timestamp)
    && Math.abs(now / 1000 - Number(timestamp)) <= MAX_CLOCK_SKEW_SECONDS
    && nonce
    && signature
    && matchesKeyId(serial, keyId)
    && (!signatureType || signatureType === 'WECHATPAY2-SHA256-RSA2048')
    && verifyWechatSignature(`${timestamp}\n${nonce}\n${body}\n`, signature, key),
  )
}

function objectJson(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Expected a JSON object')
  return parsed as Record<string, unknown>
}

function tryObjectJson(raw: string): Record<string, unknown> | undefined {
  try {
    return objectJson(raw)
  } catch {
    return undefined
  }
}

/**
 * Decrypts a WeChat Pay API v3 callback `resource` envelope with the merchant's 32-byte API v3 key.
 * @param resource - Callback `resource` object carrying `ciphertext`, `nonce`, and `associated_data`.
 * @param apiV3Key - 32-byte ASCII API v3 secret key.
 * @returns Decrypted JSON object payload.
 */
export function decryptWechatResource(resource: Record<string, unknown>, apiV3Key: string): Record<string, unknown> {
  if (
    resource.algorithm !== 'AEAD_AES_256_GCM'
    || typeof resource.ciphertext !== 'string'
    || typeof resource.nonce !== 'string'
    || Buffer.byteLength(resource.nonce, 'utf8') !== GCM_NONCE_BYTES
    || (resource.associated_data !== undefined && typeof resource.associated_data !== 'string')
  ) {
    throw new PaymentGatewayError('NOTIFY_INVALID', false)
  }
  try {
    const ciphertext = Buffer.from(resource.ciphertext, 'base64')
    if (ciphertext.length <= GCM_TAG_BYTES) throw new Error('Missing ciphertext')
    const decipher = createDecipheriv('aes-256-gcm', Buffer.from(apiV3Key, 'utf8'), Buffer.from(resource.nonce, 'utf8'))
    decipher.setAAD(Buffer.from(resource.associated_data ?? '', 'utf8'))
    decipher.setAuthTag(ciphertext.subarray(-GCM_TAG_BYTES))
    const plaintext = Buffer.concat([decipher.update(ciphertext.subarray(0, -GCM_TAG_BYTES)), decipher.final()]).toString('utf8')
    return objectJson(plaintext)
  } catch {
    throw new PaymentGatewayError('NOTIFY_DECRYPT_FAILED', false)
  }
}

/** Preserves WeChat Pay v3 business error codes so callers can separate missing/paid races from bad keys. */
export class WechatApiError extends PaymentGatewayError {
  constructor(readonly status: number, readonly providerCode: string, message?: string) {
    super(
      `WECHAT_${providerCode}`,
      status >= 500 || status === 429 || status === 408 || RETRYABLE_PROVIDER_CODES.has(providerCode),
      message?.slice(0, 300),
    )
    this.name = 'WechatApiError'
  }
}

export interface WechatClientOptions {
  mchId: string
  merchantPrivateKey: KeyObject
  merchantCertificateSerialNumber: string
  platformKey: KeyObject
  platformKeyId: string
  gatewayUrl?: string
  fetch?: WechatFetch
  now?: () => number
  timeoutMs?: number
}

/** Signed HTTP client for one WeChat Pay API v3 merchant configuration. */
export class WechatClient {
  readonly #options: WechatClientOptions

  constructor(options: WechatClientOptions) {
    this.#options = options
  }

  /**
   * Sends one signed JSON request and verifies any signed or successful answer.
   * @param method - HTTP method (`GET` or `POST`).
   * @param path - API v3 path and query string starting with `/v3/`.
   * @param body - Optional JSON object body.
   * @returns Verified HTTP status and parsed JSON object (`{}` for `204`).
   */
  async request(
    method: string, path: string, body?: Record<string, unknown>,
  ): Promise<{ status: number; json: Record<string, unknown> }> {
    const payload = body === undefined ? '' : JSON.stringify(body)
    const now = this.#options.now ?? Date.now
    const timestamp = String(Math.floor(now() / 1000))
    const nonce = randomBytes(16).toString('hex')
    const message = wechatSignatureMessage(method, path, timestamp, nonce, payload)
    const signature = createSign('RSA-SHA256').update(message, 'utf8').sign(this.#options.merchantPrivateKey, 'base64')
    const authorization = `WECHATPAY2-SHA256-RSA2048 mchid="${this.#options.mchId}",nonce_str="${nonce}",`
      + `signature="${signature}",timestamp="${timestamp}",serial_no="${this.#options.merchantCertificateSerialNumber}"`
    const gatewayUrl = this.#options.gatewayUrl ?? WECHAT_PAY_GATEWAY_URL
    let response: Response
    let raw: string
    try {
      response = await (this.#options.fetch ?? fetch)(`${gatewayUrl}${path}`, {
        method,
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: authorization,
          'Wechatpay-Serial': this.#options.platformKeyId,
        },
        ...(body === undefined ? {} : { body: payload }),
        redirect: 'error',
        signal: AbortSignal.timeout(this.#options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      })
      raw = await response.text()
    } catch {
      // Never copy request headers, private keys, or raw transport dumps into errors or audit logs.
      throw new PaymentGatewayError('WECHAT_NETWORK_ERROR', true)
    }
    const hasSignatureHeader = SIGNATURE_HEADERS.some(name => response.headers.has(name))
    // Gateway-level refusals may arrive unsigned, whereas every 2xx or signed answer must verify.
    if (response.ok || hasSignatureHeader) {
      if (!verifyWechatMessage(raw, response.headers, this.#options.platformKey, this.#options.platformKeyId, now())) {
        // The request may have taken effect remotely; keep it retryable so query/close can reconcile by tradeNo.
        throw new PaymentGatewayError('WECHAT_RESPONSE_SIGNATURE_INVALID', true)
      }
    }
    if (!response.ok) {
      const error = tryObjectJson(raw)
      throw new WechatApiError(
        response.status,
        typeof error?.code === 'string' && error.code ? error.code : `HTTP_${response.status}`,
        typeof error?.message === 'string' ? error.message : undefined,
      )
    }
    if (response.status === 204) return { status: response.status, json: {} }
    const parsed = tryObjectJson(raw)
    if (!parsed) throw new PaymentGatewayError('WECHAT_RESPONSE_INVALID', true)
    return { status: response.status, json: parsed }
  }
}
