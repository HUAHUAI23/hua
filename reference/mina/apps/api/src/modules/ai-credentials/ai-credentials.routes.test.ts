import { describe, expect, test } from 'bun:test'

import { createTestApp } from '../../test/app'

const register = async (app: ReturnType<typeof createTestApp>, prefix: string) => {
  const response = await app.request('/api/auth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: `${prefix}-${crypto.randomUUID()}@example.com`,
      password: 'correct horse battery staple',
      username: `${prefix}_${crypto.randomUUID().slice(0, 8)}`,
    }),
  })
  expect(response.status).toBe(201)
  const payload = await response.json() as { session: { token: string } }
  return payload.session.token
}

const authHeaders = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
  'content-type': 'application/json',
})

describe('AI credential routes', () => {
  test('deletion is authenticated, tenant-scoped and removes an unused connection from the overview', async () => {
    const app = createTestApp({ byokEnabled: true })
    const owner = await register(app, 'delete_owner'); const other = await register(app, 'delete_other')
    const created = await (await app.request('/api/account/ai-credentials', { method: 'POST', headers: authHeaders(owner), body: JSON.stringify({ activate: false, apiKey: 'deletion-route-key', capability: 'image', provider: 'google', allowedModels: [], label: 'Delete this' }) })).json() as { item: { id: string } }
    const url = `/api/account/ai-credentials/${created.item.id}`
    expect((await app.request(url, { method: 'DELETE' })).status).toBe(401)
    expect((await app.request(url, { method: 'DELETE', headers: authHeaders(other) })).status).toBe(404)
    const deleted = await app.request(url, { method: 'DELETE', headers: authHeaders(owner) })
    expect(deleted.status).toBe(200); expect(await deleted.json()).toEqual({ success: true })
    expect(await (await app.request('/api/account/ai-credentials', { headers: authHeaders(owner) })).json()).toMatchObject({ items: [] })
    expect((await app.request(url, { method: 'PATCH', headers: authHeaders(owner), body: JSON.stringify({ label: 'Reappear' }) })).status).toBe(404)
  })

  test('creates and lists a masked account credential', async () => {
    const app = createTestApp({ byokEnabled: true })
    const token = await register(app, 'byok_owner')
    const secret = 'google-secret-route'

    const createdResponse = await app.request('/api/account/ai-credentials', {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({
        activate: true,
        apiKey: secret,
        capability: 'image',
        provider: 'google',
        allowedModels: ['imagen-4'],
        label: 'Image provider',
      }),
    })
    expect(createdResponse.status).toBe(201)
    const createdText = await createdResponse.text()
    expect(createdText).not.toContain(secret)
    const created = JSON.parse(createdText) as { item: { id: string; keyPreview: string } }
    expect(created.item.keyPreview).toBe('…oute')

    const overviewResponse = await app.request('/api/account/ai-credentials', {
      headers: authHeaders(token),
    })
    expect(overviewResponse.status).toBe(200)
    const overviewText = await overviewResponse.text()
    expect(overviewText).not.toContain(secret)
    const overview = JSON.parse(overviewText) as {
      items: Array<{ id: string; keyPreview: string }>
      settings: Array<{ capability: string; source: string; revision: number }>
    }
    expect(overview.items).toHaveLength(1)
    expect(overview.items[0]).toMatchObject({ id: created.item.id, keyPreview: '…oute', weight: 100, health: { state: 'healthy' } })
    expect(overview.settings.find((setting) => setting.capability === 'image')).toEqual({ capability: 'image', source: 'user', revision: 1 })
  })

  test('requires authentication and isolates credential IDs between accounts', async () => {
    const app = createTestApp({ byokEnabled: true })
    expect((await app.request('/api/account/ai-credentials')).status).toBe(401)
    const ownerToken = await register(app, 'byok_first')
    const otherToken = await register(app, 'byok_second')
    const createdResponse = await app.request('/api/account/ai-credentials', {
      method: 'POST',
      headers: authHeaders(ownerToken),
      body: JSON.stringify({
        activate: false,
        apiKey: 'route-owner-secret',
        capability: 'video',
        provider: 'google',
        allowedModels: [],
        label: 'Owner only',
      }),
    })
    const created = await createdResponse.json() as { item: { id: string } }

    const crossTenant = await app.request(`/api/account/ai-credentials/${created.item.id}`, {
      method: 'PATCH',
      headers: authHeaders(otherToken),
      body: JSON.stringify({ label: 'Cross tenant write' }),
    })
    expect(crossTenant.status).toBe(404)
    expect(await crossTenant.json()).toMatchObject({ error: { code: 'AI_CREDENTIAL_NOT_FOUND' } })
  })

  test('validates discriminated provider payloads before service execution', async () => {
    const app = createTestApp({ byokEnabled: true })
    const token = await register(app, 'byok_invalid')
    const response = await app.request('/api/account/ai-credentials', {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({
        activate: false,
        apiKey: 'short',
        capability: 'llm',
        provider: 'google',
        allowedModels: [],
        label: 'Bad pair',
      }),
    })

    expect(response.status).toBe(400)
  })
})
