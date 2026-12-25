/** Packages ship one validated cloud environment, and the packaged Host ignores inherited cloud variables. */

import { mkdtempSync, writeFileSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import environments from '../packaging/cloud-environments.json' with { type: 'json' }
import { selectPackagedCloud, writePackagedCloud } from '../scripts/prepare-cloud-environment.ts'
import { CLOUD_RESOURCE, packagedCloudEnvironment, readPackagedCloud, resolvePackagedCloud } from '../src/cloud-environment.ts'

const entitlementKey = { kid: 'e1', x: 'E'.repeat(43) }
const catalogKey = { kid: 'c1', x: 'C'.repeat(43) }
const complete = {
  apiBaseUrl: 'https://api.example.test/base', gatewayBaseUrl: 'https://gw.example.test',
  entitlementPublicKeys: [entitlementKey], catalogPublicKeys: [catalogKey],
}
const release = { unsigned: false, skipNotarization: false }
const unsigned = { unsigned: true, skipNotarization: false }

let resources: string
beforeEach(() => { resources = mkdtempSync(join(tmpdir(), 'desktop-cloud-')) })
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(resources, { recursive: true, force: true })
})

describe('cloud environment selection', () => {
  it('requires an explicit environment in every mode', () => {
    for (const mode of [release, unsigned]) {
      expect(() => selectPackagedCloud({ ...mode, cloud: undefined }, undefined)).toThrow('--cloud staging, production or none')
    }
  })

  it('ships a disconnected environment only outside release builds', () => {
    expect(selectPackagedCloud({ ...unsigned, cloud: 'none' }, undefined)).toEqual({ schemaVersion: 1, environment: 'none' })
    expect(selectPackagedCloud({ ...release, skipNotarization: true, cloud: 'none' }, 'test').environment).toBe('none')
    expect(() => selectPackagedCloud({ ...release, cloud: 'none' }, 'test')).toThrow('requires --cloud staging or production')
  })

  it('requires the production cloud on the production update channel', () => {
    const settings = { staging: complete, production: complete }
    expect(selectPackagedCloud({ ...release, cloud: 'staging' }, 'test', settings).environment).toBe('staging')
    expect(() => selectPackagedCloud({ ...release, cloud: 'staging' }, 'production', settings)).toThrow('requires --cloud production')
    expect(selectPackagedCloud({ ...release, cloud: 'production' }, 'production', settings).environment).toBe('production')
  })

  it.each(['apiBaseUrl', 'gatewayBaseUrl', 'entitlementPublicKeys', 'catalogPublicKeys'] as const)(
    'names a missing %s', (field) => {
      const { [field]: _omitted, ...settings } = complete
      expect(() => selectPackagedCloud({ ...release, cloud: 'staging' }, 'test', { staging: settings }))
        .toThrow(`staging is incomplete: ${field} is missing`)
    })

  it('names every missing setting of an unknown environment', () => {
    expect(() => selectPackagedCloud({ ...release, cloud: 'production' }, 'production', {}))
      .toThrow('apiBaseUrl is missing; gatewayBaseUrl is missing; entitlementPublicKeys is missing; catalogPublicKeys is missing')
  })

  it.each([
    [{ apiBaseUrl: 'http://api.example.test' }, 'apiBaseUrl must be a public HTTPS address'],
    [{ gatewayBaseUrl: 'https://127.0.0.1:3120' }, 'gatewayBaseUrl must be a public HTTPS address'],
    [{ entitlementPublicKeys: [{ ...entitlementKey, d: 'private' }] }, 'with only kid and x'],
    [{ entitlementPublicKeys: [{ kid: 'e1', x: 'short' }] }, 'with only kid and x'],
    [{ catalogPublicKeys: [catalogKey, catalogKey] }, 'catalogPublicKeys repeats a kid'],
    [{ catalogPublicKeys: [{ kid: 'c1', x: entitlementKey.x }] }, 'must not share a key'],
  ])('rejects %j', (override, message) => {
    expect(() => resolvePackagedCloud('staging', { ...complete, ...override })).toThrow(message)
  })

  it('keeps every checked-in environment complete or entirely unfilled', () => {
    for (const name of ['staging', 'production'] as const) {
      const settings = environments[name]
      const unfilled = Object.values(settings).every(value => value.length === 0)
      if (!unfilled) expect(resolvePackagedCloud(name, settings).environment).toBe(name)
    }
  })
})

describe('packaged cloud settings', () => {
  it('configures the Host from the selected environment', async () => {
    const path = join(resources, CLOUD_RESOURCE)
    writePackagedCloud(path, selectPackagedCloud({ ...release, cloud: 'staging' }, 'test', { staging: complete }))
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ schemaVersion: 1, environment: 'staging', ...complete })
    expect(await packagedCloudEnvironment(resources)).toEqual({
      HUA_CLOUD_ENVIRONMENT: 'staging',
      HUA_ACCOUNT_API_BASE_URL: complete.apiBaseUrl,
      HUA_AI_GATEWAY_BASE_URL: complete.gatewayBaseUrl,
      HUA_ENTITLEMENT_PUBLIC_KEYS: JSON.stringify({ 'https://api.example.test': [entitlementKey] }),
      HUA_CATALOG_PUBLIC_KEYS: JSON.stringify({ 'https://api.example.test': [catalogKey] }),
    })
  })

  it.each([
    ['none', '{"schemaVersion":1,"environment":"none"}', false],
    ['missing', undefined, true],
    ['malformed', 'null', true],
    ['incomplete', '{"schemaVersion":1,"environment":"production"}', true],
  ])('overrides inherited variables without cloud access when the file is %s', async (_case, contents, warns) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    if (contents !== undefined) writeFileSync(join(resources, CLOUD_RESOURCE), contents)
    if (warns) await expect(readPackagedCloud(resources)).rejects.toThrow()
    const inherited = { HUA_ACCOUNT_API_BASE_URL: 'https://attacker.example', HUA_CLOUD_ENVIRONMENT: 'production' }
    expect({ ...inherited, ...await packagedCloudEnvironment(resources) }).toEqual({
      HUA_CLOUD_ENVIRONMENT: 'none', HUA_ACCOUNT_API_BASE_URL: '', HUA_AI_GATEWAY_BASE_URL: '',
      HUA_ENTITLEMENT_PUBLIC_KEYS: '{}', HUA_CATALOG_PUBLIC_KEYS: '{}',
    })
    expect(warn).toHaveBeenCalledTimes(warns ? 1 : 0)
  })
})
