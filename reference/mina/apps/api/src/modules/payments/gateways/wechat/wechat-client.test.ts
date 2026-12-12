import { describe, expect, test } from 'bun:test'
import { createCipheriv, createSign, generateKeyPairSync, randomBytes } from 'node:crypto'

import { decryptWechatResource, verifyWechatSignature, wechatSignatureMessage, WechatClient } from './wechat-client'

const pair = () => generateKeyPairSync('rsa', { modulusLength: 2048 })

describe('WeChat Pay API v3 protocol', () => {
  test('verifies the signed message format used by callbacks', () => {
    const keys = pair()
    const timestamp = '1791950400'
    const nonce = 'nonce'
    const body = '{"id":"evt"}'
    const message = wechatSignatureMessage('POST', '/api/payments/notify/wechat_pay', timestamp, nonce, body)
    const signature = createSign('RSA-SHA256').update(message).sign(keys.privateKey, 'base64')
    expect(verifyWechatSignature(message, signature, keys.publicKey)).toBe(true)
    expect(verifyWechatSignature(`${message}x`, signature, keys.publicKey)).toBe(false)
  })

  test('decrypts an API v3 encrypted callback resource with AES-256-GCM', () => {
    const key = '0123456789abcdef0123456789abcdef'
    const nonce = '0123456789ab'
    const aad = 'transaction'
    const plaintext = JSON.stringify({ out_trade_no: 'P1', trade_state: 'SUCCESS', transaction_id: 'WX1', amount: { total: 3990 } })
    const cipher = createCipheriv('aes-256-gcm', Buffer.from(key), Buffer.from(nonce))
    cipher.setAAD(Buffer.from(aad))
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]).toString('base64')
    expect(decryptWechatResource({ algorithm: 'AEAD_AES_256_GCM', ciphertext, nonce, associated_data: aad }, key)).toEqual(JSON.parse(plaintext))
  })

  test('signs API requests and verifies signed responses', async () => {
    const merchant = pair()
    const platform = pair()
    const fetch = async (_url: string, init: RequestInit) => {
      const requestBody = String(init.body ?? '')
      const auth = String(new Headers(init.headers).get('authorization'))
      const timestamp = auth.match(/timestamp="([^"]+)"/)![1]!
      const nonce = auth.match(/nonce_str="([^"]+)"/)![1]!
      const signature = auth.match(/signature="([^"]+)"/)![1]!
      expect(verifyWechatSignature(`POST\n/v3/pay/transactions/native\n${timestamp}\n${nonce}\n${requestBody}\n`, signature, merchant.publicKey)).toBe(true)
      const responseBody = '{"code_url":"weixin://wxpay/bizpayurl?pr=test"}'
      const responseTimestamp = '1791950400'
      const responseNonce = randomBytes(8).toString('hex')
      const responseSignature = createSign('RSA-SHA256').update(`${responseTimestamp}\n${responseNonce}\n${responseBody}\n`).sign(platform.privateKey, 'base64')
      return new Response(responseBody, { status: 200, headers: { 'Wechatpay-Serial': 'PLATFORM1', 'Wechatpay-Timestamp': responseTimestamp, 'Wechatpay-Nonce': responseNonce, 'Wechatpay-Signature': responseSignature } })
    }
    const client = new WechatClient({ mchId: '1900000001', merchantPrivateKey: merchant.privateKey, merchantCertificateSerialNumber: 'MERCHANT1', platformKey: platform.publicKey, platformKeyId: 'PLATFORM1', fetch, now: () => 1791950400000 })
    const response = await client.request('POST', '/v3/pay/transactions/native', { appid: 'wx12345678' })
    expect(response.json.code_url).toContain('weixin://')
  })
})
