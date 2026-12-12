/** Signed WeChat transport fixtures; imported by payment tests only. */
import { createCipheriv, createSign, generateKeyPairSync } from 'node:crypto'

export const wechatNow = Date.UTC(2026, 9, 16, 4)
export const merchantKeys = generateKeyPairSync('rsa', { modulusLength: 2048 })
export const platformKeys = generateKeyPairSync('rsa', { modulusLength: 2048 })
export const wechatConfig = { appId: 'wx1234567890abcdef', mchId: '1900000001', notifyUrl: 'https://mina.example/api/payments/notify/wechat_pay', qrExpiresMinutes: 15 }
export const wechatSecret = {
  merchantPrivateKey: merchantKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  merchantCertificateSerialNumber: '0123456789ABCDEF0123456789ABCDEF',
  apiV3Key: '0123456789abcdef0123456789abcdef',
  platformPublicKey: platformKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  platformKeyId: 'PUB_KEY_ID_3000000001',
}
export const signedWechatHeaders = (body: string, options: { now?: number; keyId?: string } = {}): Record<string, string> => {
  const timestamp = String(Math.floor((options.now ?? wechatNow) / 1000))
  const nonce = 'wechat-test-nonce'
  return {
    'wechatpay-serial': options.keyId ?? wechatSecret.platformKeyId,
    'wechatpay-timestamp': timestamp,
    'wechatpay-nonce': nonce,
    'wechatpay-signature': createSign('RSA-SHA256').update(`${timestamp}\n${nonce}\n${body}\n`).sign(platformKeys.privateKey, 'base64'),
  }
}
export const signedWechatResponse = (json: Record<string, unknown>, status = 200, now = wechatNow) => {
  const raw = status === 204 ? '' : JSON.stringify(json)
  return new Response(status === 204 ? null : raw, { status, headers: signedWechatHeaders(raw, { now }) })
}
export const wechatTrade = (patch: Record<string, unknown> = {}): Record<string, unknown> => ({
  appid: wechatConfig.appId, mchid: wechatConfig.mchId, out_trade_no: 'P20261016040000123456789012',
  trade_type: 'NATIVE', trade_state: 'SUCCESS', transaction_id: '4200000000000001',
  success_time: new Date(wechatNow).toISOString(), amount: { total: 3990, payer_total: 3900, currency: 'CNY' },
  payer: { openid: 'openid1' }, ...patch,
})
export const wechatNotification = (trade: Record<string, unknown>, patch: Record<string, unknown> = {}, now = wechatNow) => {
  const nonce = '0123456789ab'
  const aad = 'transaction'
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(wechatSecret.apiV3Key), Buffer.from(nonce))
  cipher.setAAD(Buffer.from(aad))
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(trade)), cipher.final(), cipher.getAuthTag()]).toString('base64')
  const body = JSON.stringify({ id: 'evt-wx-1', event_type: 'TRANSACTION.SUCCESS', resource_type: 'encrypt-resource',
    resource: { algorithm: 'AEAD_AES_256_GCM', original_type: 'transaction', ciphertext, nonce, associated_data: aad }, ...patch })
  return { body, headers: signedWechatHeaders(body, { now }) }
}
