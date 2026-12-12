import { describe, expect, test } from 'bun:test'
import { SystemProviderConfigSchema, type RuntimeTuningView, type SystemSettingsOverview } from '@mina/contracts/modules/admin'
import { createTestApp } from '../../test/app'
import { platformChannelsFixture } from '../../test/doubles/ai-routing/platform-channels-fixture'
import { FakeSystemSettingsRepository } from '../../test/doubles/system-settings/fake-system-settings.repository'
import type { PlatformChannel } from '../ai-routing/platform-channel-directory'
import { SystemSettingsService } from './system-settings.service'
import { createSystemSettingsRoutes } from './system-settings.routes'
import { RuntimeTuningService } from './runtime-tuning.service'

const config = SystemProviderConfigSchema.parse({ mainModel: 'writer' })
const defaults = { google: config, volcengine: config, openai: config, llm: config }
const environment: PlatformChannel = { id: 'env:google', provider: 'google', name: 'Google', baseUrl: 'https://env.example', siteUrls: {}, apiKey: 'environment-secret',
  models: [], modelAliases: {}, endpoints: {}, weight: 100, enabled: true, position: 0, origin: 'env' }
async function scenario() {
  const app = createTestApp()
  const repository = new FakeSystemSettingsRepository()
  const service = new SystemSettingsService(repository, defaults, true, ['http://localhost:3000'])
  const requestedBodies: unknown[] = []
  const channels = platformChannelsFixture(service, { environment: [environment], transport: {
    async request(input) {
      if (typeof input.body === 'string') requestedBodies.push(JSON.parse(input.body))
      if (input.url.endsWith('/chat/completions')) return input.headers?.authorization
        ? { status: 400, headers: {}, body: Buffer.from('{"error":{"code":"MissingParameter"}}') }
        : { status: 401, headers: {}, body: new Uint8Array() }
      const key = input.headers?.['x-goog-api-key'] ?? input.headers?.authorization ?? ''
      return key.includes('bad') ? { status: 401, headers: {}, body: new Uint8Array() }
        : { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ models: [{ name: 'models/gemini-3-pro-image-preview' }] })) }
    },
  } })
  app.route('/api/admin/system-settings', createSystemSettingsRoutes(service, app.accountsService, new RuntimeTuningService(repository), channels.service))
  const registered = await app.accountsService.register({ username: 'operator', email: 'operator@example.test', password: 'test-password-safe' })
  await app.adminUsersRepository.updateUserRole({ userId: registered.user.id, role: 'admin', updatedAt: new Date().toISOString() })
  const headers = { Authorization: `Bearer ${registered.session.token}`, 'Content-Type': 'application/json' }
  return { app, service, repository, channels, headers, requestedBodies }
}
const path = '/api/admin/system-settings'
const provider = (overview: SystemSettingsOverview, name: string) => overview.items.find(item => item.provider === name)!

