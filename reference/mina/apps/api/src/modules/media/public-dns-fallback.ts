/**
 * A provider's result may live on a host the cluster resolver cannot name (a relay's image proxy on
 * a CNAME its DNS never answers), while public resolvers can. When the system lookup says the name
 * does not exist, the result is already made and usually already paid for: ask public resolvers,
 * reached by address so they need no lookup of their own, before giving up. DNS-over-HTTPS first,
 * then plain DNS on port 53, since a network that refuses HTTPS to a resolver may still pass the other.
 */
import { createSocket } from 'node:dgram'
import { randomInt } from 'node:crypto'
import { isIP } from 'node:net'

import { isPublicCredentialAddress } from '../ai-credentials/credential-endpoint'

export interface ResolvedAddress {
  address: string
  family: 4 | 6
}

export type PublicDnsResolver = (hostname: string, signal?: AbortSignal) => Promise<ResolvedAddress[]>

/** Asks one plain DNS server for the host's raw A (4) or AAAA (6) record data. */
export type PlainDnsQuery = (server: string, hostname: string, family: 4 | 6, signal: AbortSignal) => Promise<string[]>

/** JSON DoH endpoints by address: Alibaba first (nearest the deployment), then Cloudflare and Google. */
export const PUBLIC_DOH_SERVICES = [
  'https://223.5.5.5/resolve',
  'https://1.1.1.1/dns-query',
  'https://8.8.8.8/resolve',
] as const

/** Plain DNS servers: Alibaba and DNSPod first (nearest the deployment), then Cloudflare and Google. */
export const PUBLIC_DNS_SERVERS = ['223.5.5.5', '119.29.29.29', '1.1.1.1', '8.8.8.8'] as const

const DNS_FAILURE_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'EAI_NODATA', 'EAI_NONAME'])

const errorCode = (error: unknown): unknown =>
  error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined

/** Bun puts the resolver's code on the fetch error itself; undici puts it on the cause. */
export const isDnsResolutionError = (error: unknown): boolean => {
  const code = errorCode(error) ?? errorCode(error instanceof Error ? error.cause : undefined)
  return typeof code === 'string' && DNS_FAILURE_CODES.has(code)
}

const RECORD_TYPES = { 4: 1, 6: 28 } as const
const RECORD_NAMES = { 4: 'A', 6: 'AAAA' } as const
const RESPONSE_CODES: Record<number, string> = { 1: 'FORMERR', 2: 'SERVFAIL', 3: 'NXDOMAIN', 4: 'NOTIMP', 5: 'REFUSED' }

/** The resolver was reached and answered, but named no address this server may dial. */
class NoUsableAnswer extends Error {}

/** One resolver's outcome, kept so a failure says which resolver did what instead of a bare "no address". */
export interface PublicDnsAttempt {
  source: string
  reason: string
}

export class PublicDnsUnavailableError extends Error {
  readonly code = 'PUBLIC_DNS_UNAVAILABLE'

  constructor(readonly hostname: string, readonly attempts: readonly PublicDnsAttempt[]) {
    super(`public DNS has no public address for ${hostname}`
      + (attempts.length ? `: ${attempts.map(({ source, reason }) => `${source} ${reason}`).join('; ')}.` : '.'))
    this.name = 'PublicDnsUnavailableError'
  }
}

/** Only addresses of the asked family, and only when every one is public: a filtered resolver answers sinkholes. */
const publicAddresses = (raw: readonly string[], family: 4 | 6): ResolvedAddress[] => {
  const addresses = raw.filter((value) => isIP(value) === family)
  if (addresses.length === 0) throw new NoUsableAnswer(`no ${RECORD_NAMES[family]} record`)
  const blocked = addresses.find((address) => !isPublicCredentialAddress(address))
  if (blocked) throw new NoUsableAnswer(`answered non-public address ${blocked}`)
  return addresses.map((address) => ({ address, family }))
}

interface DohAnswer { type?: unknown; data?: unknown }

const queryDoh = async (
  service: string,
  hostname: string,
  family: 4 | 6,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<ResolvedAddress[]> => {
  const url = `${service}?name=${encodeURIComponent(hostname)}&type=${RECORD_TYPES[family]}`
  const response = await fetchImpl(url, { headers: { accept: 'application/dns-json' }, signal })
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined)
    throw new NoUsableAnswer(`answered HTTP ${response.status}`)
  }
  const payload = await response.json() as { Status?: unknown; Answer?: unknown }
  if (payload.Status !== 0) {
    throw new NoUsableAnswer(`answered ${RESPONSE_CODES[payload.Status as number] ?? `status ${String(payload.Status)}`}`)
  }
  const answers = Array.isArray(payload.Answer) ? payload.Answer as DohAnswer[] : []
  return publicAddresses(answers
    .filter((answer) => answer.type === RECORD_TYPES[family] && typeof answer.data === 'string')
    .map((answer) => answer.data as string), family)
}

