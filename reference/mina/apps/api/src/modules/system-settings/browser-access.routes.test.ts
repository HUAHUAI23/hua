import { describe, expect, test } from 'bun:test'
import { websocket } from 'hono/bun'
import { SystemProviderConfigSchema } from '@mina/contracts/modules/admin'
import { WorkflowResponseSchema } from '@mina/contracts/modules/workflows'
import { ChatThreadResponseSchema } from '@mina/contracts/modules/chat'
import { ScriptResponseSchema } from '@mina/contracts/modules/screenwriting'
import { createTestApp } from '../../test/app'
import { FakeSystemSettingsRepository } from '../../test/doubles/system-settings/fake-system-settings.repository'
import { SystemSettingsService } from './system-settings.service'

const initialOrigin = 'https://initial.example'
const origins = ['https://studio.example', 'https://studio.hosting.example']
const path = '/api/admin/system-settings/browser-access'
const defaults = SystemProviderConfigSchema.parse({})

async function scenario() {
  const repository = new FakeSystemSettingsRepository()
  const service = new SystemSettingsService(repository, { google: defaults, volcengine: defaults, openai: defaults, llm: defaults }, false, [initialOrigin])
  const app = createTestApp({ systemSettingsService: service })
  const admin = await app.accountsService.register({ username: 'operator', email: 'operator@example.test', password: 'test-password-safe' })
  await app.adminUsersRepository.updateUserRole({ userId: admin.user.id, role: 'admin', updatedAt: new Date().toISOString() })
  const headers = { Authorization: `Bearer ${admin.session.token}`, 'Content-Type': 'application/json' }
  const save = (allowedOrigins: string[], expectedRevision: number) => app.request(path, {
    method: 'PUT', headers, body: JSON.stringify({ config: { allowedOrigins }, expectedRevision }),
  })
  return { app, service, repository, headers, admin, save }
}

