/** Cloud environment fixed into the packaged application and the Host configuration derived from it. */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

/** File under the packaged `resources` directory that names the cloud environment and its public settings. */
export const CLOUD_RESOURCE = 'cloud.json'

/** Environments a package can ship; `none` marks a build without cloud access. */
export const CLOUD_ENVIRONMENTS = ['staging', 'production', 'none'] as const
export type CloudEnvironmentName = (typeof CLOUD_ENVIRONMENTS)[number]

/** Public fields of an Ed25519 JWK. */
export interface CloudPublicKey { readonly kid: string; readonly x: string }

/** Settings every connected environment must provide. */
export interface CloudSettings {
  readonly apiBaseUrl: string
  readonly gatewayBaseUrl: string
  readonly downloadPageUrl: string
  /** Installer origins only. An absent or empty list limits downloads to the API origin. */
  readonly artifactOrigins?: readonly string[]
  readonly mediaOrigins: readonly string[]
  readonly entitlementPublicKeys: readonly CloudPublicKey[]
  readonly catalogPublicKeys: readonly CloudPublicKey[]
}

/** Content of {@link CLOUD_RESOURCE}. */
export type PackagedCloud =
  | { readonly schemaVersion: 1; readonly environment: 'none' }
  | { readonly schemaVersion: 1; readonly environment: 'staging' | 'production' } & CloudSettings

const LOOPBACK = /^(?:localhost|127(?:\.\d+){3}|\[::1\])$/u

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readUrl(source: Record<string, unknown>, field: string, problems: string[]): string {
  const value = source[field]
  if (value === undefined || value === '') {
    problems.push(`${field} is missing`)
    return ''
  }
  const url = typeof value === 'string' && URL.canParse(value) ? new URL(value) : undefined
  if (typeof value !== 'string' || url?.protocol !== 'https:' || LOOPBACK.test(url.hostname)
    || url.username || url.password || url.search || url.hash) {
    problems.push(`${field} must be a public HTTPS address without credentials, a query, or a fragment`)
    return ''
  }
  return value
}

function readArtifactOrigins(value: unknown, problems: string[]): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) {
    problems.push('artifactOrigins must be an array of HTTPS origins')
    return []
  }
  const origins: string[] = []
  for (const item of value) {
    const address = readUrl({ artifactOrigins: item }, 'artifactOrigins', problems)
    if (!address) continue
    const url = new URL(address)
    if (url.pathname !== '/') problems.push('artifactOrigins must not include paths')
    origins.push(url.origin)
  }
  return origins
}

function readMediaOrigins(value: unknown, problems: string[]): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    problems.push('mediaOrigins is missing')
    return []
  }
  const origins = new Set<string>()
  for (const item of value) {
    const url = typeof item === 'string' ? URL.parse(item) : null
    if (!url || url.protocol !== 'https:' || url.origin !== item || LOOPBACK.test(url.hostname) || url.hostname.includes('*')) {
      problems.push('mediaOrigins must contain exact public HTTPS origins')
      return []
    }
    origins.add(url.origin)
  }
  return [...origins]
}

function readKeys(
  source: Record<string, unknown>, field: 'entitlementPublicKeys' | 'catalogPublicKeys', problems: string[],
): CloudPublicKey[] {
  const value = source[field]
  if (value === undefined || (Array.isArray(value) && value.length === 0)) {
    problems.push(`${field} is missing`)
    return []
  }
  const keys: CloudPublicKey[] = []
  for (const key of Array.isArray(value) ? value as unknown[] : [undefined]) {
    // An exact field list keeps a pasted private JWK, whose secret is `d`, out of the package.
    if (!isRecord(key) || Object.keys(key).sort().join() !== 'kid,x' || typeof key.kid !== 'string' || key.kid === ''
      || typeof key.x !== 'string' || !/^[\w-]{43}$/u.test(key.x)) {
      problems.push(`${field} must list Ed25519 public keys with only kid and x`)
      return []
    }
    keys.push({ kid: key.kid, x: key.x })
  }
  if (new Set(keys.map(key => key.kid)).size !== keys.length) problems.push(`${field} repeats a kid`)
  return keys
}

/** Startup configuration error thrown when packaged entitlement and catalog keys overlap. */
export class CloudKeyReuseError extends Error {
  constructor(environment: CloudEnvironmentName, problems: readonly string[]) {
    super(`desktop cloud: ${environment} is invalid: ${problems.join('; ')}`)
    this.name = 'CloudKeyReuseError'
  }
}

/**
 * Validate the settings of one environment.
 * @param environment - Selected environment.
 * @param settings - Untrusted settings of that environment; ignored for `none`.
 * @returns Content for {@link CLOUD_RESOURCE}.
 * @throws An error that names every missing or invalid setting.
 */
