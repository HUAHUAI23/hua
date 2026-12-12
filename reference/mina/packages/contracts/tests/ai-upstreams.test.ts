/** The upstreams (渠道) a media connection can belong to, and what each asks of its address. */
import { describe, expect, test } from 'bun:test'

import { CreateAiCredentialBundleSchema, CreateAiCredentialSchema } from '../src/modules/ai-credentials/credential.schemas'
import {
  AI_UPSTREAM_DEFINITIONS,
  apiFormatOf,
  bundleMemberAliases,
  bundleMemberModels,
  bundleMemberServing,
  bundleMembers,
  bundleUpstreams,
  isBundleUpstream,
  pickableUpstreams,
  officialUpstream,
  upstreamAddressIssue,
  upstreamAddressRule,
  upstreamAllowsCustomPaths,
  upstreamBaseUrl,
  upstreamModelAliases,
  upstreamServes,
  upstreamsFor,
} from '../src/schemas/ai-upstreams'

const volcengine = { activate: false, allowedModels: [], modelAliases: {}, apiKey: 'secret-key-value', capability: 'video', label: 'Seedance', provider: 'volcengine' } as const

describe('AI upstreams', () => {
  test('lists the vendor first, named relays next and any compatible address last', () => {
    expect(upstreamsFor('volcengine')).toEqual(['volcengine', 'mogu', 'custom'])
    expect(upstreamsFor('openai')).toEqual(['openai', 'mogu', 'custom'])
    expect(upstreamsFor('google')).toEqual(['google', 'custom'])
    expect(officialUpstream('google')).toBe('google')
  })

  test('a relay speaks a format per model family and serves only the families it lists', () => {
    expect(apiFormatOf('mogu', 'volcengine')).toBe('mogu-volcengine')
    expect(apiFormatOf('mogu', 'openai')).toBe('mogu-openai')
    expect(apiFormatOf('mogu', 'google')).toBeUndefined()
    expect(upstreamServes('mogu', 'volcengine', 'doubao-seedance-2-0-260128')).toBe(true)
    expect(upstreamServes('mogu', 'volcengine', 'doubao-seedance-2-0-mini-260615')).toBe(true)
    expect(upstreamServes('mogu', 'volcengine', 'doubao-seedance-2-5-flash-261115')).toBe(true)
    // 蘑菇云 offers Seedream 5.0 Pro, not the retired 5.0/4.5 image adapters.
    expect(upstreamServes('mogu', 'volcengine', 'doubao-seedream-5-0-pro-260628')).toBe(true)
    expect(upstreamServes('mogu', 'volcengine', 'doubao-seedream-5-0-260128')).toBe(false)
    expect(upstreamServes('mogu', 'volcengine', 'doubao-seedream-4-5-251128')).toBe(false)
    expect(upstreamServes('mogu', 'google', 'veo-3.1-generate-preview')).toBe(false)
    expect(upstreamServes('mogu', 'openai', 'gpt-image-2.6-flare')).toBe(true)
    expect(upstreamServes('mogu', 'openai', 'gpt-image-2.6-sunburst')).toBe(true)
  })

  test('the vendor has a fixed address; other relays must name theirs', () => {
    expect(upstreamAddressIssue('volcengine', 'volcengine', 'https://relay.example')).toBe('not_allowed')
    expect(upstreamAddressIssue('volcengine', 'volcengine', '')).toBeUndefined()
    expect(upstreamAddressIssue('custom', 'volcengine', '')).toBe('required')
    expect(upstreamBaseUrl('volcengine', 'volcengine')).toBe('https://ark.cn-beijing.volces.com/api/v3')
    expect(upstreamBaseUrl('custom', 'volcengine', 'https://relay.example/api/v3/')).toBe('https://relay.example/api/v3')
  })

  test('蘑菇云 serves each group of models at its own known address, which a connection may override', () => {
    expect(upstreamAddressRule('mogu', 'volcengine')).toBe('sites')
    expect(upstreamAddressIssue('mogu', 'volcengine', '')).toBeUndefined()
    expect(upstreamAllowsCustomPaths('mogu', 'volcengine')).toBe(false)
    expect(upstreamBaseUrl('mogu', 'volcengine', undefined, 'doubao-seedream-5-0-pro-260628')).toBe('https://751855.wengaocloud.com/volcengine/v3')
    expect(upstreamBaseUrl('mogu', 'volcengine', undefined, 'doubao-seedance-2-0-260128')).toBe('https://751855.wengaocloud.com/v1')
    expect(upstreamBaseUrl('mogu', 'volcengine', undefined, 'doubao-seedance-2-0-mini-260615')).toBe('https://751855.wengaocloud.com/v1')
    expect(upstreamBaseUrl('mogu', 'volcengine', undefined, 'doubao-seedance-2-5-flash-261115')).toBe('https://751855.wengaocloud.com/v1')
    expect(upstreamBaseUrl('mogu', 'openai', undefined, 'gpt-image-2')).toBeUndefined()
    expect(upstreamBaseUrl('mogu', 'openai', undefined, 'gpt-image-2.5-flare')).toBe('https://751855.wengaocloud.com/v1')
    expect(upstreamBaseUrl('mogu', 'openai', undefined, 'gpt-image-2.6-flare')).toBe('https://751855.wengaocloud.com/v1')
    expect(upstreamBaseUrl('mogu', 'volcengine', undefined, 'doubao-seedance-2-0-260128', { video: 'https://gateway.example/api/v3/' })).toBe('https://gateway.example/api/v3')
    expect(upstreamModelAliases('mogu', 'volcengine')).toEqual({})
    expect(upstreamModelAliases('mogu', 'openai')).toEqual({ 'gpt-image-2.5-flare': 'gpt-image-2.5-flare-economy', 'gpt-image-2.5-sunburst': 'gpt-image-2.5-sunburst-economy' })
  })

  test('a personal connection defaults to the vendor and is checked against its upstream', () => {
    expect(CreateAiCredentialSchema.parse(volcengine)).toMatchObject({ upstream: 'volcengine' })
    expect(CreateAiCredentialSchema.safeParse({ ...volcengine, baseUrl: 'https://relay.example/api/v3' }).success).toBe(false)
    expect(CreateAiCredentialSchema.safeParse({ ...volcengine, upstream: 'custom' }).success).toBe(false)
    expect(CreateAiCredentialSchema.parse({ ...volcengine, upstream: 'custom', baseUrl: 'https://relay.example/api/v3' }).upstream).toBe('custom')
    expect(CreateAiCredentialSchema.safeParse({ ...volcengine, upstream: 'custom', baseUrl: 'https://relay.example', endpoints: { videoCreate: '/v1/videos/generations' } }).success).toBe(false)
    expect(CreateAiCredentialSchema.safeParse({ ...volcengine, upstream: 'custom', baseUrl: 'https://relay.example',
      endpoints: { videoCreate: '/v1/videos/generations', videoQuery: '/v1/videos/generations/{id}' } }).success).toBe(true)
    // 蘑菇云 needs only a key; its addresses are known, and only its own sites can be overridden.
    expect(CreateAiCredentialSchema.safeParse({ ...volcengine, upstream: 'mogu' }).success).toBe(true)
    expect(CreateAiCredentialSchema.safeParse({ ...volcengine, upstream: 'mogu', baseUrl: 'https://mogu.example' }).success).toBe(false)
    expect(CreateAiCredentialSchema.safeParse({ ...volcengine, upstream: 'mogu', siteUrls: { video: 'https://gateway.example/api/v3' } }).success).toBe(true)
    expect(CreateAiCredentialSchema.safeParse({ ...volcengine, upstream: 'mogu', siteUrls: { audio: 'https://gateway.example' } }).success).toBe(false)
    // Google has no named relay yet.
    expect(CreateAiCredentialSchema.safeParse({ ...volcengine, provider: 'google', upstream: 'mogu' }).success).toBe(false)
  })

  test('an all-in-one relay is its own entry: one key opens a connection per use and family', () => {
    expect(bundleUpstreams()).toEqual(['mogu'])
    expect(isBundleUpstream('mogu')).toBe(true)
    expect(isBundleUpstream('custom')).toBe(false)
    // A provider's own channel list offers only its API and compatible relays.
    expect(pickableUpstreams('volcengine')).toEqual(['volcengine', 'custom'])
    expect(pickableUpstreams('openai')).toEqual(['openai', 'custom'])
    expect(bundleMembers('mogu', ['image', 'video', 'llm']).map(member => `${member.use}:${member.family}/${member.capability}`))
      .toEqual(['image:volcengine/image', 'image:openai/image', 'video:volcengine/video', 'llm:llm/llm'])
    expect(bundleMembers('mogu', ['video'])).toHaveLength(1)
    // 蘑菇云 has no Seedance 1.5 Pro: its connections never take that model.
    expect(bundleMemberModels('mogu', bundleMembers('mogu', ['video'])[0]!)).toEqual([
      'doubao-seedance-2-0-260128',
      'doubao-seedance-2-0-fast-260128',
      'doubao-seedance-2-5-260628',
      'doubao-seedance-2-0-mini-260615',
      'doubao-seedance-2-5-flash-261115',
    ])
    expect(upstreamServes('mogu', 'volcengine', 'doubao-seedance-1-5-pro-251215')).toBe(false)
    expect(upstreamServes('volcengine', 'volcengine', 'doubao-seedance-1-5-pro-251215')).toBe(true)
    const [seedream, gpt] = bundleMembers('mogu', ['image'])
    expect(bundleMemberModels('mogu', seedream!)).toContain('doubao-seedream-5-0-pro-260628')
    expect(bundleMemberModels('mogu', seedream!).some(model => model.includes('seedance'))).toBe(false)
    expect(bundleMemberAliases('mogu', seedream!)).toEqual({})
    expect(bundleMemberModels('mogu', gpt!)).not.toContain('gpt-image-2')
    // A platform channel is told apart by the models it serves.
    expect(bundleMemberServing('mogu', 'volcengine', ['doubao-seedance-2-0-260128'])?.use).toBe('video')
    expect(bundleMemberServing('mogu', 'volcengine', ['doubao-seedream-5-0-260128'])?.use).toBe('image')
    expect(bundleMemberServing('mogu', 'llm', [])?.use).toBe('llm')
  })

  test('a bundle takes one key for all its uses; the language model may be left to the relay’s default', () => {
    const base = { upstream: 'mogu', uses: ['image', 'video'] } as const
    expect(CreateAiCredentialBundleSchema.safeParse(base).success).toBe(false)
    expect(CreateAiCredentialBundleSchema.safeParse({ ...base, apiKey: 'secret-key-value' }).success).toBe(true)
    // Keys per use are gone: another key is another bundle.
    expect(CreateAiCredentialBundleSchema.safeParse({ ...base, keys: { image: 'image-key-value', video: 'video-key-value' } }).success).toBe(false)
    expect(CreateAiCredentialBundleSchema.safeParse({ ...base, upstream: 'custom', apiKey: 'secret-key-value' }).success).toBe(false)
    expect(CreateAiCredentialBundleSchema.safeParse({ ...base, uses: ['llm'], apiKey: 'secret-key-value' }).success).toBe(true)
    expect(CreateAiCredentialBundleSchema.safeParse({ ...base, uses: ['llm'], apiKey: 'secret-key-value', llm: { mainModel: 'gpt-5.5' } }).success).toBe(true)
    expect(AI_UPSTREAM_DEFINITIONS.mogu.llmDefaultModel).toBe('deepseek-flash')
  })
})
