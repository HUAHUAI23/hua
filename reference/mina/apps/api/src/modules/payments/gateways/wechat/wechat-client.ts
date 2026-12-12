/** WeChat Pay API v3: RSA request/response signing and AES-GCM notification resources. */
import { createDecipheriv, createPrivateKey, createPublicKey, createSign, createVerify, randomBytes, X509Certificate, type KeyObject } from 'node:crypto'

import { PaymentGatewayError } from '../../payment-gateway'

export const WECHAT_PAY_GATEWAY_URL = 'https://api.mch.weixin.qq.com'
export type WechatFetch = (input: string, init: RequestInit) => Promise<Response>

export const loadWechatPrivateKey = (text: string): KeyObject => {
  const value = text.trim()
  if (value.includes('-----BEGIN')) return createPrivateKey(value)
  const body = value.replace(/\s+/g, '')
  for (const label of ['PRIVATE KEY', 'RSA PRIVATE KEY']) {
    try { return createPrivateKey(`-----BEGIN ${label}-----\n${body}\n-----END ${label}-----\n`) } catch { /* try the other encoding */ }
  }
  throw new Error('Invalid merchant private key')
}

/** A WeChat Pay public key, or a legacy platform certificate. Never download trust material from a callback. */
export const loadWechatPlatformKey = (text: string): KeyObject => {
  const value = text.trim()
  if (value.includes('CERTIFICATE')) return new X509Certificate(value).publicKey
  if (value.includes('-----BEGIN')) return createPublicKey(value)
  const body = value.replace(/\s+/g, '')
  for (const label of ['PUBLIC KEY', 'RSA PUBLIC KEY']) {
    try { return createPublicKey(`-----BEGIN ${label}-----\n${body}\n-----END ${label}-----\n`) } catch { /* try the other encoding */ }
  }
  throw new Error('Invalid WeChat platform public key')
}

export const wechatSignatureMessage = (method: string, path: string, timestamp: string, nonce: string, body: string): string =>
  `${method}\n${path}\n${timestamp}\n${nonce}\n${body}\n`

export const verifyWechatSignature = (message: string, signature: string, key: KeyObject): boolean => {
  if (signature.startsWith('WECHATPAY/SIGNTEST/')) return false
  try { return createVerify('RSA-SHA256').update(message, 'utf8').verify(key, signature, 'base64') } catch { return false }
}

/** Check the serial/key id and freshness before verifying raw response bytes, including an empty 204 body. */
export const verifyWechatMessage = (body: string, headers: Headers, key: KeyObject, keyId: string, now: number): boolean => {
  const timestamp = headers.get('wechatpay-timestamp') ?? ''
  const nonce = headers.get('wechatpay-nonce')
  const signature = headers.get('wechatpay-signature')
  const serial = headers.get('wechatpay-serial')
  const signatureType = headers.get('wechatpay-signature-type')
  return Boolean(/^\d{10,}$/.test(timestamp) && Math.abs(now / 1000 - Number(timestamp)) <= 300 && nonce && signature
    && serial === keyId && (!signatureType || signatureType === 'WECHATPAY2-SHA256-RSA2048')
    && verifyWechatSignature(`${timestamp}\n${nonce}\n${body}\n`, signature, key))
}

const objectJson = (raw: string): Record<string, unknown> => {
  const parsed: unknown = JSON.parse(raw)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Expected a JSON object')
  return parsed as Record<string, unknown>
}