describe('system configuration requests', () => {
  test('requires admin and shows the environment channel masked until the first channel is saved', async () => {
    const { app, headers } = await scenario()
    expect((await app.request(path)).status).toBe(401)
    const user = await app.accountsService.register({ username: 'regular', email: 'regular@example.test', password: 'test-password-safe' })
    expect((await app.request(path, { headers: { Authorization: `Bearer ${user.session.token}` } })).status).toBe(403)
    const initial = await app.request(path, { headers })
    expect(initial.status).toBe(200)
    const text = await initial.text()
    expect(text).not.toContain('environment-secret')
    const overview = JSON.parse(text) as SystemSettingsOverview
    expect(provider(overview, 'google').channels).toEqual([expect.objectContaining({ id: 'env:google', origin: 'env', keyPreview: '••••cret', weight: 100 })])
    expect(overview.traffic).toEqual({ scope: 'replica', windowMinutes: 60 })
  })

  test('creates, edits, rotates and deletes channels with revisions, never echoing a key', async () => {
    const { app, headers, channels } = await scenario()
    const created = await app.request(`${path}/google/channels`, { method: 'POST', headers, body: JSON.stringify({ name: 'Relay A', upstream: 'custom', apiKey: 'relay-a-secret', baseUrl: 'https://relay-a.example', weight: 60 }) })
    expect(created.status).toBe(201)
    const createdText = await created.text()
    expect(createdText).not.toContain('relay-a-secret')
    expect(JSON.stringify([...channels.repository.channels.values()])).not.toContain('relay-a-secret')
    const google = provider(JSON.parse(createdText) as SystemSettingsOverview, 'google')
    // A saved channel replaces the environment's.
    expect(google.channels.map(channel => [channel.name, channel.origin, channel.weight, channel.revision])).toEqual([['Relay A', 'database', 60, 1]])
    const id = google.channels[0]!.id
    const patch = (body: unknown) => app.request(`${path}/channels/${id}`, { method: 'PATCH', headers, body: JSON.stringify(body) })
    expect((await patch({ expectedRevision: 1, weight: 0, apiKey: 'relay-a-rotated' })).status).toBe(200)
    expect((await channels.directory.channel(id))?.apiKey).toBe('relay-a-rotated')
    expect((await patch({ expectedRevision: 1, enabled: false })).status).toBe(409)
    const removed = await app.request(`${path}/channels/${id}`, { method: 'DELETE', headers, body: JSON.stringify({ expectedRevision: 2 }) })
    expect(removed.status).toBe(200)
    expect(provider(await removed.json() as SystemSettingsOverview, 'google').channels.map(channel => channel.id)).toEqual(['env:google'])
    expect((await app.request(`${path}/channels/missing`, { method: 'DELETE', headers, body: JSON.stringify({ expectedRevision: 1 }) })).status).toBe(404)
  })

  test('splits a model across channels, falls back to channel weights on reset, and tests a channel', async () => {
    const { app, headers } = await scenario()
    const add = async (name: string, weight: number) => {
      const response = await app.request(`${path}/google/channels`, { method: 'POST', headers, body: JSON.stringify({ name, apiKey: `${name}-good-key`, weight }) })
      return provider(await response.json() as SystemSettingsOverview, 'google').channels.find(channel => channel.name === name)!.id
    }
    const a = await add('a', 100), b = await add('b', 100)
    const model = 'gemini-3-pro-image-preview'
    const routeOf = (overview: SystemSettingsOverview) => provider(overview, 'google').routes.find(route => route.model === model)!
    const custom = await app.request(`${path}/google/routes`, { method: 'PUT', headers, body: JSON.stringify({ model, weights: { [a]: 60, [b]: 20 } }) })
    expect(routeOf(await custom.json() as SystemSettingsOverview)).toEqual({ model, capability: 'image', custom: true, weights: { [a]: 60, [b]: 20 } })
    expect((await app.request(`${path}/google/routes`, { method: 'PUT', headers, body: JSON.stringify({ model, weights: { unknown: 5 } }) })).status).toBe(404)
    const reset = await app.request(`${path}/google/routes`, { method: 'PUT', headers, body: JSON.stringify({ model, weights: null }) })
    expect(routeOf(await reset.json() as SystemSettingsOverview)).toEqual({ model, capability: 'image', custom: false, weights: { [a]: 100, [b]: 100 } })
    const tested = await app.request(`${path}/channels/${a}/test`, { method: 'POST', headers })
    expect(await tested.json()).toMatchObject({ ok: true, discoveredModels: [model] })
  })

  test('a 蘑菇云 channel needs only a key, keeps only the site addresses someone changed, and refuses addresses it has no use for', async () => {
    const { app, headers } = await scenario()
    const create = (body: Record<string, unknown>) => app.request(`${path}/volcengine/channels`, { method: 'POST', headers, body: JSON.stringify({ name: '蘑菇云', upstream: 'mogu', apiKey: 'mogu-secret-key', ...body }) })
    const created = await create({ siteUrls: { image: 'https://751855.wengaocloud.com/volcengine/v3/', video: 'https://gateway.example/api/v3' } })
    expect(created.status).toBe(201)
    const channel = provider(await created.json() as SystemSettingsOverview, 'volcengine').channels.find(item => item.name === '蘑菇云')!
    // The image address equals the relay's own, so the channel keeps following the relay.
    expect(channel).toMatchObject({ upstream: 'mogu', baseUrl: '', siteUrls: { video: 'https://gateway.example/api/v3' } })
    expect((await create({ baseUrl: 'https://relay.example' })).status).toBe(400)
    expect((await create({ siteUrls: { audio: 'https://relay.example' } })).status).toBe(400)
  })

  test('one 蘑菇云 key opens a channel per use and family, which change, grow and go together', async () => {
    const { app, headers, channels } = await scenario()
    const bundleChannels = (overview: SystemSettingsOverview) => overview.items.flatMap(item => item.channels).filter(channel => channel.bundleId)
    const created = await app.request(`${path}/bundles`, { method: 'POST', headers, body: JSON.stringify({ upstream: 'mogu', name: '蘑菇云', apiKey: 'mogu-shared-key', uses: ['image', 'video'] }) })
    expect(created.status).toBe(201)
    const opened = bundleChannels(await created.json() as SystemSettingsOverview)
    expect(opened.map(channel => [channel.provider, channel.models.length])).toEqual([['volcengine', 1], ['volcengine', 5], ['openai', 4]])
    expect(opened.every(channel => channel.upstream === 'mogu' && channel.name === '蘑菇云' && channel.baseUrl === '')).toBe(true)
    const bundleId = opened[0]!.bundleId!
    // Nothing typed: the bundle needs only its key.
    expect(JSON.stringify([...channels.repository.channels.values()])).not.toContain('mogu-shared-key')

    const patch = (body: unknown) => app.request(`${path}/bundles/${bundleId}`, { method: 'PATCH', headers, body: JSON.stringify(body) })
    // Older clients may still send overrides; the bundle no longer stores them.
    const grown = bundleChannels(await (await patch({ uses: ['image', 'video', 'llm'], llm: { modelAliases: { writer: 'deepseek-v3' } } })).json() as SystemSettingsOverview)
    const llm = grown.find(channel => channel.provider === 'llm')!
    expect(llm).toMatchObject({ baseUrl: 'https://751855.wengaocloud.com/v1', modelAliases: {}, keyPreview: '••••-key' })
    // The new language channel took the bundle's saved key.
    expect((await channels.directory.channel(llm.id))?.apiKey).toBe('mogu-shared-key')

    // Saving an existing bundle also clears its historical mapping copy.
    await channels.repository.update(llm.id, llm.revision, { modelAliases: { writer: 'legacy-name' } })
    const paused = bundleChannels(await (await patch({ enabled: false })).json() as SystemSettingsOverview)
    expect(paused.every(channel => !channel.enabled)).toBe(true)
    expect(paused.find(channel => channel.provider === 'llm')?.modelAliases).toEqual({})
    const narrowed = bundleChannels(await (await patch({ uses: ['video'] })).json() as SystemSettingsOverview)
    expect(narrowed.map(channel => channel.provider)).toEqual(['volcengine'])
    const removed = await app.request(`${path}/bundles/${bundleId}`, { method: 'DELETE', headers })
    expect(bundleChannels(await removed.json() as SystemSettingsOverview)).toEqual([])
  })

  test('a language channel tests connectivity without model defaults, aliases or generation', async () => {
    const { app, headers, channels, requestedBodies } = await scenario()
    const response = await app.request(`${path}/bundles`, { method: 'POST', headers, body: JSON.stringify({ upstream: 'mogu', apiKey: 'mogu-shared-key', uses: ['llm'] }) })
    const overview = await response.json() as SystemSettingsOverview
    const llm = provider(overview, 'llm').channels.find(channel => channel.bundleId)!
    await channels.repository.update(llm.id, llm.revision, { modelAliases: { writer: 'legacy-writer' } })
    channels.directory.invalidate()
    const tested = await app.request(`${path}/channels/${llm.id}/test`, { method: 'POST', headers })
    expect(await tested.json()).toMatchObject({ ok: true, discoveredModels: [] })
    expect(requestedBodies).toEqual([{}, {}])
  })

  test('saves and restores service settings without any key in them', async () => {
    const { app, service, repository, headers } = await scenario()
    const save = (body: unknown) => app.request(`${path}/llm`, { method: 'PUT', headers, body: JSON.stringify(body) })
    expect((await save({ expectedRevision: 0, config: { ...config, mainModel: '' } })).status).toBe(400)
    expect((await save({ expectedRevision: 0, config: { ...config, mainModel: 'writer-2', chatModel: 'chat-2' } })).status).toBe(200)
    expect(await service.resolve('llm')).toMatchObject({ mainModel: 'writer-2', chatModel: 'chat-2' })
    expect((await save({ expectedRevision: 0, config })).status).toBe(409)
    const llm = provider(await (await app.request(path, { headers })).json() as SystemSettingsOverview, 'llm')
    expect(llm.routes.map(route => route.model)).toEqual(['chat-2', 'writer-2'])
    expect((await app.request(`${path}/llm`, { method: 'DELETE', headers, body: JSON.stringify({ expectedRevision: 1 }) })).status).toBe(200)
    expect((await service.resolve('llm')).mainModel).toBe('writer')
    expect(repository.rows.get('llm')?.revision).toBe(2)
  })
  test('persists administrator account defaults and includes them in language routes', async () => {
    const { app, service, headers } = await scenario()
    const accountModelDefaults = { assistant: 'custom-assistant', script: 'custom-writer', fast: null, review: 'custom-review', video: null, audio: null }
    const saved = await app.request(`${path}/llm`, { method: 'PUT', headers,
      body: JSON.stringify({ expectedRevision: 0, config: { ...config, accountModelDefaults } }) })
    expect(saved.status).toBe(200)
    expect((await service.resolve('llm')).accountModelDefaults).toEqual(accountModelDefaults)
    const read = await app.request(path, { headers })
    const llm = provider(await read.json() as SystemSettingsOverview, 'llm')
    expect(llm.config.accountModelDefaults).toEqual(accountModelDefaults)
    expect(llm.routes.map(route => route.model)).toEqual(expect.arrayContaining(['custom-assistant', 'custom-writer', 'custom-review']))
  })

  test('model options require administrators, reject mismatched capabilities and deduplicate creation', async () => {
    const { app, headers } = await scenario()
    const path = '/api/admin/system-settings/models'
    expect((await app.request(path)).status).toBe(401)
    const regular = await app.accountsService.register({ username: 'model_reader', password: 'test-password-safe', email: 'model-reader@example.test' })
    expect((await app.request(path, { headers: { Authorization: `Bearer ${regular.session.token}` } })).status).toBe(403)
    const input = { provider: 'google', capability: 'image', modelId: 'custom-image', label: 'Custom image' }
    expect((await app.request(path, { method: 'POST', headers, body: JSON.stringify({ ...input, capability: 'llm' }) })).status).toBe(400)
    for (let index = 0; index < 2; index++) expect((await app.request(path, { method: 'POST', headers, body: JSON.stringify(input) })).status).toBe(201)
    const result = await (await app.request(path, { headers })).json() as { items: unknown[] }
    expect(result.items).toEqual([{ ...input, origin: 'custom' }])
  })

  test('validates channel addresses and keys', async () => {
    const { app, headers } = await scenario()
    const create = (providerName: string, body: unknown) => app.request(`${path}/${providerName}/channels`, { method: 'POST', headers, body: JSON.stringify(body) })
    const response = await create('google', { name: 'Bad', apiKey: 'short', baseUrl: 'https://user:secret@example.test' })
    expect(response.status).toBe(400)
    expect(await response.text()).not.toContain('user:secret')
    // A language channel has no official address to fall back to.
    expect((await create('llm', { name: 'No address', apiKey: 'long-enough-key' })).status).toBe(400)
  })
})

