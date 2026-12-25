/**
 * Alipay and WeChat Pay behind one loopback HTTP server. It remembers each trade, signs like the
 * providers, and posts callbacks to the address the order request named. `rotate` changes every key
 * of both merchants, after which the old merchant keys are refused.
 */
import { parseMinorAmount } from '../src/payments/alipay/gateway.ts'
import * as alipayKeys from './alipay-fixture.ts'
import { alipayFields, wechatTrade, type Provider } from './payments-fixture.ts'
import * as wechatKeys from './wechat-fixture.ts'

/** One generation of every key the two sides hold. */
export interface ChannelKeys {
  alipay: { merchant: alipayKeys.KeyPair; platform: alipayKeys.KeyPair }
  wechat: { merchant: alipayKeys.KeyPair; platform: alipayKeys.KeyPair; apiV3Key: string; keyId: string }
}

/** What the operator writes into the credentials file for one generation of keys. */
export function credentialsFor({ alipay, wechat }: ChannelKeys) {
  return {
    'alipay-main': {
      ...alipayKeys.credential,
      private_key: alipayKeys.bare(alipay.merchant.privateKey, 'pkcs8'),
      alipay_public_key: alipayKeys.bare(alipay.platform.publicKey, 'spki'),
    },
    'wechat-main': {
      ...wechatKeys.wechatCredential,
      private_key: wechatKeys.bare(wechat.merchant.privateKey, 'pkcs8'),
      platform_public_key: wechatKeys.bare(wechat.platform.publicKey, 'spki'),
      platform_key_id: wechat.keyId,
      api_v3_key: wechat.apiV3Key,
    },
  }
}

export const merchants = { alipay: alipayKeys.merchant_id, wechat: wechatKeys.wechatMerchantId }

export function newKeys(generation: number): ChannelKeys {
  const pair = alipayKeys.keyPair
  return {
    alipay: { merchant: pair(), platform: pair() },
    wechat: {
      merchant: pair(), platform: pair(), apiV3Key: String(generation).repeat(32), keyId: 'PUB_KEY_ID_' + generation,
    },
  }
}

interface FakeTrade {
  provider: Provider
  tradeNo: string
  amount: string
  notifyUrl: string
  receipt: string
  status: 'open' | 'paid' | 'closed'
}

export function startFakeChannels() {
  const trades = new Map<string, FakeTrade>()
  let keys = newKeys(1)
  let receipts = 0

  const trade = (tradeNo: string) => {
    const found = trades.get(tradeNo)
    if (!found) throw new Error('Unknown trade ' + tradeNo)
    return found
  }
  const open = (provider: Provider, tradeNo: string, amount: string, notifyUrl: string) => {
    const receipt = (provider === 'alipay' ? '20261224' : '42000000') + String(++receipts).padStart(8, '0')
    trades.set(tradeNo, { provider, tradeNo, amount, notifyUrl, receipt, status: 'open' })
  }

  function alipayAnswer({ method, biz, params }: alipayKeys.Call) {
    const tradeNo = String(biz.out_trade_no)
    const success = { code: '10000', msg: 'Success' }
    if (method === 'alipay.trade.precreate') {
      open('alipay', tradeNo, String(parseMinorAmount(String(biz.total_amount))), params.notify_url!)
      return { ...success, qr_code: 'https://qr.alipay.com/' + tradeNo }
    }
    const found = trades.get(tradeNo)
    const missing = { code: '40004', msg: 'Business Failed', sub_code: 'ACQ.TRADE_NOT_EXIST' }
    // Alipay creates the trade only when someone scans, which here is the moment of payment.
    if (method === 'alipay.trade.query') {
      return found?.status === 'paid' ? { ...success, ...alipayFields(found) } : missing
    }
    if (method === 'alipay.trade.close') {
      return found?.status === 'paid' ? { code: '40004', msg: 'Business Failed', sub_code: 'ACQ.TRADE_STATUS_ERROR' } : missing
    }
    if (found) found.status = 'closed'
    return { ...success, retry_flag: 'N', action: 'close' }
  }

  function wechatAnswer({ method, path, body }: wechatKeys.WechatCall) {
    if (path === '/v3/pay/transactions/native') {
      const amount = body?.amount as { total: number }
      const tradeNo = String(body?.out_trade_no)
      open('wechat', tradeNo, String(amount.total), String(body?.notify_url))
      return { json: { code_url: 'weixin://wxpay/bizpayurl?pr=' + tradeNo } }
    }
    const found = trade(new URL(path, 'http://fake').pathname.split('/')[5]!)
    if (method === 'POST') {
      if (found.status === 'paid') return { status: 400, json: { code: 'ORDERPAID', message: 'Paid' } }
      found.status = 'closed'
      return { status: 204 }
    }
    if (found.status === 'paid') return { json: wechatTrade(found) }
    const state = found.status === 'open' ? 'NOTPAY' : 'CLOSED'
    return { json: { ...wechatTrade(found), trade_state: state, transaction_id: undefined } }
  }

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const { pathname, search } = new URL(request.url)
      return request.text().then(text => {
        const init = { method: request.method, headers: request.headers, ...(text && { body: text }) }
        if (pathname === '/gateway.do') {
          const { platform, merchant } = keys.alipay
          return alipayKeys.alipayServer(alipayAnswer, platform.privateKey, merchant.publicKey).fetch(request.url, init)
        }
        const { platform, merchant, keyId } = keys.wechat
        return wechatKeys.wechatServer(wechatAnswer, {
          now: Date.now(), keyId, signer: platform.privateKey, merchantKey: merchant.publicKey,
        }).fetch('https://fake' + pathname + search, init)
      })
    },
  })

  return {
    url: `http://127.0.0.1:${server.port}`,
    get keys() { return keys },
    rotate(next: ChannelKeys) { keys = next },
    /** The payer scans and pays. Returns false when the provider already made the trade unpayable. */
    pay(tradeNo: string) {
      const found = trade(tradeNo)
      if (found.status === 'closed') return false
      found.status = 'paid'
      return true
    },
    /** Reports the trade paid even if it was closed, which a real provider never should. */
    forcePay(tradeNo: string) {
      trade(tradeNo).status = 'paid'
    },
    /** A success callback for the trade, signed with `signedBy` even after those keys were replaced. */
    callback(tradeNo: string, signedBy: ChannelKeys = keys) {
      const found = trade(tradeNo)
      const event = 'event-' + tradeNo
      if (found.provider === 'alipay') {
        const body = alipayKeys.signedNotification(alipayFields({ ...found, event }), signedBy.alipay.platform.privateKey)
        return { url: found.notifyUrl, body, headers: {} as Record<string, string> }
      }
      const { platform, apiV3Key, keyId } = signedBy.wechat
      const signed = wechatKeys.wechatNotification(wechatTrade(found), { id: event }, {
        now: Date.now(), signer: platform.privateKey, apiV3Key, keyId,
      })
      return { url: found.notifyUrl, ...signed }
    },
    stop: () => server.stop(true),
  }
}
