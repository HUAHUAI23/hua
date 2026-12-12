import { describe, expect, test } from 'bun:test'

import { credentialServes } from './credential-resolver'

describe('credentialServes', () => {
  const mogu = (capability: 'image' | 'video') => ({
    provider: 'volcengine' as const,
    providerConfig: { provider: 'volcengine' as const, capability, upstream: 'mogu' as const, allowedModels: [], modelAliases: {} },
  })

  test('a relay connection allowing every model serves only the models its upstream has', () => {
    expect(credentialServes(mogu('image'), 'volcengine', 'doubao-seedream-5-0-pro-260628')).toBe(true)
    expect(credentialServes(mogu('image'), 'volcengine', 'doubao-seedream-5-0-260128')).toBe(false)
    expect(credentialServes(mogu('image'), 'volcengine', 'doubao-seedream-4-5-251128')).toBe(false)
    expect(credentialServes(mogu('video'), 'volcengine', 'doubao-seedance-1-5-pro-251215')).toBe(false)
    expect(credentialServes(mogu('video'), 'volcengine')).toBe(true)
  })

  test('the vendor\'s own connection serves every model of its family', () => {
    const official = { provider: 'volcengine' as const, providerConfig: { ...mogu('image').providerConfig, upstream: 'volcengine' as const } }
    expect(credentialServes(official, 'volcengine', 'doubao-seedream-5-0-pro-260628')).toBe(true)
    expect(credentialServes(official, 'google', 'doubao-seedream-5-0-pro-260628')).toBe(false)
  })
})
