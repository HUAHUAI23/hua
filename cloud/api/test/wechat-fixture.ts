/** Signed WeChat Pay API v3 transport fixtures for unit and payment-method tests. */
import { createCipheriv, createSign, generateKeyPairSync, type KeyObject, type KeyPairKeyObjectResult } from 'node:crypto'
import { verifyWechatSignature, wechatSignatureMessage, type WechatFetch } from '../src/payments/wechat/client.ts'

export const wechatNow = Date.UTC(2026, 9, 16, 4, 0, 0)
export const keyPair = () => generateKeyPairSync('rsa', { modulusLength: 2048 })
export const merchant = keyPair()
export const platform = keyPair()

export function bare(key: KeyObject, type: 'pkcs8' | 'pkcs1' | 'spki') {
  const der = type === 'spki' ? key.export({ type, format: 'der' }) : key.export({ type, format: 'der' })
  return der.toString('base64')
}

function derTag(tag: number, content: Buffer): Buffer {
  if (content.length < 0x80) return Buffer.concat([Buffer.from([tag, content.length]), content])
  const lengthHex = content.length.toString(16)
  const lengthBytes = Buffer.from(lengthHex.length % 2 === 0 ? lengthHex : `0${lengthHex}`, 'hex')
  return Buffer.concat([Buffer.from([tag, 0x80 | lengthBytes.length]), lengthBytes, content])
}

const derSeq = (...items: Buffer[]) => derTag(0x30, Buffer.concat(items))

/** Builds a self-signed X.509 v3 PEM certificate for testing WeChat Pay legacy platform certificate mode. */
export function selfSignedCertificate(
  keys: KeyPairKeyObjectResult,
  serialHex: string,
  validFromMs: number,
  validToMs: number,
): string {
  const normalizedSerial = serialHex.length % 2 === 0 ? serialHex : `0${serialHex}`
  const rawSerial = Buffer.from(normalizedSerial, 'hex')
  const serialBytes = (rawSerial[0] ?? 0) >= 0x80 ? Buffer.concat([Buffer.from([0x00]), rawSerial]) : rawSerial
  const sha256Rsa = derSeq(
    derTag(0x06, Buffer.from([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b])),
    Buffer.from([0x05, 0x00]),
  )
  const dn = derSeq(derTag(0x31, derSeq(
    derTag(0x06, Buffer.from([0x55, 0x04, 0x03])),
    derTag(0x0c, Buffer.from('wechatpay-platform-test', 'utf8')),
  )))
  const generalizedTime = (ms: number) =>
    derTag(0x18, Buffer.from(`${new Date(ms).toISOString().replaceAll(/[-:T]/g, '').slice(0, 14)}Z`, 'ascii'))
  const spki = keys.publicKey.export({ type: 'spki', format: 'der' })
  const tbs = derSeq(
    derTag(0xa0, Buffer.from([0x02, 0x01, 0x02])),
    derTag(0x02, serialBytes),
    sha256Rsa,
    dn,
    derSeq(generalizedTime(validFromMs), generalizedTime(validToMs)),
    dn,
    Buffer.from(spki),
  )
  const signature = createSign('RSA-SHA256').update(tbs).sign(keys.privateKey)
  const certDer = derSeq(tbs, sha256Rsa, derTag(0x03, Buffer.concat([Buffer.from([0x00]), signature])))
  return `-----BEGIN CERTIFICATE-----\n${certDer.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`
}

export const wechatMerchantId = '1900000001'
export const wechatCredential = {
  app_id: 'wx1234567890abcdef',
  private_key: bare(merchant.privateKey, 'pkcs8'),
  certificate_serial_number: '0123456789ABCDEF0123456789ABCDEF',
  api_v3_key: '0123456789abcdef0123456789abcdef',
  platform_public_key: bare(platform.publicKey, 'spki'),
  platform_key_id: 'PUB_KEY_ID_3000000001',
}

