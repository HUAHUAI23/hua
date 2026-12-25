import { generateKeyPairSync, type KeyObject } from 'node:crypto'
import { rsa2Sign, rsa2Verify, signingContent, type AlipayFetch } from '../src/payments/alipay/client.ts'

export const keyPair = () => generateKeyPairSync('rsa', { modulusLength: 2048 })
export type KeyPair = ReturnType<typeof keyPair>
export const app = keyPair()
export const alipay = keyPair()

/** Bare Base64 as the Alipay key tool prints it. */
export function bare(key: KeyObject, type: 'pkcs8' | 'pkcs1' | 'spki') {
  const der = type === 'spki' ? key.export({ type, format: 'der' }) : key.export({ type, format: 'der' })
  return der.toString('base64')
}

export const credential = {
  app_id: '2021000000000001',
  environment: 'sandbox' as const,
  private_key: bare(app.privateKey, 'pkcs1'),
  alipay_public_key: bare(alipay.publicKey, 'spki'),
}
export const merchant_id = '2088000000000001'

export interface Call { url: string; method: string; biz: Record<string, unknown>; params: Record<string, string> }

/**
 * Checks the request signature and signs the raw response node, keeping a space that reserialization would drop.
 * A request signed with a key other than `merchantKey` gets the unsigned refusal Alipay sends.
 */
export function alipayServer(
  answer: (call: Call) => Record<string, unknown>, signer: KeyObject | null = alipay.privateKey,
  merchantKey: KeyObject = app.publicKey,
) {
  const calls: Call[] = []
  const fetch: AlipayFetch = async (url, init) => {
    const params = Object.fromEntries(new URLSearchParams(String(init.body)))
    if (!rsa2Verify(signingContent(params), params.sign!, merchantKey)) {
      return new Response('{"error_response":{"code":"40002","msg":"Invalid Arguments","sub_code":"isv.invalid-signature"}}')
    }
    const call = { url, method: params.method!, biz: JSON.parse(params.biz_content!) as Record<string, unknown>, params }
    calls.push(call)
    const node = JSON.stringify({ out_trade_no: call.biz.out_trade_no, ...answer(call) }).replace('{', '{ ')
    const sign = signer ? `,"sign":"${rsa2Sign(node, signer)}"` : ''
    return new Response(`{"${call.method.replaceAll('.', '_')}_response":${node}${sign}}`)
  }
  return { calls, fetch }
}

export function signedNotification(params: Record<string, string>, signer = alipay.privateKey) {
  return new URLSearchParams({ ...params, sign: rsa2Sign(signingContent(params), signer), sign_type: 'RSA2' }).toString()
}
