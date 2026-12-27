import { expect, it } from 'bun:test'
import { Hono } from 'hono'
import { clientIpResolver, parseTrustedProxies, resolveClientIp } from './client-ip.ts'

const trusted = parseTrustedProxies('10.0.0.0/8, 2001:db8:ff::/48')!

it.each([
  ['a direct client that forges the header', '203.0.113.7', '1.2.3.4', '203.0.113.7'],
  ['one proxy', '10.0.0.1', '198.51.100.4', '198.51.100.4'],
  ['a client that forges entries before a proxy appends to them', '10.0.0.1', '1.2.3.4, 198.51.100.4', '198.51.100.4'],
  ['a chain of proxies', '10.0.0.1', '1.2.3.4, 198.51.100.4, 10.0.0.2', '198.51.100.4'],
  ['only proxies', '10.0.0.1', '10.0.0.3, 10.0.0.2', '10.0.0.3'],
  ['a proxy that reports nothing', '10.0.0.1', undefined, '10.0.0.1'],
  ['an empty header', '10.0.0.1', '', '10.0.0.1'],
  ['an unreadable last entry', '10.0.0.1', '1.2.3.4, unknown', '10.0.0.1'],
  ['an unreadable entry behind a proxy', '10.0.0.1', '1.2.3.4, unknown, 10.0.0.2', '10.0.0.2'],
  ['an IPv4-mapped proxy', '::ffff:10.0.0.1', '::ffff:198.51.100.4', '198.51.100.4'],
  ['an IPv6 proxy and client', '2001:db8:ff::1', '2001:DB8::0001', '2001:db8::1'],
])('resolves the client of %s', (_name, remote, header, client) => {
  expect(resolveClientIp(remote, header, trusted)).toBe(client)
})

it('ignores the header without trusted proxies or a connection address', () => {
  expect(resolveClientIp('10.0.0.1', '198.51.100.4', parseTrustedProxies('')!)).toBe('10.0.0.1')
  expect(resolveClientIp(undefined, '198.51.100.4', trusted)).toBeUndefined()
})

it.each([
  ['127.0.0.1', '198.51.100.4'],
  ['10.0.0.0/8', '127.0.0.1'],
])('reads the connection address of Bun with %s trusted', async (proxies, client) => {
  const app = new Hono()
  const resolve = clientIpResolver(parseTrustedProxies(proxies)!)
  app.get('/', context => context.text(resolve(context) ?? ''))
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: app.fetch })
  try {
    const response = await fetch(server.url, { headers: { 'X-Forwarded-For': '198.51.100.4' } })
    expect(await response.text()).toBe(client)
  } finally {
    await server.stop(true)
  }
})