export const decryptWechatResource = (resource: Record<string, unknown>, apiV3Key: string): Record<string, unknown> => {
  if (resource.algorithm !== 'AEAD_AES_256_GCM' || typeof resource.ciphertext !== 'string' || typeof resource.nonce !== 'string'
    || (resource.associated_data !== undefined && typeof resource.associated_data !== 'string')) {
    throw new PaymentGatewayError('WECHAT_NOTIFY_INVALID', { retryable: false })
  }
  try {
    const ciphertext = Buffer.from(resource.ciphertext, 'base64')
    if (ciphertext.length <= 16) throw new Error('Missing ciphertext')
    const decipher = createDecipheriv('aes-256-gcm', Buffer.from(apiV3Key, 'utf8'), Buffer.from(resource.nonce, 'utf8'))
    decipher.setAAD(Buffer.from(resource.associated_data as string ?? '', 'utf8'))
    decipher.setAuthTag(ciphertext.subarray(-16))
    return objectJson(Buffer.concat([decipher.update(ciphertext.subarray(0, -16)), decipher.final()]).toString('utf8'))
  } catch {
    throw new PaymentGatewayError('WECHAT_NOTIFY_DECRYPT_FAILED', { retryable: false })
  }
}

/** Preserve business codes: HTTP 400/403 alone cannot tell an already-paid order from a bad configuration. */
export class WechatApiError extends PaymentGatewayError {
  constructor(readonly status: number, readonly providerCode: string, message?: string) {
    super(`WECHAT_${providerCode}`, { retryable: status >= 500 || status === 429 || status === 408, ...(message ? { detail: message.slice(0, 300) } : {}) })
  }
}

interface WechatClientOptions {
  mchId: string
  merchantPrivateKey: KeyObject
  merchantCertificateSerialNumber: string
  platformKey: KeyObject
  platformKeyId: string
  fetch?: WechatFetch
  now?: () => number
}

export class WechatClient {
  constructor(private readonly options: WechatClientOptions) {}

  async request(method: string, path: string, body?: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> {
    const payload = body === undefined ? '' : JSON.stringify(body)
    const now = this.options.now ?? Date.now
    const timestamp = String(Math.floor(now() / 1000))
    const nonce = randomBytes(16).toString('hex')
    const signature = createSign('RSA-SHA256').update(wechatSignatureMessage(method, path, timestamp, nonce, payload), 'utf8').sign(this.options.merchantPrivateKey, 'base64')
    const authorization = `WECHATPAY2-SHA256-RSA2048 mchid="${this.options.mchId}",nonce_str="${nonce}",signature="${signature}",timestamp="${timestamp}",serial_no="${this.options.merchantCertificateSerialNumber}"`
    let response: Response
    let raw: string
    try {
      response = await (this.options.fetch ?? fetch)(`${WECHAT_PAY_GATEWAY_URL}${path}`, {
        method,
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: authorization, 'Wechatpay-Serial': this.options.platformKeyId },
        ...(body === undefined ? {} : { body: payload }),
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      })
      raw = await response.text()
    } catch {
      // Do not copy request headers, private keys, or transport dumps into logs/admin responses.
      throw new PaymentGatewayError('WECHAT_NETWORK_ERROR', { retryable: true })
    }
    // API gateway refusals may be unsigned; any response carrying signing headers must verify.
    if (response.ok || ['wechatpay-signature', 'wechatpay-serial', 'wechatpay-timestamp', 'wechatpay-nonce'].some(name => response.headers.has(name))) {
      if (!verifyWechatMessage(raw, response.headers, this.options.platformKey, this.options.platformKeyId, now())) {
        // The request may have succeeded remotely: retain it for query/close compensation.
        throw new PaymentGatewayError('WECHAT_RESPONSE_SIGNATURE_INVALID', { retryable: true })
      }
    }
    if (!response.ok) {
      let error: Record<string, unknown> = {}
      try { error = objectJson(raw) } catch { /* e.g. a gateway returned an HTML 502 */ }
      throw new WechatApiError(response.status, typeof error.code === 'string' ? error.code : `HTTP_${response.status}`, typeof error.message === 'string' ? error.message : undefined)
    }
    if (response.status === 204) return { status: response.status, json: {} }
    try { return { status: response.status, json: objectJson(raw) } } catch { throw new PaymentGatewayError('WECHAT_RESPONSE_INVALID', { retryable: true }) }
  }
}
