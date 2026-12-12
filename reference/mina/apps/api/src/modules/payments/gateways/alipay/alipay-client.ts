/**
 * The Alipay open-platform protocol (public-key mode): RSA2 request signing, response and
 * notification verification, and one `call` per API method. No SDK: the protocol is small and
 * `node:crypto` covers it. See docs/design/payments.
 */
import { createPrivateKey, createPublicKey, createSign, createVerify, type KeyObject } from 'node:crypto'

import type { PaymentEnvironment } from '@mina/contracts/modules/payments'

import { PaymentGatewayError } from '../../payment-gateway'

export const ALIPAY_GATEWAY_URLS: Record<PaymentEnvironment, string> = {
  production: 'https://openapi.alipay.com/gateway.do',
  sandbox: 'https://openapi-sandbox.dl.alipaydev.com/gateway.do',
}

const DEFAULT_TIMEOUT_MS = 15_000
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000

export type AlipayFetch = (input: string, init: RequestInit) => Promise<Response>

/** The fields every Alipay answer carries, plus the method's own. */
export interface AlipayResponse {
  code: string
  msg: string
  sub_code?: string
  sub_msg?: string
  [field: string]: unknown
}

const armor = (body: string, label: string) =>
  `-----BEGIN ${label}-----\n${body.match(/.{1,64}/g)!.join('\n')}\n-----END ${label}-----\n`

/**
 * An application private key as people paste it: PEM, or the bare Base64 the Alipay key tool
 * prints, in PKCS#8 ("Java") or PKCS#1 ("non-Java") form.
 */
export const loadPrivateKey = (text: string): KeyObject => {
  const value = text.trim()
  if (value.includes('-----BEGIN')) return createPrivateKey(value)
  const body = value.replace(/\s+/g, '')
  try {
    return createPrivateKey(armor(body, 'PRIVATE KEY'))
  } catch {
    return createPrivateKey(armor(body, 'RSA PRIVATE KEY'))
  }
}

/** The Alipay public key: PEM, or bare Base64 SubjectPublicKeyInfo as the console shows it. */
export const loadPublicKey = (text: string): KeyObject => {
  const value = text.trim()
  if (value.includes('-----BEGIN')) return createPublicKey(value)
  const body = value.replace(/\s+/g, '')
  try {
    return createPublicKey(armor(body, 'PUBLIC KEY'))
  } catch {
    return createPublicKey(armor(body, 'RSA PUBLIC KEY'))
  }
}

/** Every non-empty parameter except the excluded ones, sorted by name, as `a=1&b=2`. */
export const signingContent = (params: Record<string, string | undefined>, exclude: readonly string[] = ['sign']): string =>
  Object.keys(params)
    .filter(key => !exclude.includes(key) && params[key] !== undefined && params[key] !== '')
    .sort()
    .map(key => `${key}=${params[key]}`)
    .join('&')

export const rsa2Sign = (content: string, key: KeyObject): string =>
  createSign('RSA-SHA256').update(content, 'utf8').sign(key, 'base64')

export const rsa2Verify = (content: string, signature: string, key: KeyObject): boolean => {
  try {
    return createVerify('RSA-SHA256').update(content, 'utf8').verify(key, signature, 'base64')
  } catch {
    return false
  }
}

/** `yyyy-MM-dd HH:mm:ss` in Beijing time, the only form Alipay accepts and sends. */
export const alipayTimestamp = (epochMs: number): string =>
  new Date(epochMs + BEIJING_OFFSET_MS).toISOString().slice(0, 19).replace('T', ' ')

/** Alipay's Beijing-time `yyyy-MM-dd HH:mm:ss` as an ISO instant; undefined when unreadable. */
export const parseAlipayTime = (text: unknown): string | undefined => {
  if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)) return undefined
  const epoch = Date.parse(`${text.replace(' ', 'T')}+08:00`)
  return Number.isNaN(epoch) ? undefined : new Date(epoch).toISOString()
}

/**
 * The raw JSON text of one top-level member, exactly as received: Alipay signs these bytes, so
 * re-serialising a parsed object would not verify.
 */