describe('live browser access configuration', () => {
  test('only administrators can read, save or reset; invalid lists cannot replace active configuration', async () => {
    const { app, save, service } = await scenario()
    const user = await app.accountsService.register({ username: 'regular', email: 'regular@example.test', password: 'test-password-safe' })
    for (const method of ['GET', 'PUT', 'DELETE']) {
      expect((await app.request(path, { method })).status).toBe(401)
      expect((await app.request(path, { method, headers: { Authorization: `Bearer ${user.session.token}` } })).status).toBe(403)
    }
    for (const list of [[], ['*'], ['https://example.com/path'], ['https://user:secret@example.com']]) {
      expect((await save(list, 0)).status).toBe(400)
    }
    expect(await service.resolveBrowserOrigins()).toEqual([initialOrigin])
  })

  test('CORS and all four WebSocket routes use the live allowlist; removed origins stop connecting', async () => {
    const { app, headers, save } = await scenario()
    const initial = await (await app.request(path, { headers })).json()
    expect(initial).toMatchObject({ source: 'env', revision: 0, config: { allowedOrigins: [initialOrigin] } })
    expect((await save(origins, 0)).status).toBe(200)
    const wsPaths = ['/api/workflows/workflow_test/events', '/api/workflows/workflow_test/collab/workflow_test',
      '/api/chat/threads/chat_thread_test/events', '/api/scripts/script_test/events?sinceSequence=0']
    for (const origin of origins) {
      const preflight = await app.request(path, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Headers': 'authorization,content-type' } })
      expect(preflight.status).toBe(204)
      expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe(origin)
      expect(preflight.headers.get('Access-Control-Allow-Credentials')).toBe('true')
      expect(preflight.headers.get('Vary')).toContain('Origin')
      const response = await app.request(path, { headers: { ...headers, Origin: origin } })
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe(origin)
      for (const stream of wsPaths.filter(value => !value.includes('/collab/'))) {
        expect((await app.request(stream, { headers: { Origin: origin, Upgrade: 'websocket' } })).status).toBe(401)
      }
    }
    for (const origin of [initialOrigin, 'https://studio.example.evil.test', 'null', 'http://studio.example', 'https://studio.example:8443']) {
      const preflight = await app.request(path, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'PUT' } })
      expect(preflight.headers.get('Access-Control-Allow-Origin')).toBeNull()
      for (const stream of wsPaths) {
        const response = await app.request(stream, { headers: { Origin: origin, Upgrade: 'websocket' } })
        expect(response.status).toBe(403)
        expect(await response.json()).toMatchObject({ error: { code: 'WEBSOCKET_ORIGIN_FORBIDDEN' } })
      }
    }
    expect((await save([origins[1]!], 1)).status).toBe(200)
    expect((await app.request(wsPaths[0]!, { headers: { Origin: origins[0]! } })).status).toBe(403)
    expect((await app.request(wsPaths[0]!, { headers: { Origin: origins[1]! } })).status).toBe(401)
    // The allowlist never replaces authentication, including clients without Origin.
    expect((await app.request(wsPaths[0]!)).status).toBe(401)
  })

  test('competing saves cannot overwrite each other and reset keeps the revision tombstone', async () => {
    const { app, headers, save, service } = await scenario()
    const responses = await Promise.all([save(origins, 0), save(['https://other.example'], 0)])
    expect(responses.map(response => response.status).sort()).toEqual([200, 409])
    expect((await app.request(path, { method: 'DELETE', headers, body: JSON.stringify({ expectedRevision: 0 }) })).status).toBe(409)
    const reset = await app.request(path, { method: 'DELETE', headers, body: JSON.stringify({ expectedRevision: 1 }) })
    expect(reset.status).toBe(200)
    expect(await reset.json()).toMatchObject({ source: 'env', revision: 2, config: { allowedOrigins: [initialOrigin] } })
    expect(await service.resolveBrowserOrigins()).toEqual([initialOrigin])
    expect((await save(origins, 0)).status).toBe(409)
    expect((await save(origins, 2)).status).toBe(200)
  })

  test('both configured domains complete authenticated upgrades, including canvas initial synchronization', async () => {
    const { app, headers, admin, save } = await scenario()
    expect((await save(origins, 0)).status).toBe(200)
    const workflowResponse = await app.request('/api/workflows', { method: 'POST', headers, body: JSON.stringify({ name: 'Multi-domain', nodes: [], edges: [] }) })
    expect(workflowResponse.status).toBe(201)
    const workflowId = WorkflowResponseSchema.parse(await workflowResponse.json()).item.id
    const threadResponse = await app.request('/api/chat/threads', { method: 'POST', headers, body: JSON.stringify({ workflowId }) })
    expect(threadResponse.status).toBe(201)
    const threadId = ChatThreadResponseSchema.parse(await threadResponse.json()).item.id
    const scriptResponse = await app.request('/api/scripts', { method: 'POST', headers, body: JSON.stringify({ title: 'Multi-domain', locale: 'en' }) })
    expect(scriptResponse.status).toBe(201)
    const scriptId = ScriptResponseSchema.parse(await scriptResponse.json()).item.id
    const server = Bun.serve({ fetch: app.fetch, port: 0, websocket })
    const sockets: WebSocket[] = []
    try {
      for (const origin of origins) {
        for (const stream of [`/api/workflows/${workflowId}/events`, `/api/workflows/${workflowId}/collab/${workflowId}`,
          `/api/chat/threads/${threadId}/events`, `/api/scripts/${scriptId}/events?sinceSequence=0`]) {
          const socket = new WebSocket(`ws://127.0.0.1:${server.port}${stream}`, { headers: { Origin: origin, Cookie: `mina_session=${admin.session.token}` } })
          sockets.push(socket)
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`No WebSocket response: ${stream}`)), 3000)
            const finish = () => { clearTimeout(timer); resolve() }
            socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error(`Upgrade failed: ${stream}`)) }, { once: true })
            socket.addEventListener(stream.includes('/collab/') || stream.includes('/chat/') ? 'message' : 'open', finish, { once: true })
          })
          expect(socket.readyState).toBe(WebSocket.OPEN)
        }
      }
    } finally {
      for (const socket of sockets) socket.close()
      await server.stop(true)
    }
  })
})
