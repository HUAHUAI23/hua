/**
 * Preloaded into the shipped images by the local compose file. Sends requests for the payment sandbox and the
 * model provider to the simulated ones, so the images run unchanged.
 */
const fakes = process.env.LOCAL_FAKES_URL
if (!fakes) throw new Error('LOCAL_FAKES_URL is required')

const routes = new Map([
  ['https://openapi-sandbox.dl.alipaydev.com', fakes + '/alipay'],
  ['https://llm.invalid', fakes + '/llm'],
  ['https://media.invalid', fakes + '/media'],
])
const original = globalThis.fetch
globalThis.fetch = Object.assign((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : input)
  // The worker also dispatches leases to the real local gateway.
  if (url.origin === process.env.HUA_CLOUD_GATEWAY_URL && url.pathname.startsWith('/internal/media/tasks/')) {
    return original(input, init)
  }
  const target = routes.get(url.origin)
  // Local services never call the internet, so a missing route is a mistake.
  if (!target) throw new Error('No simulated provider for ' + url.origin)
  return original(target + url.pathname + url.search, init)
}, original)
