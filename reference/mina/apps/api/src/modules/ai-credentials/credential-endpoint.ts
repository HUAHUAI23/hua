/** Validates custom LLM endpoints and rejects private or special-use destinations. */
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

import { credentialError } from './credential-errors'

export interface ResolvedCredentialEndpoint {
  url: URL
  addresses: Array<{ address: string; family: 4 | 6 }>
}

export type CredentialDnsResolver = (hostname: string) => Promise<Array<{ address: string; family: number }>>

const defaultResolver: CredentialDnsResolver = (hostname) => lookup(hostname, { all: true, verbatim: true })

const ipv4Number = (address: string): number | undefined => {
  const parts = address.split('.').map(Number)
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return undefined
  return (((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]!) >>> 0
}

const inV4Range = (value: number, base: number, prefix: number): boolean => {
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0
  return (value & mask) === (base & mask)
}

const forbiddenV4Ranges: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
]

const isPublicIpv4 = (address: string): boolean => {
  const value = ipv4Number(address)
  if (value === undefined) return false
  return !forbiddenV4Ranges.some(([base, prefix]) => inV4Range(value, ipv4Number(base)!, prefix))
}

const expandIpv6 = (address: string): number[] | undefined => {
  const normalized = address.toLowerCase().split('%')[0]!
  const mappedIndex = normalized.lastIndexOf(':')
  const tail = mappedIndex >= 0 ? normalized.slice(mappedIndex + 1) : normalized
  let working = normalized
  if (tail.includes('.')) {
    const ipv4 = ipv4Number(tail)
    if (ipv4 === undefined) return undefined
    working = `${normalized.slice(0, mappedIndex)}:${(ipv4 >>> 16).toString(16)}:${(ipv4 & 0xffff).toString(16)}`
  }
  const sides = working.split('::')
  if (sides.length > 2) return undefined
  const left = sides[0] ? sides[0].split(':').filter(Boolean) : []
  const right = sides[1] ? sides[1].split(':').filter(Boolean) : []
  const missing = 8 - left.length - right.length
  if ((sides.length === 1 && missing !== 0) || missing < 0) return undefined
  const groups = sides.length === 2 ? [...left, ...Array(missing).fill('0'), ...right] : left
  if (groups.length !== 8) return undefined
  const parsed = groups.map((group) => Number.parseInt(group, 16))
  return parsed.some((group) => !Number.isInteger(group) || group < 0 || group > 0xffff) ? undefined : parsed
}

const ipv6PrefixMatches = (groups: number[], prefixGroups: number[], prefixBits: number): boolean => {
  let remaining = prefixBits
  for (let index = 0; remaining > 0; index += 1) {
    const bits = Math.min(16, remaining)
    const mask = bits === 16 ? 0xffff : (0xffff << (16 - bits)) & 0xffff
    if ((groups[index]! & mask) !== (prefixGroups[index]! & mask)) return false
    remaining -= bits
  }
  return true
}

const ipv6Prefix = (address: string): number[] => expandIpv6(address)!

const isPublicIpv6 = (address: string): boolean => {
  const groups = expandIpv6(address)
  if (!groups) return false
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    const mapped = `${groups[6]! >>> 8}.${groups[6]! & 255}.${groups[7]! >>> 8}.${groups[7]! & 255}`
    return isPublicIpv4(mapped)
  }
  if (!ipv6PrefixMatches(groups, ipv6Prefix('2000::'), 3)) return false
  const forbidden: Array<[number[], number]> = [
    [ipv6Prefix('::'), 128],
    [ipv6Prefix('::1'), 128],
    [ipv6Prefix('64:ff9b::'), 96],
    [ipv6Prefix('64:ff9b:1::'), 48],
    [ipv6Prefix('100::'), 64],
    [ipv6Prefix('2001::'), 23],
    [ipv6Prefix('2001:db8::'), 32],
    [ipv6Prefix('2002::'), 16],
    [ipv6Prefix('3fff::'), 20],
    [ipv6Prefix('fc00::'), 7],
    [ipv6Prefix('fe80::'), 10],
    [ipv6Prefix('ff00::'), 8],
  ]
  return !forbidden.some(([prefix, bits]) => ipv6PrefixMatches(groups, prefix, bits))
}

export const isPublicCredentialAddress = (address: string): boolean => {
  const family = isIP(address)
  return family === 4 ? isPublicIpv4(address) : family === 6 ? isPublicIpv6(address) : false
}

export const resolveCredentialEndpoint = async (
  rawUrl: string,
  resolver: CredentialDnsResolver = defaultResolver,
): Promise<ResolvedCredentialEndpoint> => {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw credentialError.endpointRejected()
  }
  if (url.protocol !== 'https:') throw credentialError.endpointRejected('https')
  if (url.username || url.password || url.search || url.hash) throw credentialError.endpointRejected('credentials')
  if (url.port && url.port !== '443') throw credentialError.endpointRejected('port')
  if (url.hostname.toLowerCase() === 'localhost') throw credentialError.endpointRejected('private')

  const hostname = url.hostname.startsWith('[') && url.hostname.endsWith(']')
    ? url.hostname.slice(1, -1)
    : url.hostname
  const literalFamily = isIP(hostname)
  let resolved: Array<{ address: string; family: number }>
  try {
    resolved = literalFamily
      ? [{ address: hostname, family: literalFamily }]
      : await resolver(hostname)
  } catch {
    throw credentialError.endpointRejected('dns')
  }
  if (resolved.length === 0) throw credentialError.endpointRejected('dns')
  const addresses = resolved.map(({ address, family }) => ({ address, family: family as 4 | 6 }))
  if (addresses.some(({ address, family }) => (family !== 4 && family !== 6) || !isPublicCredentialAddress(address))) {
    throw credentialError.endpointRejected('private')
  }
  return { url, addresses }
}