export const rawJsonMember = (text: string, name: string): string | undefined => {
  const key = `"${name}"`
  let index = text.indexOf(key)
  while (index >= 0) {
    let cursor = index + key.length
    while (/\s/.test(text[cursor] ?? '')) cursor += 1
    if (text[cursor] === ':') {
      cursor += 1
      while (/\s/.test(text[cursor] ?? '')) cursor += 1
      if (text[cursor] !== '{') return undefined
      const start = cursor
      let depth = 0
      let inString = false
      for (; cursor < text.length; cursor += 1) {
        const char = text[cursor]
        if (inString) {
          if (char === '\\') cursor += 1
          else if (char === '"') inString = false
        } else if (char === '"') inString = true
        else if (char === '{') depth += 1
        else if (char === '}' && --depth === 0) return text.slice(start, cursor + 1)
      }
      return undefined
    }
    index = text.indexOf(key, index + 1)
  }
  return undefined
}

export interface AlipayClientOptions {
  appId: string
  privateKey: KeyObject
  alipayPublicKey: KeyObject
  gatewayUrl: string
  fetch?: AlipayFetch
  now?: () => number
  timeoutMs?: number
}

export class AlipayClient {
  constructor(private readonly options: AlipayClientOptions) {}

  get appId(): string { return this.options.appId }

  /**
   * Calls one API method. A signed answer must verify; an unsigned one is accepted only as an
   * error (Alipay does not sign gateway-level refusals such as a bad signature or app id).
   */
  async call(method: string, bizContent: Record<string, unknown>, extra: { notifyUrl?: string } = {}): Promise<AlipayResponse> {
    const params: Record<string, string | undefined> = {
      app_id: this.options.appId,
      method,
      format: 'JSON',
      charset: 'utf-8',
      sign_type: 'RSA2',
      timestamp: alipayTimestamp((this.options.now ?? Date.now)()),
      version: '1.0',
      notify_url: extra.notifyUrl,
      biz_content: JSON.stringify(bizContent),
    }
    params.sign = rsa2Sign(signingContent(params), this.options.privateKey)
    const body = new URLSearchParams(Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined))
    let text: string
    try {
      const response = await (this.options.fetch ?? fetch)(`${this.options.gatewayUrl}?charset=utf-8`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded;charset=utf-8' },
        body: body.toString(),
        signal: AbortSignal.timeout(this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      })
      text = await response.text()
      if (!response.ok) throw new PaymentGatewayError('ALIPAY_HTTP_ERROR', { retryable: true, detail: `HTTP ${response.status}` })
    } catch (error) {
      if (error instanceof PaymentGatewayError) throw error
      throw new PaymentGatewayError('ALIPAY_NETWORK_ERROR', { retryable: true, detail: error instanceof Error ? error.message : String(error) })
    }
    return this.#readResponse(method, text)
  }

  /** Checks an asynchronous notification: every parameter but `sign` and `sign_type`, sorted. */
  verifyNotification(params: Record<string, string>): boolean {
    if (!params.sign) return false
    return rsa2Verify(signingContent(params, ['sign', 'sign_type']), params.sign, this.options.alipayPublicKey)
  }

  #readResponse(method: string, text: string): AlipayResponse {
    const node = `${method.replaceAll('.', '_')}_response`
    const raw = rawJsonMember(text, node) ?? rawJsonMember(text, 'error_response')
    let envelope: { sign?: unknown }
    let parsed: AlipayResponse
    try {
      envelope = JSON.parse(text) as { sign?: unknown }
      parsed = JSON.parse(raw ?? 'null') as AlipayResponse
    } catch {
      throw new PaymentGatewayError('ALIPAY_RESPONSE_INVALID', { retryable: true, detail: text.slice(0, 300) })
    }
    if (!raw || !parsed || typeof parsed.code !== 'string') {
      throw new PaymentGatewayError('ALIPAY_RESPONSE_INVALID', { retryable: true, detail: text.slice(0, 300) })
    }
    const signature = typeof envelope.sign === 'string' ? envelope.sign : undefined
    if (signature) {
      if (!rsa2Verify(raw, signature, this.options.alipayPublicKey)) {
        throw new PaymentGatewayError('ALIPAY_RESPONSE_SIGNATURE_INVALID', { retryable: false, detail: 'The answer does not verify with the configured Alipay public key.' })
      }
    } else if (parsed.code === '10000') {
      throw new PaymentGatewayError('ALIPAY_RESPONSE_UNSIGNED', { retryable: false, detail: 'A successful answer arrived without a signature.' })
    }
    return parsed
  }
}
