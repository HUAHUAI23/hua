import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, test } from 'bun:test'

import { createPublicDnsResolver, decodeDnsAnswer, isDnsResolutionError, PublicDnsUnavailableError, type PlainDnsQuery } from './public-dns-fallback'
import {
  FetchRemoteMediaFetcher,
  RemoteMediaUnreachableError,
  requestPinnedMedia,
  type PinnedMediaRequest,
} from './remote-media-fetcher'

const PUBLIC = { address: '104.21.79.209', family: 4 as const }
const dnsFailure = (host: string) => Object.assign(new TypeError(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' })
const png = new Uint8Array([137, 80, 78, 71])

const failingDns = (host: string): typeof fetch => (async () => { throw dnsFailure(host) }) as unknown as typeof fetch

describe('FetchRemoteMediaFetcher', () => {
  test('fetches a result whose host the system resolver cannot name through public DNS', async () => {
    const pinned: Array<{ url: string; addresses: unknown }> = []
    const fetcher = new FetchRemoteMediaFetcher({
      fetch: failingDns('www.relay.test'),
      resolvePublicDns: async (hostname) => hostname === 'www.relay.test' ? [PUBLIC] : [],
      requestPinned: async (url, addresses) => {
        pinned.push({ url: url.toString(), addresses })
        return { status: 200, contentType: 'image/png', body: png }
      },
    })

    const result = await fetcher.fetch({ url: 'https://www.relay.test/v1/images/proxy/abc', maxBytes: 1024, timeoutMs: 5_000 })

    expect(result).toEqual({ body: png, byteSize: 4, contentType: 'image/png' })
    expect(pinned).toEqual([{ url: 'https://www.relay.test/v1/images/proxy/abc', addresses: [PUBLIC] }])
  })

  test('reports the host when public DNS has no address either', async () => {
    const fetcher = new FetchRemoteMediaFetcher({
      fetch: failingDns('www.relay.test'),
      resolvePublicDns: async () => { throw new Error('no answer') },
      requestPinned: async () => { throw new Error('must not dial') },
    })

    const error = await fetcher.fetch({ url: 'https://www.relay.test/a.png', maxBytes: 1024, timeoutMs: 5_000 }).catch(e => e)

    expect(error).toBeInstanceOf(RemoteMediaUnreachableError)
    expect(error).toMatchObject({ code: 'REMOTE_MEDIA_UNREACHABLE', host: 'www.relay.test' })
    expect(error.message).toContain('getaddrinfo ENOTFOUND www.relay.test')
  })

  test('says what each public resolver did, beside the system resolver failure', async () => {
    const fetcher = new FetchRemoteMediaFetcher({
      fetch: failingDns('www.relay.test'),
      resolvePublicDns: async (hostname) => {
        throw new PublicDnsUnavailableError(hostname, [
          { source: 'DoH 223.5.5.5 A', reason: 'gave no answer within 5000ms' },
          { source: 'DNS 223.5.5.5 A', reason: 'failed (ECONNREFUSED) after 3ms' },
        ])
      },
      requestPinned: async () => { throw new Error('must not dial') },
    })

    const error = await fetcher.fetch({ url: 'https://www.relay.test/a.png', maxBytes: 1024, timeoutMs: 5_000 }).catch(e => e)

    expect(error.message).toBe('getaddrinfo ENOTFOUND www.relay.test; public DNS has no public address for www.relay.test: '
      + 'DoH 223.5.5.5 A gave no answer within 5000ms; DNS 223.5.5.5 A failed (ECONNREFUSED) after 3ms.')
  })

  test('leaves failures other than a missing name to the caller', async () => {
    let asked = false
    const fetcher = new FetchRemoteMediaFetcher({
      fetch: (async () => new Response('gone', { status: 404 })) as unknown as typeof fetch,
      resolvePublicDns: async () => { asked = true; return [PUBLIC] },
    })

    await expect(fetcher.fetch({ url: 'https://www.relay.test/a.png', maxBytes: 1024, timeoutMs: 5_000 }))
      .rejects.toThrow('Remote media fetch failed with HTTP 404.')
    expect(asked).toBe(false)
  })

  test('follows a redirect from the fallback path, trying the system resolver again first', async () => {
    const direct: string[] = []
    const fetcher = new FetchRemoteMediaFetcher({
      fetch: (async (url: string) => {
        direct.push(url)
        if (url.startsWith('https://www.relay.test/')) throw dnsFailure('www.relay.test')
        return new Response(png, { headers: { 'content-type': 'image/png' } })
      }) as unknown as typeof fetch,
      resolvePublicDns: async () => [PUBLIC],
      requestPinned: async () => ({ status: 302, location: 'https://cdn.test/final.png', body: new Uint8Array() }),
    })

    const result = await fetcher.fetch({ url: 'https://www.relay.test/a.png', maxBytes: 1024, timeoutMs: 5_000 })

    expect(result.byteSize).toBe(4)
    expect(direct).toEqual(['https://www.relay.test/a.png', 'https://cdn.test/final.png'])
  })

  test('stops a redirect loop on the fallback path', async () => {
    const requestPinned: PinnedMediaRequest = async () => ({ status: 302, location: '/again', body: new Uint8Array() })
    const fetcher = new FetchRemoteMediaFetcher({
      fetch: failingDns('www.relay.test'),
      resolvePublicDns: async () => [PUBLIC],
      requestPinned,
    })

    await expect(fetcher.fetch({ url: 'https://www.relay.test/a.png', maxBytes: 1024, timeoutMs: 5_000 }))
      .rejects.toThrow('Remote media redirected too many times.')
  })
})

describe('requestPinnedMedia', () => {
  test('dials the given address for the URL host and bounds the body', async () => {
    const hosts: string[] = []
    const server = createServer((request, response) => {
      hosts.push(request.headers.host ?? '')
      if (request.url === '/big') { response.end(Buffer.alloc(64)); return }
      if (request.url === '/moved') { response.writeHead(301, { location: '/a.png' }).end(); return }
      response.writeHead(200, { 'content-type': 'image/png' }).end(Buffer.from(png))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    const local = [{ address: '127.0.0.1', family: 4 as const }]
    const signal = new AbortController().signal
    try {
      const ok = await requestPinnedMedia(new URL(`http://media.unresolvable.test:${port}/a.png`), local, 1024, signal)
      expect(ok).toEqual({ status: 200, contentType: 'image/png', body: png })
      expect(hosts[0]).toBe(`media.unresolvable.test:${port}`)

      const moved = await requestPinnedMedia(new URL(`http://media.unresolvable.test:${port}/moved`), local, 1024, signal)
      expect(moved).toMatchObject({ status: 301, location: '/a.png' })

      await expect(requestPinnedMedia(new URL(`http://media.unresolvable.test:${port}/big`), local, 16, signal))
        .rejects.toThrow('Remote media exceeds the maximum allowed size.')
    } finally {
      server.close()
    }
  })
})

describe('createPublicDnsResolver', () => {
  const answer = (status: number, answers: Array<{ type: number; data: string }>) =>
    new Response(JSON.stringify({ Status: status, Answer: answers }), { headers: { 'content-type': 'application/dns-json' } })
  const noPlainDns = { dnsServers: [] }

  test('takes the A records behind a CNAME and ignores services that answer private addresses', async () => {
    const asked: string[] = []
    const resolve = createPublicDnsResolver({
      ...noPlainDns,
      services: ['https://filtered.test/resolve', 'https://public.test/resolve'],
      fetch: (async (url: string) => {
        asked.push(url)
        if (url.startsWith('https://filtered.test/')) return answer(0, [{ type: 1, data: '127.0.0.1' }])
        return answer(0, [
          { type: 5, data: 'cf.example.' },
          { type: 1, data: '172.64.52.32' },
          { type: 1, data: '108.162.198.229' },
          { type: 1, data: '172.64.52.32' },
        ])
      }) as unknown as typeof fetch,
    })

    expect(await resolve('www.relay.test')).toEqual([
      { address: '172.64.52.32', family: 4 },
      { address: '108.162.198.229', family: 4 },
    ])
    expect(asked).toContain('https://public.test/resolve?name=www.relay.test&type=1')
  })

  test('asks for AAAA only when no service has an A record', async () => {
    const resolve = createPublicDnsResolver({
      ...noPlainDns,
      services: ['https://public.test/resolve'],
      fetch: (async (url: string) => url.endsWith('type=1')
        ? answer(0, [])
        : answer(0, [{ type: 28, data: '2606:4700::6810:4fd1' }])) as unknown as typeof fetch,
    })

    expect(await resolve('v6.relay.test')).toEqual([{ address: '2606:4700::6810:4fd1', family: 6 }])
  })

  test('fails when no service names the host, saying what each one answered', async () => {
    const resolve = createPublicDnsResolver({
      ...noPlainDns,
      services: ['https://public.test/resolve'],
      fetch: (async () => answer(3, [])) as unknown as typeof fetch,
    })

    const error = await resolve('gone.relay.test').catch(e => e)
    expect(error).toBeInstanceOf(PublicDnsUnavailableError)
    expect(error.message).toBe('public DNS has no public address for gone.relay.test: '
      + 'DoH public.test A answered NXDOMAIN; DoH public.test AAAA answered NXDOMAIN.')
  })

  test('asks plain DNS when no DoH service can be reached, and names each failure', async () => {
    const asked: string[] = []
    const queryDns: PlainDnsQuery = async (server, hostname, family) => {
      asked.push(`${server} ${hostname} ${family}`)
      if (server === '192.0.2.53') throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
      return ['172.64.52.32']
    }
    const resolve = createPublicDnsResolver({
      services: ['https://blocked.test/resolve', 'https://forbidden.test/resolve'],
      fetch: (async (url: string) => {
        if (url.startsWith('https://forbidden.test/')) return new Response('no', { status: 403 })
        throw Object.assign(new TypeError('fetch failed'), { code: 'ConnectionRefused' })
      }) as unknown as typeof fetch,
      dnsServers: ['192.0.2.53', '198.51.100.53'],
      queryDns,
    })

    expect(await resolve('www.relay.test')).toEqual([{ address: '172.64.52.32', family: 4 }])
    expect(asked).toEqual(['192.0.2.53 www.relay.test 4', '198.51.100.53 www.relay.test 4'])
  })

  test('stops waiting on resolvers that never answer, and skips AAAA when none could be reached', async () => {
    const families: number[] = []
    const resolve = createPublicDnsResolver({
      services: ['https://silent.test/resolve'],
      fetch: ((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      })) as unknown as typeof fetch,
      dnsServers: ['192.0.2.53'],
      queryDns: (_server, _hostname, family, signal) => {
        families.push(family)
        return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))
      },
      timeoutMs: 20,
      dnsTimeoutMs: 20,
    })

    const error = await resolve('www.relay.test').catch(e => e)
    expect(error.message).toMatch(/^public DNS has no public address for www\.relay\.test: DoH silent\.test A gave no answer within \d+ms; DNS 192\.0\.2\.53 A gave no answer within \d+ms\.$/)
    expect(families).toEqual([4])
  })

  test('discards a plain DNS answer that names a private address', async () => {
    const resolve = createPublicDnsResolver({
      services: [],
      dnsServers: ['192.0.2.53'],
      queryDns: async () => ['10.0.0.8'],
    })

    await expect(resolve('www.relay.test')).rejects.toThrow('DNS 192.0.2.53 A answered non-public address 10.0.0.8')
  })
})

describe('decodeDnsAnswer', () => {
  // www.relay.test → CNAME cf.relay.test (compressed) → two A records, as a recursive resolver replies.
  const reply = (id: number, flags = 0x8180) => {
    const name = Buffer.from([3, ...Buffer.from('www'), 5, ...Buffer.from('relay'), 4, ...Buffer.from('test'), 0])
    const header = Buffer.alloc(12)
    header.writeUInt16BE(id, 0)
    header.writeUInt16BE(flags, 2)
    header.writeUInt16BE(1, 4)
    header.writeUInt16BE(3, 6)
    const record = (type: number, data: Buffer, owner: Buffer) => {
      const fixed = Buffer.alloc(10)
      fixed.writeUInt16BE(type, 0)
      fixed.writeUInt16BE(1, 2)
      fixed.writeUInt32BE(60, 4)
      fixed.writeUInt16BE(data.byteLength, 8)
      return Buffer.concat([owner, fixed, data])
    }
    const pointerToQuestion = Buffer.from([0xc0, 12])
    const cnameTarget = Buffer.from([2, ...Buffer.from('cf'), 0xc0, 16]) // cf + "relay.test" from the question
    const cnameOwner = Buffer.from([0xc0, 12 + name.byteLength + 4 + 12])
    return Buffer.concat([
      header, name, Buffer.from([0, 1, 0, 1]),
      record(5, cnameTarget, pointerToQuestion),
      record(1, Buffer.from([172, 64, 52, 32]), cnameOwner),
      record(1, Buffer.from([108, 162, 198, 229]), cnameOwner),
    ])
  }

  test('reads the A records behind a compressed CNAME', () => {
    expect(decodeDnsAnswer(reply(0x1234), 0x1234, 1)).toEqual(['172.64.52.32', '108.162.198.229'])
    expect(decodeDnsAnswer(reply(0x1234), 0x1234, 28)).toEqual([])
  })

  test('refuses a reply to another question or one the server marked as an error', () => {
    expect(() => decodeDnsAnswer(reply(0x1234), 0x4321, 1)).toThrow('malformed reply')
    expect(() => decodeDnsAnswer(reply(0x1234, 0x8183), 0x1234, 1)).toThrow('NXDOMAIN')
    expect(() => decodeDnsAnswer(reply(0x1234, 0x8380), 0x1234, 1)).toThrow('truncated reply')
    expect(() => decodeDnsAnswer(reply(0x1234).subarray(0, 40), 0x1234, 1)).toThrow('malformed reply')
  })
})

describe('isDnsResolutionError', () => {
  test('reads the resolver code from the error or its cause', () => {
    expect(isDnsResolutionError(dnsFailure('a.test'))).toBe(true)
    expect(isDnsResolutionError(new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code: 'EAI_AGAIN' }) }))).toBe(true)
    expect(isDnsResolutionError(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }))).toBe(false)
  })
})