export function resolvePackagedCloud(environment: CloudEnvironmentName, settings: unknown): PackagedCloud {
  if (environment === 'none') return { schemaVersion: 1, environment }
  const source = isRecord(settings) ? settings : {}
  const problems: string[] = []
  const resolved: PackagedCloud = {
    schemaVersion: 1,
    environment,
    apiBaseUrl: readUrl(source, 'apiBaseUrl', problems),
    gatewayBaseUrl: readUrl(source, 'gatewayBaseUrl', problems),
    mediaOrigins: readMediaOrigins(source.mediaOrigins, problems),
    entitlementPublicKeys: readKeys(source, 'entitlementPublicKeys', problems),
    catalogPublicKeys: readKeys(source, 'catalogPublicKeys', problems),
    artifactOrigins: readArtifactOrigins(source.artifactOrigins, problems),
    downloadPageUrl: readUrl(source, 'downloadPageUrl', problems),
  }
  const entitlement = new Set(resolved.entitlementPublicKeys.map(key => key.x))
  const sharedKeys = resolved.catalogPublicKeys.some(key => entitlement.has(key.x))
  if (sharedKeys) {
    problems.push('entitlementPublicKeys and catalogPublicKeys must not share a key')
    throw new CloudKeyReuseError(environment, problems)
  }
  if (problems.length > 0) throw new Error(`desktop cloud: ${environment} is incomplete: ${problems.join('; ')}`)
  return resolved
}

/**
 * Read and validate the cloud settings of a packaged application.
 * @param resources - Packaged `resources` directory.
 * @returns Validated settings.
 * @throws When the file is missing or invalid.
 */
export async function readPackagedCloud(resources: string): Promise<PackagedCloud> {
  const value: unknown = JSON.parse(await readFile(join(resources, CLOUD_RESOURCE), 'utf8'))
  const environment = isRecord(value) && value.schemaVersion === 1
    ? CLOUD_ENVIRONMENTS.find(name => name === value.environment)
    : undefined
  if (environment === undefined) throw new Error(`desktop cloud: invalid ${CLOUD_RESOURCE} in ${resources}`)
  return resolvePackagedCloud(environment, value)
}

/** Host variables read by the account, catalog, and media entries of `@hua/hua-base`. */
export interface CloudHostEnvironment {
  readonly HUA_CLOUD_ENVIRONMENT: CloudEnvironmentName
  readonly HUA_ACCOUNT_API_BASE_URL: string
  readonly HUA_AI_GATEWAY_BASE_URL: string
  readonly HUA_MEDIA_ORIGINS: string
  readonly HUA_ENTITLEMENT_PUBLIC_KEYS: string
  readonly HUA_CATALOG_PUBLIC_KEYS: string
  readonly HUA_CATALOG_ARTIFACT_ORIGINS: string
}

/**
 * Configure the Host of a packaged application from {@link CLOUD_RESOURCE} alone. The result sets every variable, so an
 * inherited value can neither redirect sign-in, trust an extra artifact origin, nor add a trusted key. Unreadable
 * settings disable cloud access, except shared entitlement and catalog keys which fail startup loudly.
 * @param resources - `process.resourcesPath` of the packaged application.
 * @returns Environment that overrides inherited cloud variables.
 */
export async function packagedCloudEnvironment(resources: string): Promise<CloudHostEnvironment> {
  let cloud: PackagedCloud
  try {
    cloud = await readPackagedCloud(resources)
  } catch (error) {
    if (error instanceof CloudKeyReuseError) throw error
    console.warn('desktop cloud: packaged settings are unavailable', error)
    cloud = { schemaVersion: 1, environment: 'none' }
  }
  if (cloud.environment === 'none') {
    return {
      HUA_CLOUD_ENVIRONMENT: 'none', HUA_ACCOUNT_API_BASE_URL: '', HUA_AI_GATEWAY_BASE_URL: '',
      HUA_MEDIA_ORIGINS: '[]', HUA_ENTITLEMENT_PUBLIC_KEYS: '{}', HUA_CATALOG_PUBLIC_KEYS: '{}', HUA_CATALOG_ARTIFACT_ORIGINS: '[]',
    }
  }
  const { origin } = new URL(cloud.apiBaseUrl)
  return {
    HUA_CLOUD_ENVIRONMENT: cloud.environment,
    HUA_ACCOUNT_API_BASE_URL: cloud.apiBaseUrl,
    HUA_AI_GATEWAY_BASE_URL: cloud.gatewayBaseUrl,
    HUA_MEDIA_ORIGINS: JSON.stringify(cloud.mediaOrigins),
    HUA_ENTITLEMENT_PUBLIC_KEYS: JSON.stringify({ [origin]: cloud.entitlementPublicKeys }),
    HUA_CATALOG_PUBLIC_KEYS: JSON.stringify({ [origin]: cloud.catalogPublicKeys }),
    HUA_CATALOG_ARTIFACT_ORIGINS: '[]',
  }
}
