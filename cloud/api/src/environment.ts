/** Deployment environments, their address rules, and the error every configuration loader throws. */
import { BlockList, isIP } from 'node:net'
import { z } from 'zod'

export const cloudEnvironment = z.enum(['development', 'staging', 'production'])
export type CloudEnvironment = z.infer<typeof cloudEnvironment>

/** Names what a process cannot start with. Values are never included, because most of them are secrets. */
export class ConfigError extends Error {
  readonly variables: readonly string[]

  /**
   * @param scope Process or setting group named in the message.
   * @param variables Variable names, or `VARIABLE.field` for a member of a JSON document.
   */
  constructor(scope: string, variables: readonly string[]) {
    const unique = [...new Set(variables)]
    super(`Invalid ${scope} configuration for: ${unique.join(', ')}`)
    this.variables = unique
  }
}

/** Settings of the simulated SMS and payment providers of the local compose file. */
const SIMULATOR_VARIABLES = ['LOCAL_FAKES_URL', 'LOCAL_SMS_SECRET']

/** Addresses that reach the machine that uses them. BlockList also matches their IPv4-mapped forms. */
const loopback = new BlockList()
loopback.addSubnet('0.0.0.0', 8, 'ipv4')
loopback.addSubnet('127.0.0.0', 8, 'ipv4')
loopback.addAddress('::', 'ipv6')
loopback.addAddress('::1', 'ipv6')

/** Private, link-local, documentation, benchmarking, multicast and reserved ranges. */
const unroutable = new BlockList()
for (const [network, prefix] of [
  ['10.0.0.0', 8], ['100.64.0.0', 10], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) unroutable.addSubnet(network, prefix, 'ipv4')
for (const [network, prefix] of [['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['2001:db8::', 32]] as const) {
  unroutable.addSubnet(network, prefix, 'ipv6')
}

const PRIVATE_SUFFIXES = ['.localhost', '.localdomain', '.local', '.internal', '.lan', '.home.arpa', '.test', '.invalid']

/** Canonical host of `host[:port]`, without brackets or the trailing dot. Spellings such as `127.1` are resolved. */
function canonicalHost(authority: string): string | undefined {
  if (!authority || !URL.canParse('http://' + authority)) return undefined
  return new URL('http://' + authority).hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
}

function within(list: BlockList, address: string) {
  return list.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4')
}

function isRemote(host: string | undefined): boolean {
  if (!host) return false
  if (isIP(host)) return !within(loopback, host)
  return host !== 'localhost' && !host.endsWith('.localhost') && !host.endsWith('.localdomain')
}

function isPublic(host: string): boolean {
  if (isIP(host)) return !within(loopback, host) && !within(unroutable, host)
  return host.includes('.') && !PRIVATE_SUFFIXES.some(suffix => host.endsWith(suffix))
}

/**
 * Whether a URL names another machine. An empty or unreadable host counts as this machine.
 * @param value URL of any scheme.
 * @returns False for loopback, unspecified and missing hosts.
 */
export function isRemoteUrl(value: string): boolean {
  if (!URL.canParse(value)) return false
  const url = new URL(value)
  return isRemote(canonicalHost(url.port ? `${url.hostname}:${url.port}` : url.hostname))
}

/** Reads the hosts as the PostgreSQL client does, which allows a list of them. */
function isRemoteDatabase(value: string): boolean {
  const authority = /^[a-z][a-z0-9+.-]*:\/\/([^?/]*)/i.exec(value)?.[1]
  if (authority === undefined) return false
  let hosts: string
  try {
    hosts = decodeURIComponent(authority.slice(authority.indexOf('@') + 1))
  } catch (error) {
    if (error instanceof URIError) return false
    throw error
  }
  // A slash is the directory of a local socket.
  return !hosts.includes('/') && hosts.split(',').every(host => isRemote(canonicalHost(host)))
}

/**
 * Whether an address can be handed to desktop clients and providers on the internet.
 * @param value Absolute URL.
 * @returns True for HTTPS on a public host, without credentials, query or fragment.
 */
export function isPublicHttpsUrl(value: string): boolean {
  if (!URL.canParse(value)) return false
  const url = new URL(value)
  const host = canonicalHost(url.hostname)
  return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash
    && host !== undefined && isPublic(host)
}

const ADDRESS_RULES: Readonly<Record<string, (value: string) => boolean>> = {
  HUA_CLOUD_DATABASE_URL: isRemoteDatabase,
  HUA_CLOUD_REDIS_URL: isRemoteUrl,
  // Only the origin is used, so a path would be dropped without notice.
  HUA_CLOUD_PUBLIC_URL: value => isPublicHttpsUrl(value) && new URL(value).pathname === '/',
  HUA_CLOUD_ISSUER: isRemoteUrl,
  HUA_CLOUD_ALERT_WEBHOOK_URL: isRemoteUrl,
  HUA_CLOUD_GATEWAY_URL: isRemoteUrl,
}

/**
 * Whether development-only shortcuts are forbidden.
 * @param env Process environment.
 * @returns True for staging and production.
 */
export function isDeployed(env: Record<string, string | undefined>): boolean {
  return env.HUA_CLOUD_ENV === 'staging' || env.HUA_CLOUD_ENV === 'production'
}

/**
 * Lists settings that staging and production refuse: simulated providers and loopback or unsafe public addresses.
 * @param env Process environment.
 * @param variables Variables the process reads. Others are not checked.
 * @returns Offending variable names, empty in development.
 */
export function deploymentViolations(env: Record<string, string | undefined>, variables: readonly string[]): string[] {
  if (!isDeployed(env)) return []
  return [
    ...SIMULATOR_VARIABLES.filter(name => env[name] !== undefined),
    ...variables.filter(name => {
      const value = env[name]
      return value !== undefined && ADDRESS_RULES[name]?.(value) === false
    }),
  ]
}
