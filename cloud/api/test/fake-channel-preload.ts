/**
 * `bun --preload` for a Cloud API process under test: sends both providers' requests to the fake
 * channel server at `FAKE_CHANNEL_URL`. The process refuses to start without it, so a test never
 * reaches a real provider.
 */
import { ALIPAY_GATEWAY_URLS } from '../src/payments/alipay/client.ts'
import { WECHAT_PAY_GATEWAY_URL } from '../src/payments/wechat/client.ts'

const fake = process.env.FAKE_CHANNEL_URL
if (!fake) throw new Error('FAKE_CHANNEL_URL is required')

const origins = [...Object.values(ALIPAY_GATEWAY_URLS).map(url => new URL(url).origin), WECHAT_PAY_GATEWAY_URL]
const real = globalThis.fetch

globalThis.fetch = Object.assign((input: Parameters<typeof real>[0], init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input)
  const origin = origins.find(origin => url.startsWith(origin + '/'))
  return origin ? real(fake + url.slice(origin.length), init) : real(input, init)
}, { preconnect: real.preconnect })
