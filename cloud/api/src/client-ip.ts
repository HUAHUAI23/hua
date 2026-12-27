/** Client address behind trusted reverse proxies, shared by the API and the gateway. */
import type { Context } from 'hono'
import { getConnInfo } from 'hono/bun'
import { BlockList, isIP } from 'node:net'

/** Canonical form of an address, with IPv4-mapped IPv6 written as IPv4, so one client has one rate-limit key. */
function canonicalAddress(value: string): string | undefined {
  const family = isIP(value)
  if (family === 4) return value
  if (family !== 6 || value.includes('%')) return undefined
  const address = new URL(`http://[${value}]`).hostname.slice(1, -1)
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(address)
  if (!mapped) return address
  const [high, low] = [Number.parseInt(mapped[1]!, 16), Number.parseInt(mapped[2]!, 16)]
  return [high >> 8, high & 255, low >> 8, low & 255].join('.')
}

/**
 * Parses a comma-separated list of proxy addresses and CIDR ranges.
 * @param text Entries such as `10.0.0.0/8, 2001:db8::1`. Empty text trusts no proxy.
 * @returns The trusted addresses, or undefined when an entry is invalid. A prefix of zero is invalid,
 * because it would let every client choose its own address.
 */
export function parseTrustedProxies(text: string): BlockList | undefined {
  const trusted = new BlockList()
  if (!text.trim()) return trusted
  for (const entry of text.split(',')) {
    const [address, prefix, ...rest] = entry.trim().split('/')
    const family = address && !address.includes('%') ? isIP(address) : 0
    if (!address || !family || rest.length) return undefined
    const type = family === 4 ? 'ipv4' : 'ipv6'
    if (prefix === undefined) {
      trusted.addAddress(address, type)
    } else {
      const bits = /^[1-9]\d*$/.test(prefix) ? Number(prefix) : 0
      if (!bits || bits > (family === 4 ? 32 : 128)) return undefined
      trusted.addSubnet(address, bits, type)
    }
  }
  return trusted
}

/**
 * Picks the client address of a request. `X-Forwarded-For` is read only when the connection comes from a
 * trusted proxy, from its last entry backwards up to the first address that is not a trusted proxy.
 * @param remote Address of the connection.
 * @param forwardedFor Value of `X-Forwarded-For`.
 * @param trusted Proxies allowed to report the client.
 * @returns The client address, or undefined without a connection address.
 */
export function resolveClientIp(remote: string | undefined, forwardedFor: string | undefined,
  trusted: BlockList): string | undefined {
  if (!remote) return undefined
  const isTrusted = (address: string) => trusted.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4')
  let client = canonicalAddress(remote)
  if (client === undefined) return remote
  if (forwardedFor === undefined || !isTrusted(client)) return client
  for (const hop of forwardedFor.split(',').reverse()) {
    const address = canonicalAddress(hop.trim())
    // Entries before an unreadable one cannot be attributed to a proxy.
    if (address === undefined) break
    client = address
    if (!isTrusted(address)) break
  }
  return client
}

/**
 * Builds the `clientIp` dependency of an HTTP app.
 * @param trusted Proxies allowed to report the client.
 * @param remoteAddress Address of the connection, from Bun by default.
 * @returns Resolver of the client address of a request.
 */
export function clientIpResolver(trusted: BlockList,
  remoteAddress: (context: Context) => string | undefined = context => getConnInfo(context).remote.address,
): (context: Context) => string | undefined {
  return context => resolveClientIp(remoteAddress(context), context.req.header('X-Forwarded-For'), trusted)
}
