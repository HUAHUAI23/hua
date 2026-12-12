import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { getRequestClientContext, normalizeClientIp } from './request-client'

const appFor = (trust: boolean, hops = 1) => new Hono().get('/', (c) => {
  c.set('trustProxyHeaders', trust)
  c.set('trustedProxyHops', hops)
  return c.json(getRequestClientContext(c))
})
const env = { requestIP: () => ({ address: '203.0.113.20', family: 'IPv4', port: 1234 }) }

describe('client IP used for authentication rate limits', () => {
  test('reads Bun connection IP without trusting attacker-supplied headers', async () => {
    const response = await appFor(false).request('/', { headers: {
      'X-Forwarded-For': '198.51.100.1', 'CF-Connecting-IP': '198.51.100.2', 'X-Real-IP': '198.51.100.3',
    } }, env)
    expect(await response.json()).toEqual({ ipAddress: '203.0.113.20' })
  })

  test('one trusted proxy selects the rightmost XFF entry, not an attacker prefix or CF header', async () => {
    const response = await appFor(true).request('/', { headers: {
      'X-Forwarded-For': '198.51.100.1, 203.0.113.50', 'CF-Connecting-IP': '198.51.100.2',
    } }, env)
    expect(await response.json()).toMatchObject({ ipAddress: '203.0.113.50' })
  })

  test('multiple proxy hops and malformed/short XFF chains are handled conservatively', async () => {
    const app = appFor(true, 2)
    const good = await app.request('/', { headers: { 'X-Forwarded-For': '198.51.100.1, 203.0.113.50, 10.0.0.1' } }, env)
    expect(await good.json()).toMatchObject({ ipAddress: '203.0.113.50' })
    for (const header of ['spoof', '198.51.100.1', 'garbage, 10.0.0.1']) {
      const response = await app.request('/', { headers: { 'X-Forwarded-For': header } }, env)
      expect(await response.json()).toMatchObject({ ipAddress: '203.0.113.20' })
    }
  })

  test('equivalent IPv6 forms and IPv4-mapped addresses share one identity', () => {
    expect(normalizeClientIp('::ffff:203.0.113.1')).toBe('203.0.113.1')
    expect(normalizeClientIp('::FFFF:cb00:7101')).toBe('203.0.113.1')
    expect(normalizeClientIp('2001:0DB8:0000:0000:0000:0000:0000:0001')).toBe('2001:db8::1')
    expect(normalizeClientIp('not-an-ip')).toBeUndefined()
    expect(normalizeClientIp('fe80::1%eth0')).toBeUndefined()
  })
})