const encodeQuery = (id: number, hostname: string, type: number): Buffer => {
  const header = Buffer.alloc(12)
  header.writeUInt16BE(id, 0)
  header.writeUInt16BE(0x0100, 2) // recursion desired
  header.writeUInt16BE(1, 4)
  const labels = hostname.replace(/\.$/, '').split('.').map((label) => {
    const bytes = Buffer.from(label)
    if (bytes.byteLength === 0 || bytes.byteLength > 63) throw new NoUsableAnswer('host name is not a DNS name')
    return Buffer.concat([Buffer.from([bytes.byteLength]), bytes])
  })
  const question = Buffer.alloc(4)
  question.writeUInt16BE(type, 0)
  question.writeUInt16BE(1, 2) // IN
  return Buffer.concat([header, ...labels, Buffer.from([0]), question])
}

const truncated = (): Error => new NoUsableAnswer('answered a malformed reply')

/** Steps over a name, compressed or not; only addresses are read, so names never need decoding. */
const skipName = (message: Buffer, start: number): number => {
  let offset = start
  while (offset < message.length) {
    const length = message[offset]!
    if (length === 0) return offset + 1
    if ((length & 0xc0) === 0xc0) return offset + 2
    offset += 1 + length
  }
  throw truncated()
}

const ipv6Text = (bytes: Buffer): string =>
  Array.from({ length: 8 }, (_, index) => bytes.readUInt16BE(index * 2).toString(16)).join(':')

/** Every record of the asked type in the answer section, CNAME targets included, as DoH reports them. */
export const decodeDnsAnswer = (message: Buffer, id: number, type: number): string[] => {
  if (message.length < 12 || message.readUInt16BE(0) !== id) throw truncated()
  const flags = message.readUInt16BE(2)
  if ((flags & 0x8000) === 0) throw truncated()
  if (flags & 0x0200) throw new NoUsableAnswer('answered a truncated reply')
  const responseCode = flags & 0x000f
  if (responseCode !== 0) throw new NoUsableAnswer(`answered ${RESPONSE_CODES[responseCode] ?? `rcode ${responseCode}`}`)
  let offset = 12
  for (let index = message.readUInt16BE(4); index > 0; index--) offset = skipName(message, offset) + 4
  const values: string[] = []
  for (let index = message.readUInt16BE(6); index > 0; index--) {
    offset = skipName(message, offset)
    if (offset + 10 > message.length) throw truncated()
    const recordType = message.readUInt16BE(offset)
    const length = message.readUInt16BE(offset + 8)
    const data = offset + 10
    if (data + length > message.length) throw truncated()
    if (recordType === type && type === 1 && length === 4) values.push(Array.from(message.subarray(data, data + 4)).join('.'))
    if (recordType === type && type === 28 && length === 16) values.push(ipv6Text(message.subarray(data, data + 16)))
    offset = data + length
  }
  return values
}

/** One UDP question to one server; only a reply from that server carrying the question's id counts. */
export const udpDnsQuery: PlainDnsQuery = (server, hostname, family, signal) => new Promise((resolve, reject) => {
  const type = RECORD_TYPES[family]
  const id = randomInt(0, 0x10000)
  let query: Buffer
  try { query = encodeQuery(id, hostname, type) } catch (error) { reject(error); return }
  const socket = createSocket(isIP(server) === 6 ? 'udp6' : 'udp4')
  let settled = false
  const finish = (settle: () => void) => {
    if (settled) return
    settled = true
    signal.removeEventListener('abort', onAbort)
    try { socket.close() } catch { /* Already closed by an error. */ }
    settle()
  }
  const onAbort = () => finish(() => reject(signal.reason instanceof Error ? signal.reason : new Error('Public DNS query was aborted.')))
  socket.on('error', (error) => finish(() => reject(error)))
  socket.on('message', (message, remote) => {
    if (remote.address !== server || remote.port !== 53 || message.length < 2 || message.readUInt16BE(0) !== id) return
    try {
      const values = decodeDnsAnswer(message, id, type)
      finish(() => resolve(values))
    } catch (error) {
      finish(() => reject(error))
    }
  })
  if (signal.aborted) { onAbort(); return }
  signal.addEventListener('abort', onAbort, { once: true })
  socket.send(query, 53, server, (error) => { if (error) finish(() => reject(error)) })
})

