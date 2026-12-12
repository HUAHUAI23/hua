import { describe, expect, test } from 'bun:test'
import {
  AgentContextSettingsResponseSchema,
  defaultContextCompressionPrompt,
  defaultZhHansContextCompressionPrompt,
} from '@mina/contracts/modules/agent/context-settings'

import { createTestApp } from '../../test/app'

const readAuthToken = (value: unknown): string => {
  if (
    value &&
    typeof value === 'object' &&
    'session' in value &&
    value.session &&
    typeof value.session === 'object' &&
    'token' in value.session &&
    typeof value.session.token === 'string'
  ) {
    return value.session.token
  }
  throw new Error('Registration response did not include a session token.')
}

const register = async (app: ReturnType<typeof createTestApp>) => {
  const response = await app.request('/api/auth/register', {
    body: JSON.stringify({
      email: `context-settings-${crypto.randomUUID()}@example.com`,
      password: 'correct horse battery staple',
      username: `context_settings_${crypto.randomUUID().slice(0, 8)}`,
    }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
  expect(response.status).toBe(201)
  return readAuthToken(await response.json())
}

const authHeaders = (token: string): Record<string, string> => ({
  Authorization: `Bearer ${token}`,
})

describe('agent context settings routes', () => {
  test('returns default context settings before first write', async () => {
    const app = createTestApp()
    const token = await register(app)

    const response = await app.request('/api/agent/context-settings', {
      headers: authHeaders(token),
    })

    expect(response.status).toBe(200)
    const settings = AgentContextSettingsResponseSchema.parse(await response.json()).item
    expect(settings.defaults.historyEnabled).toBe(true)
    expect(settings.defaults.historyMessageLimit).toBe(20)
    expect(settings.defaults.visualContext.videoFrameIntervalSeconds).toBe(2)
    expect(settings.defaults.compression.enabled).toBe(false)
    expect(settings.defaults.compression.thresholdCharacters).toBe(40_000)
    expect(settings.defaults.compression.thresholdMessages).toBe(60)
    expect(settings.defaults.compression.prompt).toBe(defaultContextCompressionPrompt)
    expect(settings.chainOverrides).toEqual([])
  })

  test('localizes the default compression prompt before first write', async () => {
    const app = createTestApp()
    const token = await register(app)

    const response = await app.request('/api/agent/context-settings', {
      headers: {
        ...authHeaders(token),
        'X-Mina-Locale': 'zh-Hans',
      },
    })

    expect(response.status).toBe(200)
    const settings = AgentContextSettingsResponseSchema.parse(await response.json()).item
    expect(settings.defaults.compression.prompt).toBe(defaultZhHansContextCompressionPrompt)
  })

  test('stores defaults and normalized per-chain overrides', async () => {
    const app = createTestApp()
    const token = await register(app)

    const response = await app.request('/api/agent/context-settings', {
      body: JSON.stringify({
        defaults: {
          historyEnabled: true,
          historyMessageLimit: 18,
          visualContext: { videoFrameIntervalSeconds: 4 },
          compression: {
            enabled: true,
            thresholdCharacters: 24_000,
            thresholdMessages: 40,
            prompt: 'Summarize durable context only.',
          },
        },
        chainOverrides: [
          { chainKey: 'style.bind', historyMode: 'enabled', historyMessageLimit: 30 },
          { chainKey: 'assets.extract', historyMode: 'disabled' },
          { chainKey: 'style.bind', historyMode: 'enabled', historyMessageLimit: 24 },
          { chainKey: 'conversation.general', historyMode: 'inherit' },
        ],
      }),
      headers: {
        ...authHeaders(token),
        'Content-Type': 'application/json',
      },
      method: 'PUT',
    })

    expect(response.status).toBe(200)
    const saved = AgentContextSettingsResponseSchema.parse(await response.json()).item
    expect(saved.defaults.historyMessageLimit).toBe(18)
    expect(saved.defaults.visualContext.videoFrameIntervalSeconds).toBe(4)
    expect(saved.defaults.compression.enabled).toBe(true)
    expect(saved.defaults.compression.thresholdCharacters).toBe(24_000)
    expect(saved.chainOverrides).toEqual([
      { chainKey: 'assets.extract', historyMode: 'disabled' },
      { chainKey: 'style.bind', historyMode: 'enabled', historyMessageLimit: 24 },
    ])

    const listedResponse = await app.request('/api/agent/context-settings', {
      headers: authHeaders(token),
    })
    expect(listedResponse.status).toBe(200)
    expect(AgentContextSettingsResponseSchema.parse(await listedResponse.json()).item.id).toBe(saved.id)
  })

  test('rejects invalid chain keys through the shared contract', async () => {
    const app = createTestApp()
    const token = await register(app)

    const response = await app.request('/api/agent/context-settings', {
      body: JSON.stringify({
        defaults: {
          historyEnabled: true,
          historyMessageLimit: 20,
          compression: {
            enabled: false,
            thresholdCharacters: 40_000,
            thresholdMessages: 60,
            prompt: defaultContextCompressionPrompt,
          },
        },
        chainOverrides: [{ chainKey: 'missing.chain', historyMode: 'enabled' }],
      }),
      headers: {
        ...authHeaders(token),
        'Content-Type': 'application/json',
      },
      method: 'PUT',
    })

    expect(response.status).toBe(400)
  })

  test('rejects a video frame interval outside the bounded visual context range', async () => {
    const app = createTestApp()
    const token = await register(app)

    const response = await app.request('/api/agent/context-settings', {
      body: JSON.stringify({
        defaults: {
          historyEnabled: true,
          historyMessageLimit: 20,
          visualContext: { videoFrameIntervalSeconds: 0 },
          compression: {
            enabled: false,
            thresholdCharacters: 40_000,
            thresholdMessages: 60,
            prompt: defaultContextCompressionPrompt,
          },
        },
        chainOverrides: [],
      }),
      headers: {
        ...authHeaders(token),
        'Content-Type': 'application/json',
      },
      method: 'PUT',
    })

    expect(response.status).toBe(400)
  })
})
