/** Covers custom LLM endpoint protocol, port, DNS, IPv4, and IPv6 policy. */
import { describe, expect, test } from 'bun:test'

import { isPublicCredentialAddress, resolveCredentialEndpoint } from './credential-endpoint'

describe('credential endpoint policy', () => {
  test('accepts an HTTPS hostname only when every address is public', async () => {
    const result = await resolveCredentialEndpoint('https://models.example.com/v1', async () => [
      { address: '8.8.8.8', family: 4 },
      { address: '2606:4700:4700::1111', family: 6 },
    ])
    expect(result.url.hostname).toBe('models.example.com')

    await expect(resolveCredentialEndpoint('https://models.example.com/v1', async () => [
      { address: '8.8.8.8', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ])).rejects.toMatchObject({ code: 'AI_CREDENTIAL_ENDPOINT_REJECTED' })
  })

  test('rejects unsafe protocols, ports, credentials and localhost', async () => {
    const resolver = async () => [{ address: '8.8.8.8', family: 4 }]
    for (const url of [
      'http://models.example.com',
      'https://models.example.com:8443',
      'https://user:pass@models.example.com',
      'https://models.example.com/v1?api_key=secret',
      'https://localhost/v1',
    ]) await expect(resolveCredentialEndpoint(url, resolver)).rejects.toMatchObject({
      code: 'AI_CREDENTIAL_ENDPOINT_REJECTED',
    })
  })

  test.each([
    ['not a URL', 'invalid'],
    ['http://models.example.com/v1', 'https'],
    ['https://models.example.com:8443/v1', 'port'],
    ['https://models.example.com/v1?key=secret', 'credentials'],
    ['https://127.0.0.1/v1', 'private'],
  ] as const)('explains a rejected endpoint without including the submitted URL: %s', async (url, reason) => {
    await expect(resolveCredentialEndpoint(url)).rejects.toMatchObject({ code: 'AI_CREDENTIAL_ENDPOINT_REJECTED', params: { reason }, messageKey: `api_error_ai_endpoint_${reason}` })
  })
  test('DNS resolution failures have a distinct actionable reason', async () => {
    await expect(resolveCredentialEndpoint('https://missing.example/v1', async () => [])).rejects.toMatchObject({ params: { reason: 'dns' } })
  })

  test('classifies special-use addresses and IPv4-mapped IPv6', () => {
    for (const address of [
      '10.0.0.1',
      '127.0.0.1',
      '169.254.1.1',
      '192.168.1.1',
      '::1',
      '::127.0.0.1',
      '64:ff9b::a00:1',
      '2002:0a00:0001::',
      '2001:db8::1',
      '3fff::1',
      '4000::1',
      'fc00::1',
      'fe80::1',
      '::ffff:127.0.0.1',
    ]) {
      expect(isPublicCredentialAddress(address)).toBe(false)
    }
    expect(isPublicCredentialAddress('8.8.8.8')).toBe(true)
    expect(isPublicCredentialAddress('2606:4700:4700::1111')).toBe(true)
  })

  test('normalizes IPv6 literals and maps resolver failures to a stable rejection', async () => {
    let resolverCalled = false
    const endpoint = await resolveCredentialEndpoint('https://[2606:4700:4700::1111]/v1', async () => {
      resolverCalled = true
      return []
    })
    expect(endpoint.addresses).toEqual([{ address: '2606:4700:4700::1111', family: 6 }])
    expect(resolverCalled).toBe(false)

    await expect(resolveCredentialEndpoint('https://[::1]/v1'))
      .rejects.toMatchObject({ code: 'AI_CREDENTIAL_ENDPOINT_REJECTED' })
    await expect(resolveCredentialEndpoint('https://missing.example/v1', async () => {
      throw new Error('DNS lookup details')
    })).rejects.toMatchObject({ code: 'AI_CREDENTIAL_ENDPOINT_REJECTED' })
  })
})
