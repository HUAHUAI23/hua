import { describe, expect, test } from 'bun:test'

import type { ResolvedUserCredential } from '../../ai-credentials/credential-resolver'
import type { PlatformChannel } from '../../ai-routing/platform-channel-directory'
import { accountConnection, clientOptions, platformConnection } from './connection'

const SEEDREAM = 'doubao-seedream-5-0-pro-260628'
const SEEDANCE = 'doubao-seedance-2-0-260128'

type Config = Partial<{ upstream: 'volcengine' | 'mogu' | 'custom'; baseUrl: string; siteUrls: Record<string, string>; endpoints: Record<string, string> }>
const credential = (config: Config = {}): ResolvedUserCredential => ({
  source: 'user',
  billingMode: 'byok',
  accountId: 'account',
  credentialId: 'credential',
  credentialVersionId: 'version',
  capability: 'image',
  provider: 'volcengine',
  apiKey: 'key',
  ...(config.baseUrl ? { baseUrl: config.baseUrl } : {}),
  providerConfig: { provider: 'volcengine', capability: 'image', allowedModels: [], modelAliases: { m: 'relay-m' }, ...config },
})

const channel = (input: Partial<PlatformChannel> = {}): PlatformChannel => ({
  id: 'channel', provider: 'volcengine', name: 'channel', baseUrl: '', siteUrls: {}, apiKey: 'platform-key', models: [], modelAliases: {}, endpoints: {},
  weight: 100, enabled: true, position: 0, origin: 'database', ...input,
})

describe('upstream connections', () => {
  test('the vendor’s own connection goes to its official address over plain fetch', () => {
    const connection = accountConnection(credential(), SEEDREAM)!
    expect(connection).toMatchObject({ upstream: 'volcengine', format: 'volcengine-ark', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', apiKey: 'key', modelAliases: { m: 'relay-m' } })
    expect(connection.transport).toBeUndefined()
  })

  test('pins DNS for an address a person typed, so it cannot be re-pointed between check and connect', () => {
    const endpoints = { imageGeneration: '/volcengine/v3/images/generations' }
    const connection = accountConnection(credential({ upstream: 'custom', baseUrl: 'https://relay.example/api/v3/', endpoints }), SEEDREAM)!
    expect(connection.baseUrl).toBe('https://relay.example/api/v3')
    expect(connection.endpoints).toEqual(endpoints)
    expect(connection.transport).toBeDefined()
    // Shared safely: the transport re-resolves per request.
    expect(accountConnection(credential({ upstream: 'custom', baseUrl: 'https://other.example' }), SEEDREAM)!.transport).toBe(connection.transport!)
  })

  test('蘑菇云 sends each model to its own site, at the relay’s address unless the connection changed it', () => {
    const mogu = credential({ upstream: 'mogu', siteUrls: { video: 'https://gateway.example/api/v3' } })
    const image = accountConnection(mogu, SEEDREAM)!
    expect(image.baseUrl).toBe('https://751855.wengaocloud.com/volcengine/v3')
    // The relay's own address is ours; only the address a person typed is pinned.
    expect(image.transport).toBeUndefined()
    const video = accountConnection(mogu, SEEDANCE)!
    expect(video.baseUrl).toBe('https://gateway.example/api/v3')
    expect(video.transport).toBeDefined()
    expect(platformConnection(channel({ upstream: 'mogu' }), SEEDANCE)!.baseUrl).toBe('https://751855.wengaocloud.com/v1')
  })

  test('reads a connection saved before upstreams as the vendor’s, or as a compatible relay when it named an address', () => {
    expect(platformConnection(channel(), SEEDREAM)).toMatchObject({ upstream: 'volcengine', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' })
    expect(platformConnection(channel({ baseUrl: 'https://relay.example/api/v3' }), SEEDREAM)).toMatchObject({ upstream: 'custom', baseUrl: 'https://relay.example/api/v3' })
  })

  test('a relay without a known address has no connection until it names one', () => {
    expect(platformConnection(channel({ upstream: 'custom' }), SEEDREAM)).toBeUndefined()
    expect(platformConnection(channel({ upstream: 'custom', baseUrl: 'https://relay.example' }), SEEDREAM)).toMatchObject({ upstream: 'custom', baseUrl: 'https://relay.example' })
  })

  test('carries the administrator timeout to the client', () => {
    expect(clientOptions(platformConnection(channel(), SEEDREAM, 300_000)!)).toMatchObject({ apiKey: 'platform-key', timeoutMs: 300_000 })
    expect(clientOptions(platformConnection(channel(), SEEDREAM)!)).not.toHaveProperty('timeoutMs')
  })
})
