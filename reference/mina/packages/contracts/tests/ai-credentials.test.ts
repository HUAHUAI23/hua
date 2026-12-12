/** Verifies BYOK contracts reject invalid provider pairs and never require secret fields in reads. */
import { describe, expect, test } from 'bun:test'

import {
  AiCredentialSchema,
  CreateAiCredentialSchema,
  UpdateAiCapabilitySettingSchema,
} from '../src/modules/ai-credentials/credential.schemas'
import { PublicAiPlatformSettingsSchema } from '../src/modules/ai-credentials/platform.schemas'

describe('AI credential contracts', () => {
  test('accepts only supported capability and provider pairs', () => {
    expect(CreateAiCredentialSchema.parse({
      activate: true,
      allowedModels: ['gemini-2.5-flash-image'],
      apiKey: 'secret-key-value',
      capability: 'image',
      label: 'Google images',
      provider: 'google',
    }).provider).toBe('google')

    expect(CreateAiCredentialSchema.safeParse({
      activate: true,
      allowedModels: [],
      apiKey: 'secret-key-value',
      capability: 'llm',
      label: 'Invalid Google LLM',
      provider: 'google',
    }).success).toBe(false)

    expect(CreateAiCredentialSchema.safeParse({
      activate: false,
      allowedModels: [],
      apiKey: 'secret-key-value',
      capability: 'image',
      label: 'Too many aliases',
      modelAliases: Object.fromEntries(Array.from({ length: 33 }, (_, index) => [`model-${index}`, `alias-${index}`])),
      provider: 'volcengine',
    }).success).toBe(false)
  })

  test('connects an OpenAI-compatible endpoint without assigning account defaults', () => {
    expect(CreateAiCredentialSchema.safeParse({
      apiKey: 'secret-key-value',
      baseUrl: 'https://models.example.com/v1',
      capability: 'llm',
      label: 'Custom LLM',
      provider: 'openai_compatible',
      supportsStructuredOutputs: true,
    }).success).toBe(true)
  })

  test('credential read models contain only a masked preview', () => {
    const result = AiCredentialSchema.parse({
      id: 'credential-1',
      capability: 'llm',
      provider: 'openai_compatible',
      label: 'Custom LLM',
      state: 'active',
      keyPreview: '…1234',
      verificationStatus: 'verified',
      providerConfig: {
        capability: 'llm',
        provider: 'openai_compatible',
        baseUrl: 'https://models.example.com/v1',
        mainModel: 'model-main',
        supportsStructuredOutputs: true,
      },
      weight: 100,
      health: { state: 'healthy', failures: 0 },
      createdAt: '2026-09-04T00:00:00.000Z',
      updatedAt: '2026-09-04T00:00:00.000Z',
    })

    expect(result).not.toHaveProperty('apiKey')
    expect(result).not.toHaveProperty('credentialVersionId')
  })

  test('a capability chooses a pool, not one credential, under an optimistic revision', () => {
    // "user" means every usable connection of the capability; no credential id is involved.
    expect(UpdateAiCapabilitySettingSchema.parse({ source: 'user', expectedRevision: 3 }))
      .toEqual({ source: 'user', expectedRevision: 3 })
    expect(UpdateAiCapabilitySettingSchema.parse({ source: 'user', expectedRevision: 3, weights: { 'credential-1': 60, 'credential-2': 0 } }))
      .toEqual({ source: 'user', expectedRevision: 3, weights: { 'credential-1': 60, 'credential-2': 0 } })
    expect(UpdateAiCapabilitySettingSchema.parse({ source: 'system', expectedRevision: 0 }))
      .toEqual({ source: 'system', expectedRevision: 0 })
    expect(UpdateAiCapabilitySettingSchema.safeParse({ source: 'user' }).success).toBe(false)
    expect(UpdateAiCapabilitySettingSchema.safeParse({ source: 'user', expectedRevision: 0, weights: { 'credential-1': 1001 } }).success).toBe(false)
  })

  test('publishes explicit BYOK and credit-billing feature flags', () => {
    expect(PublicAiPlatformSettingsSchema.parse({
      byokEnabled: true,
      systemCredentialsEnabled: false,
      creditBillingEnabled: false,
      revision: 2,
      source: 'database',
    })).toMatchObject({ byokEnabled: true, creditBillingEnabled: false })
  })
})
