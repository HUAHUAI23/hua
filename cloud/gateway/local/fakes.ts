/** Simulated phone, payment sandbox and model provider for the local compose file. State is lost on restart. */
import { alipayServer, credential, merchant_id, signedNotification } from '../../api/test/alipay-fixture.ts'

type Trade = { amount: string; notifyPath: string; paid: boolean }
const trades = new Map<string, Trade>()
const codes = new Map<string, string>()
const encoder = new TextEncoder()

function paidFields(tradeNo: string, { amount }: Trade) {
  return {
    out_trade_no: tradeNo, trade_no: 'local-' + tradeNo, trade_status: 'TRADE_SUCCESS', total_amount: amount,
  }
}

const alipay = alipayServer(({ method, biz, params }) => {
  const tradeNo = String(biz.out_trade_no)
  const trade = trades.get(tradeNo)
  const missing = { code: '40004', msg: 'Business Failed', sub_code: 'ACQ.TRADE_NOT_EXIST' }
  switch (method) {
    case 'alipay.trade.precreate':
      trades.set(tradeNo, { amount: String(biz.total_amount), notifyPath: new URL(params.notify_url!).pathname, paid: false })
      return { code: '10000', msg: 'Success', qr_code: 'https://qr.invalid/' + tradeNo }
    case 'alipay.trade.query':
      return trade?.paid ? { code: '10000', msg: 'Success', ...paidFields(tradeNo, trade) } : missing
    case 'alipay.trade.close': return missing
    default: return { code: '10000', msg: 'Success', action: 'close' }
  }
})

/** Scan and pay. Without `notify` only a later query reveals the payment. */
async function pay({ content, notify }: { content: string; notify: boolean }) {
  const tradeNo = content.slice(content.lastIndexOf('/') + 1)
  const trade = trades.get(tradeNo)
  if (!trade) return new Response('Unknown trade', { status: 404 })
  trade.paid = true
  if (!notify) return new Response('paid')
  const body = signedNotification({
    app_id: credential.app_id, seller_id: merchant_id, notify_id: 'local-' + tradeNo, ...paidFields(tradeNo, trade),
  })
  return fetch(process.env.LOCAL_API_URL + trade.notifyPath, { method: 'POST', body })
}

/** One word per part. A prompt containing `slow` takes about six seconds. */
function chat(prompt: string) {
  const pause = prompt.includes('slow') ? 600 : 20
  const send = (choices: object[], usage: object | null = null) =>
    encoder.encode(`data: ${JSON.stringify({ id: 'local-chat', object: 'chat.completion.chunk', created: 0, model: 'local', choices, usage })}\n\n`)
  return new Response(new ReadableStream<Uint8Array>({
    async start(controller) {
      for (let word = 1; word <= 10; word++) {
        controller.enqueue(send([{ index: 0, delta: { content: `word${word} ` }, finish_reason: null }]))
        await Bun.sleep(pause)
      }
      controller.enqueue(send([{ index: 0, delta: {}, finish_reason: 'stop' }]))
      controller.enqueue(send([], { prompt_tokens: 20, completion_tokens: 10 }))
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } })
}

Bun.serve({
  hostname: '0.0.0.0',
  port: 4000,
  routes: {
    '/health': new Response('ok'),
    '/credential': Response.json({ merchant_id, credential }),
    '/sms': { POST: async request => {
      const { phone, code } = await request.json()
      codes.set(phone, code)
      return new Response('sent')
    } },
    '/sms/:phone': request => new Response(codes.get(request.params.phone) ?? null, { status: codes.has(request.params.phone) ? 200 : 404 }),
    '/pay': { POST: async request => pay(await request.json()) },
    '/alipay/gateway.do': { POST: async request => alipay.fetch(request.url, { body: await request.text() }) },
    '/llm/v1/chat/completions': { POST: async request => chat(JSON.stringify((await request.json()).messages)) },
  },
})
console.info('Simulated providers are listening')