export function signedWechatHeaders(
  body: string,
  options: { now?: number; keyId?: string; signer?: KeyObject } = {},
): Record<string, string> {
  const timestamp = String(Math.floor((options.now ?? wechatNow) / 1000))
  const nonce = 'wechat-test-nonce'
  const signature = createSign('RSA-SHA256')
    .update(`${timestamp}\n${nonce}\n${body}\n`, 'utf8')
    .sign(options.signer ?? platform.privateKey, 'base64')
  return {
    'wechatpay-serial': options.keyId ?? wechatCredential.platform_key_id,
    'wechatpay-timestamp': timestamp,
    'wechatpay-nonce': nonce,
    'wechatpay-signature': signature,
  }
}

export function signedWechatResponse(
  json: Record<string, unknown>,
  status = 200,
  options: { now?: number; keyId?: string; signer?: KeyObject } = {},
) {
  const raw = status === 204 ? '' : JSON.stringify(json)
  return new Response(status === 204 ? null : raw, { status, headers: signedWechatHeaders(raw, options) })
}

export function wechatTradePayload(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    appid: wechatCredential.app_id,
    mchid: wechatMerchantId,
    out_trade_no: 'P20261016040000123456789012',
    trade_type: 'NATIVE',
    trade_state: 'SUCCESS',
    transaction_id: '4200000000000001',
    success_time: '2026-10-16T12:00:00+08:00',
    amount: { total: 3990, payer_total: 3900, currency: 'CNY' },
    payer: { openid: 'openid-1' },
    ...patch,
  }
}

export function wechatNotification(
  trade: Record<string, unknown>,
  patch: Record<string, unknown> = {},
  options: { now?: number; keyId?: string; signer?: KeyObject; apiV3Key?: string } = {},
) {
  const nonce = '0123456789ab'
  const aad = 'transaction'
  const key = options.apiV3Key ?? wechatCredential.api_v3_key
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'utf8'), Buffer.from(nonce, 'utf8'))
  cipher.setAAD(Buffer.from(aad, 'utf8'))
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(trade), 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('base64')
  const body = JSON.stringify({
    id: 'evt-wx-1',
    event_type: 'TRANSACTION.SUCCESS',
    resource_type: 'encrypt-resource',
    resource: { algorithm: 'AEAD_AES_256_GCM', original_type: 'transaction', ciphertext, nonce, associated_data: aad },
    ...patch,
  })
  return { body, headers: signedWechatHeaders(body, options) }
}

export interface WechatCall {
  url: string
  method: string
  path: string
  body: Record<string, unknown> | undefined
  headers: Headers
}

/** Verifies every outgoing merchant signature and answers with a platform-signed response. */
export function wechatServer(
  answer: (call: WechatCall) => Response | { status?: number; json?: Record<string, unknown> },
  options: { now?: number; keyId?: string; signer?: KeyObject | null; merchantKey?: KeyObject } = {},
) {
  const calls: WechatCall[] = []
  const fetch: WechatFetch = async (url, init) => {
    const parsedUrl = new URL(url)
    const path = `${parsedUrl.pathname}${parsedUrl.search}`
    const method = init.method ?? 'GET'
    const rawBody = init.body === undefined ? '' : String(init.body)
    const headers = new Headers(init.headers)
    const authorization = headers.get('authorization') ?? ''
    const authField = (name: string) => authorization.match(new RegExp(`${name}="([^"]+)"`))?.[1] ?? ''
    const message = wechatSignatureMessage(method, path, authField('timestamp'), authField('nonce_str'), rawBody)
    if (
      !authorization.startsWith('WECHATPAY2-SHA256-RSA2048 ')
      || !verifyWechatSignature(message, authField('signature'), options.merchantKey ?? merchant.publicKey)
    ) {
      return Response.json({ code: 'SIGN_ERROR', message: 'Bad merchant signature' }, { status: 401 })
    }
    const call: WechatCall = {
      url,
      method,
      path,
      body: rawBody ? JSON.parse(rawBody) as Record<string, unknown> : undefined,
      headers,
    }
    calls.push(call)
    const reply = answer(call)
    if (reply instanceof Response) return reply
    const status = reply.status ?? 200
    const json = reply.json ?? {}
    if (options.signer === null) {
      return new Response(status === 204 ? null : JSON.stringify(json), { status })
    }
    return signedWechatResponse(json, status, {
      now: options.now ?? wechatNow,
      ...(options.keyId && { keyId: options.keyId }),
      ...(options.signer && { signer: options.signer }),
    })
  }
  return { calls, fetch }
}
