import { describe, expect, it } from 'vitest'
import type { ConnectionSettingsView } from '@hua/connections/types'
import type { ModelInfo } from '@hua/generation/types'
import { ModelKeySchema } from '@hua/contracts'
import {
  buildCatalogEntries,
  connectionModels,
  filterCatalogEntries,
  filterConnections,
  mapUpsertErrorKey,
  toggleConnectionPayload,
} from '../src/client/connection-form-domain.ts'
import { vendors } from './fixtures.client.ts'

const imageModel: ModelInfo = {
  key: ModelKeySchema.parse('image/openai/gpt-image-1'),
  kind: 'image',
  displayName: 'GPT Image 1',
  description: 'High quality image generation',
  apiFormats: ['openai-images'],
  capabilities: { outputKind: 'image', supportsReferenceImages: true },
  pricing: { currency: 'USD', billingMetric: 'image' },
}

const videoModel: ModelInfo = {
  key: ModelKeySchema.parse('video/google/veo-3'),
  kind: 'video',
  displayName: 'Veo 3',
  apiFormats: ['google-genai'],
  capabilities: { outputKind: 'video', supportsFirstFrame: true, supportsLastFrame: true },
  pricing: { currency: 'USD', billingMetric: 'duration_second' },
}

const llmConnection: ConnectionSettingsView = {
  id: '018f2f4e-7a50-7cc0-8a12-0d8d4ef00001',
  kind: 'llm',
  source: 'byok',
  upstream: 'OpenAI',
  format: 'openai-compatible',
  baseUrl: 'https://••••',
  models: ['gpt-4o', 'gpt-4.1-mini'],
  weight: 2,
  enabled: true,
  health: 'healthy',
  healthScore: 1,
  credentialConfigured: true,
  maskedSecret: '••••abcd',
}

const imageConnection: ConnectionSettingsView = {
  id: '018f2f4e-7a50-7cc0-8a12-0d8d4ef00002',
  kind: 'image',
  source: 'byok',
  upstream: 'OpenAI Images',
  format: 'openai-images',
  baseUrl: 'https://••••',
  models: ['image/openai/gpt-image-1'],
  weight: 1,
  enabled: true,
  health: 'healthy',
  healthScore: 1,
  credentialConfigured: true,
  maskedSecret: '••••9999',
}

describe('connection-form-domain', () => {
  it('counts a connection without a model list for every model of its vendor', () => {
    const { models: _models, ...rest } = imageConnection
    const open = { ...rest, vendor: 'openai', models: [] }
    expect(connectionModels(open, vendors)).toEqual(['image/openai/gpt-image-1'])
    expect(connectionModels(imageConnection, [])).toEqual(['image/openai/gpt-image-1'])
    const entries = buildCatalogEntries([imageModel, videoModel], [open, { ...llmConnection, vendor: 'openai', models: [] }], vendors)
    expect(entries.map(item => [item.id, item.enabledByokConnections])).toEqual([
      ['gpt-4.1-mini', 1], ['gpt-4o', 1], ['image/openai/gpt-image-1', 1], ['video/google/veo-3', 0],
    ])
  })

  it('switches a connection on or off without its address or key', () => {
    const payload = toggleConnectionPayload({ ...imageConnection, vendor: 'openai', modelAliases: { a: 'b' } }, false)
    expect(payload).toEqual({
      id: imageConnection.id, kind: 'image', source: 'byok', upstream: 'OpenAI Images', format: 'openai-images', vendor: 'openai',
      models: ['image/openai/gpt-image-1'], modelAliases: { a: 'b' }, weight: 1, enabled: false,
    })
  })

  it('aggregates registered generation models and BYOK LLM models and filters them', () => {
    const entries = buildCatalogEntries([videoModel, imageModel], [imageConnection, llmConnection], vendors)
    expect(entries.map(item => [item.kind, item.id, item.enabledByokConnections])).toEqual([
      ['llm', 'gpt-4.1-mini', 1],
      ['llm', 'gpt-4o', 1],
      ['image', 'image/openai/gpt-image-1', 1],
      ['video', 'video/google/veo-3', 0],
    ])

    expect(filterCatalogEntries(entries, 'video', '').map(item => item.id)).toEqual(['video/google/veo-3'])
    expect(filterCatalogEntries(entries, 'all', 'seedream')).toEqual([])
    expect(filterCatalogEntries(entries, 'all', 'openai-images').map(item => item.id)).toEqual(['image/openai/gpt-image-1'])
    expect(filterConnections([imageConnection, llmConnection], 'llm').map(item => item.id)).toEqual([llmConnection.id])
  })

  it('maps host upsert errors to localized keys', () => {
    expect(mapUpsertErrorKey(new Error('Enter a new API key when changing the connection origin')))
      .toBe('errorSubmitOriginKeyRequired')
    expect(mapUpsertErrorKey(Object.assign(new Error('Unsupported'), { code: 'HUA_GEN_UNSUPPORTED' })))
      .toBe('errorSubmitUnsupportedFormat')
    expect(mapUpsertErrorKey(Object.assign(new Error('Bad config'), { code: 'HUA_GEN_INVALID_CONFIG' })))
      .toBe('errorSubmitInvalidConfig')
    for (const code of ['HUA_KEYCHAIN_STORAGE_UNAVAILABLE', 'HUA_KEYCHAIN_OPERATION_FAILED']) {
      expect(mapUpsertErrorKey(Object.assign(new Error('keychain'), { code }))).toBe('errorSubmitKeychainUnavailable')
    }
    expect(mapUpsertErrorKey({ code: 'HUA_KEYCHAIN_SETUP_REQUIRED' })).toBe('errorCredentialSetup')
    expect(mapUpsertErrorKey({ code: 'HUA_KEYCHAIN_DESKTOP_DIRECTORY' })).toBe('errorDesktopDirectory')
    expect(mapUpsertErrorKey({ code: 'HUA_KEYCHAIN_WEB_DIRECTORY' })).toBe('errorWebDirectory')
    expect(mapUpsertErrorKey({ code: 'HUA_KEYCHAIN_RECOVERY_REQUIRED' })).toBe('errorCredentialRecovery')
    expect(mapUpsertErrorKey(new Error('network timeout'))).toBe('errorSubmitGeneric')
  })
})
