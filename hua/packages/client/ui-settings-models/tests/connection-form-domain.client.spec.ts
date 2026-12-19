import { describe, expect, it } from 'vitest'
import type { ConnectionSettingsView } from '@hua/connections/types'
import type { ModelInfo } from '@hua/generation/types'
import { ModelKeySchema } from '@hua/contracts'
import {
  buildCatalogEntries,
  createInitialFormValues,
  filterCatalogEntries,
  filterConnections,
  isMaskedBaseUrl,
  mapUpsertErrorKey,
  parseModelsText,
  toggleModelInText,
  validateConnectionForm,
} from '../src/client/connection-form-domain.ts'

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
  it('detects masked base URLs and parses/toggles model lists', () => {
    expect(isMaskedBaseUrl('https://••••')).toBe(true)
    expect(isMaskedBaseUrl('http://••••')).toBe(true)
    expect(isMaskedBaseUrl('https://api.openai.com/v1')).toBe(false)

    expect(parseModelsText('gpt-4o, gpt-4.1-mini\ngpt-4o ,  ')).toEqual(['gpt-4o', 'gpt-4.1-mini'])
    expect(toggleModelInText('gpt-4o', 'gpt-4.1-mini')).toBe('gpt-4o\ngpt-4.1-mini')
    expect(toggleModelInText('gpt-4o\ngpt-4.1-mini', 'gpt-4o')).toBe('gpt-4.1-mini')
  })

  it('builds initial values for create and edit flows without leaking masked placeholders', () => {
    const createValues = createInitialFormValues(undefined, 'video')
    expect(createValues).toMatchObject({
      kind: 'video',
      format: 'volcengine-ark',
      weight: '1',
      enabled: true,
      secret: '',
    })

    const maskedEdit = createInitialFormValues(llmConnection)
    expect(maskedEdit.baseUrl).toBe('')
    expect(maskedEdit.secret).toBe('')
    expect(maskedEdit.modelsText).toBe('gpt-4o\ngpt-4.1-mini')

    const rememberedEdit = createInitialFormValues(llmConnection, 'llm', 'https://api.openai.com/v1', false)
    expect(rememberedEdit.baseUrl).toBe('https://api.openai.com/v1')
    expect(rememberedEdit.enabled).toBe(false)
  })

  it('validates create and edit connection forms with field-level errors', () => {
    const empty = validateConnectionForm({
      kind: 'llm',
      upstream: '   ',
      format: '',
      baseUrl: '',
      secret: '',
      modelsText: '   ',
      weight: '0',
      enabled: true,
    }, { isEditing: false, hasSavedCredential: false })
    expect(empty).toEqual({
      ok: false,
      errors: {
        upstream: 'errorUpstreamRequired',
        format: 'errorFormatRequired',
        baseUrl: 'errorBaseUrlRequired',
        secret: 'errorSecretRequired',
        models: 'errorModelsRequired',
        weight: 'errorWeightInvalid',
      },
    })

    const maskedUrl = validateConnectionForm({
      kind: 'image',
      upstream: 'OpenAI',
      format: 'openai-images',
      baseUrl: 'https://••••',
      secret: 'sk-test',
      modelsText: 'image/openai/gpt-image-1',
      weight: '1',
      enabled: true,
    }, { isEditing: true, hasSavedCredential: true })
    expect(maskedUrl).toEqual({ ok: false, errors: { baseUrl: 'errorBaseUrlMasked' } })

    const insecureLlm = validateConnectionForm({
      kind: 'llm',
      upstream: 'Relay',
      format: 'openai-compatible',
      baseUrl: 'http://remote.example.test/v1',
      secret: 'sk-test',
      modelsText: 'gpt-4o',
      weight: '5',
      enabled: true,
    }, { isEditing: false, hasSavedCredential: false })
    expect(insecureLlm).toEqual({ ok: false, errors: { baseUrl: 'errorBaseUrlHttpsRequired' } })

    const localLlm = validateConnectionForm({
      kind: 'llm',
      upstream: 'Local Ollama',
      format: 'openai-compatible',
      baseUrl: 'http://127.0.0.1:11434/v1',
      secret: 'local-key',
      modelsText: 'llama3.2',
      weight: '10',
      enabled: true,
    }, { isEditing: false, hasSavedCredential: false })
    expect(localLlm).toEqual({
      ok: true,
      payload: {
        kind: 'llm',
        source: 'byok',
        upstream: 'Local Ollama',
        format: 'openai-compatible',
        baseUrl: 'http://127.0.0.1:11434/v1',
        models: ['llama3.2'],
        weight: 10,
        enabled: true,
        secret: 'local-key',
      },
    })

    const editKeepSecret = validateConnectionForm({
      id: imageConnection.id,
      kind: 'image',
      upstream: 'OpenAI Images',
      format: 'openai-images',
      baseUrl: 'https://api.openai.com/v1',
      secret: '',
      modelsText: 'image/openai/gpt-image-1',
      weight: '3',
      enabled: false,
    }, { isEditing: true, hasSavedCredential: true })
    expect(editKeepSecret).toEqual({
      ok: true,
      payload: {
        id: imageConnection.id,
        kind: 'image',
        source: 'byok',
        upstream: 'OpenAI Images',
        format: 'openai-images',
        baseUrl: 'https://api.openai.com/v1',
        models: ['image/openai/gpt-image-1'],
        weight: 3,
        enabled: false,
      },
    })
  })

  it('rejects URLs with credentials, query strings, fragments, and out-of-range weights', () => {
    for (const badUrl of [
      'ftp://api.example.test',
      'https://user:pass@api.example.test/v1',
      'https://api.example.test/v1?token=123',
      'https://api.example.test/v1#frag',
    ]) {
      const result = validateConnectionForm({
        kind: 'image',
        upstream: 'Test',
        format: 'openai-images',
        baseUrl: badUrl,
        secret: 'sk-1',
        modelsText: 'image/openai/gpt-image-1',
        weight: '1',
        enabled: true,
      }, { isEditing: false, hasSavedCredential: false })
      expect(result).toEqual({ ok: false, errors: { baseUrl: 'errorBaseUrlInvalid' } })
    }

    for (const badWeight of ['', '0', '-2', '1.5', '1001']) {
      const result = validateConnectionForm({
        kind: 'image',
        upstream: 'Test',
        format: 'openai-images',
        baseUrl: 'https://api.example.test/v1',
        secret: 'sk-1',
        modelsText: 'image/openai/gpt-image-1',
        weight: badWeight,
        enabled: true,
      }, { isEditing: false, hasSavedCredential: false })
      expect(result).toEqual({ ok: false, errors: { weight: 'errorWeightInvalid' } })
    }
  })

  it('aggregates registered generation models and BYOK LLM models and filters them', () => {
    const entries = buildCatalogEntries([videoModel, imageModel], [imageConnection, llmConnection])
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
    expect(mapUpsertErrorKey(new Error('network timeout'))).toBe('errorSubmitGeneric')
  })
})
