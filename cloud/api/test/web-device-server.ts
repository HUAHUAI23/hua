/** Local-only browser test. Use the real login routes and online session checks with disposable accounts. */
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { createAuthApp, RouteRepository } from './auth-fixture.ts'

const commerce = new URL(process.argv[2]!)
if (commerce.hostname !== '127.0.0.1') throw new Error('Expected loopback fixture')
const repository = new RouteRepository()
const user = [...repository.profiles.values()][0]!
user.displayName = '林青'
user.membershipTier = 'pro'
const now = new Date()
const keys = generateKeyPairSync('ed25519')
const catalog = JSON.stringify({ models: [{ kind: 'llm', id: 'web-test', name: 'Web test' }] })
const server = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  async fetch(request) {
    now.setTime(Date.now())
    const url = new URL(request.url)
    if (url.pathname === '/v1/catalog/latest') {
      const item = {
        kind: 'models', version: '1', url: url.origin + '/catalog/models.json', length: String(Buffer.byteLength(catalog)),
        sha256: createHash('sha256').update(catalog).digest('hex'), published_at: '2026-12-01T00:00:00Z', kid: 'catalog',
      }
      const signature = sign(null, Buffer.from(JSON.stringify(item)), keys.privateKey).toString('base64url')
      return Response.json({ items: url.searchParams.get('since') === '0' ? [{ ...item, signature }] : [] })
    }
    if (url.pathname === '/catalog/models.json') return new Response(catalog, { headers: { 'Content-Type': 'application/json' } })
    if (url.pathname.startsWith('/auth/') || url.pathname.startsWith('/v1/auth/') || url.pathname === '/v1/me') {
      return app.fetch(request)
    }
    if (url.pathname !== '/v1/membership/plans') {
      const bearer = request.headers.get('authorization')?.slice(7)
      const deviceId = request.headers.get('x-hua-device-id')
      if (!bearer || !deviceId) return new Response(null, { status: 401 })
      try {
        await auth.currentAccount(bearer, deviceId)
      } catch {
        return new Response(null, { status: 401 })
      }
    }
    if (url.pathname === '/v1/chat/completions') {
      const payload: unknown = await request.json()
      if (!payload || typeof payload !== 'object' || !('model' in payload) || payload.model !== 'web-test') {
        return new Response(null, { status: 400 })
      }
      const id = crypto.randomUUID()
      const base = { id, object: 'chat.completion.chunk', created: 1, model: 'web-test' }
      const frames = [
        { ...base, choices: [{ index: 0, delta: { content: '云端回放已收到消息' }, finish_reason: 'stop' }] },
        { ...base, choices: [], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } },
      ]
      return new Response(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join('') + 'data: [DONE]\n\n', {
        headers: { 'Content-Type': 'text/event-stream', 'X-Hua-Call-Id': id },
      })
    }
    return fetch(commerce.origin + url.pathname + url.search, { redirect: 'error' })
  },
})
const { app, auth } = createAuthApp(repository, now, undefined, undefined, undefined, server.url.origin)
console.log(server.url.origin, keys.publicKey.export({ format: 'jwk' }).x)