describe('runtime tuning requests', () => {
  test('requires admin, serves environment defaults, validates, saves with revisions and restores defaults', async () => {
    const { app, headers } = await scenario()
    const path = '/api/admin/system-settings/runtime-tuning'
    expect((await app.request(path)).status).toBe(401)
    const user = await app.accountsService.register({ username: 'tuning-user', email: 'tuning-user@example.test', password: 'test-password-safe' })
    expect((await app.request(path, { headers: { Authorization: `Bearer ${user.session.token}` } })).status).toBe(403)

    const initial = await (await app.request(path, { headers })).json() as RuntimeTuningView
    expect(initial).toMatchObject({ source: 'env', revision: 0 })
    expect(initial.config).toEqual(initial.defaults)

    const invalid = { ...initial.config, tasks: { ...initial.config.tasks, pollIntervalSeconds: 60, pollMaxIntervalSeconds: 30 } }
    expect((await app.request(path, { method: 'PUT', headers, body: JSON.stringify({ expectedRevision: 0, config: invalid }) })).status).toBe(400)

    const next = { ...initial.config, chat: { ...initial.config.chat, maxConcurrentRuns: 7, agentRunsPerAccount: 4 } }
    const saved = await app.request(path, { method: 'PUT', headers, body: JSON.stringify({ expectedRevision: 0, config: next }) })
    expect(saved.status).toBe(200)
    expect(await saved.json()).toMatchObject({ source: 'database', revision: 1, config: { chat: { maxConcurrentRuns: 7 } } })

    const stale = await app.request(path, { method: 'PUT', headers, body: JSON.stringify({ expectedRevision: 0, config: next }) })
    expect(stale.status).toBe(409)
    const reset = await app.request(path, { method: 'DELETE', headers, body: JSON.stringify({ expectedRevision: 1 }) })
    expect(await reset.json()).toMatchObject({ source: 'env', revision: 2, config: initial.defaults })
  })
})