interface Source {
  label: string
  run: (signal: AbortSignal) => Promise<ResolvedAddress[]>
}

const describeFailure = (error: unknown, stage: AbortSignal, elapsedMs: number): string => {
  if (error instanceof NoUsableAnswer) return error.message
  if (stage.aborted) return `gave no answer within ${elapsedMs}ms`
  const code = errorCode(error) ?? errorCode(error instanceof Error ? error.cause : undefined)
  const what = typeof code === 'string' && code ? code : error instanceof Error ? error.message : String(error)
  return `failed (${what.slice(0, 120)}) after ${elapsedMs}ms`
}

/**
 * The first source with a usable answer wins and the others are cancelled; when none has one,
 * every source's own outcome is returned, so the failure can say what each resolver did.
 */
const firstAnswer = async (sources: readonly Source[], timeoutMs: number, outer?: AbortSignal) => {
  const stage = new AbortController()
  const timer = setTimeout(() => stage.abort(), timeoutMs)
  const onAbort = () => stage.abort()
  outer?.addEventListener('abort', onAbort, { once: true })
  const startedAt = Date.now()
  const attempts: Array<PublicDnsAttempt & { answered: boolean }> = []
  try {
    return await new Promise<{ addresses?: ResolvedAddress[]; attempts: typeof attempts }>((resolve) => {
      let pending = sources.length
      if (pending === 0) resolve({ attempts })
      for (const source of sources) {
        source.run(stage.signal).then(
          (addresses) => resolve({ addresses, attempts }),
          (error: unknown) => {
            attempts.push({
              source: source.label,
              reason: describeFailure(error, stage.signal, Date.now() - startedAt),
              answered: error instanceof NoUsableAnswer,
            })
            if (--pending === 0) resolve({ attempts })
          },
        )
      }
    })
  } finally {
    clearTimeout(timer)
    outer?.removeEventListener('abort', onAbort)
    stage.abort()
  }
}

/**
 * IPv4 first: a cluster without IPv6 egress cannot use an AAAA-only answer, so AAAA is asked for
 * only when some resolver was reached and had no A record; when none could be reached at all, AAAA
 * would only fail the same way. An answer naming any non-public address is discarded, so the
 * fallback can never be steered into the cluster's network.
 */
export const createPublicDnsResolver = (options: {
  fetch?: typeof fetch
  services?: readonly string[]
  dnsServers?: readonly string[]
  queryDns?: PlainDnsQuery
  /** Per DoH round. */
  timeoutMs?: number
  /** Per plain DNS round. */
  dnsTimeoutMs?: number
} = {}): PublicDnsResolver => async (hostname, signal) => {
  const fetchImpl = options.fetch ?? fetch
  const services = options.services ?? PUBLIC_DOH_SERVICES
  const dnsServers = options.dnsServers ?? PUBLIC_DNS_SERVERS
  const queryDns = options.queryDns ?? udpDnsQuery
  const attempts: PublicDnsAttempt[] = []
  for (const family of [4, 6] as const) {
    const record = RECORD_NAMES[family]
    const rounds = [
      {
        timeoutMs: options.timeoutMs ?? 5_000,
        sources: services.map((service): Source => ({
          label: `DoH ${new URL(service).host} ${record}`,
          run: (stage) => queryDoh(service, hostname, family, fetchImpl, stage),
        })),
      },
      {
        timeoutMs: options.dnsTimeoutMs ?? 3_000,
        sources: dnsServers.map((server): Source => ({
          label: `DNS ${server} ${record}`,
          run: async (stage) => publicAddresses(await queryDns(server, hostname, family, stage), family),
        })),
      },
    ]
    let answered = false
    for (const round of rounds) {
      const result = await firstAnswer(round.sources, round.timeoutMs, signal)
      signal?.throwIfAborted()
      if (result.addresses?.length) {
        return [...new Map(result.addresses.map((entry) => [entry.address, entry])).values()]
      }
      attempts.push(...result.attempts.map(({ source, reason }) => ({ source, reason })))
      answered ||= result.attempts.some((attempt) => attempt.answered)
    }
    if (!answered) break
  }
  throw new PublicDnsUnavailableError(hostname, attempts)
}
