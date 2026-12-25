import { Context } from '@deepseek-ai/cordis'
import { openTestDatabase } from '@hua/db'
import { exportJWK, generateKeyPair } from 'jose'
import { afterEach, expect, it, vi } from 'vitest'
import { importCatalogKeys, importEntitlementKeys } from '../src/config.ts'
import * as entitlement from '../src/index.ts'
import { createFakeAccount, jsonResponse, sampleOverview } from './account-fixture.ts'
import { sign as signToken } from './tokens.ts'

const ORIGIN = 'https://api.example.test'

async function publicX(): Promise<string> {
  const { publicKey } = await generateKeyPair('EdDSA')
  const { x } = await exportJWK(publicKey)
  if (x === undefined) throw new Error('Expected an Ed25519 public key')
  return x
}

afterEach(() => { vi.useRealTimers() })

it('imports shipped public keys per environment and gives other environments none', async () => {
  const keysFor = await importEntitlementKeys({ publicKeys: { [ORIGIN]: [{ kid: '1', x: await publicX() }] } })
  expect([...keysFor(ORIGIN).keys()]).toEqual(['1'])
  expect(keysFor('https://other.example.test').size).toBe(0)
  expect((await importEntitlementKeys({}))(ORIGIN).size).toBe(0)
})

it('rejects malformed or repeated public keys', async () => {
  const x = await publicX()
  await expect(importEntitlementKeys({ publicKeys: { [ORIGIN]: [{ kid: '1', x: 'short' }] } })).rejects.toThrow()
  await expect(importEntitlementKeys({ publicKeys: { [ORIGIN]: [{ kid: '1', x }, { kid: '1', x }] } }))
    .rejects.toThrow(/Duplicate publicKeys key id/)
})

it('keeps catalog keys separate from entitlement keys', async () => {
  const entitlementKey = { kid: '1', x: await publicX() }
  const catalogKey = { kid: 'c1', x: await publicX() }
  const config = { publicKeys: { [ORIGIN]: [entitlementKey] }, catalogPublicKeys: { [ORIGIN]: [catalogKey] } }
  expect([...(await importEntitlementKeys(config))(ORIGIN).keys()]).toEqual(['1'])
  expect([...(await importCatalogKeys(config))(ORIGIN).keys()]).toEqual(['c1'])
  await expect(importCatalogKeys({ ...config, catalogPublicKeys: { [ORIGIN]: [{ kid: 'c1', x: entitlementKey.x }] } }))
    .rejects.toThrow(/must differ/)
})

it('publishes the entitlement snapshot and public prices once the account service exists', async () => {
  const { database, cleanup } = openTestDatabase()
  const ctx = new Context()
  try {
    ctx.provide('huaDb', database)
    await ctx.plugin(entitlement)
    expect(ctx.get('huaEntitlements')).toBeUndefined()
    const token = await signToken()
    const fake = createFakeAccount(async op => op.name === 'listPlans'
      ? jsonResponse({ items: [], next_cursor: null })
      : op.name === 'getEntitlements' ? jsonResponse({ token }) : jsonResponse(sampleOverview))
    // The plugin only reads the account methods that the entitlement service declares.
    ctx.provide('huaAccount', fake.account as never)
    await vi.waitFor(() => { expect(ctx.get('huaEntitlements')).toBeDefined() })
    const controller = ctx.get('huaEntitlements')!
    expect(ctx.get('entitlements')?.getState()).toEqual(controller.state())
    const signal = new AbortController().signal
    expect(controller.state().plan).toBeNull()
    await expect(controller.offers(signal)).resolves.toMatchObject({ membership: null, items: [] })
    const stream = controller.watch(signal)[Symbol.asyncIterator]()
    expect((await stream.next()).value).toMatchObject({ state: 'empty' })
    await stream.return?.()
  } finally {
    await ctx.fiber.dispose()
    cleanup()
  }
})

it('fails loud at plugin load when entitlement and catalog public keys match even without huaAccount', async () => {
  const { database, cleanup } = openTestDatabase()
  const ctx = new Context()
  try {
    ctx.provide('huaDb', database)
    const shared = await publicX()
    await expect(ctx.plugin(entitlement, {
      publicKeys: { [ORIGIN]: [{ kid: 'e1', x: shared }] },
      catalogPublicKeys: { [ORIGIN]: [{ kid: 'c1', x: shared }] },
      catalogApiBaseUrl: '',
    })).rejects.toThrow(/must differ/)
    expect(ctx.get('huaCatalog')).toBeUndefined()
  } finally {
    await ctx.fiber.dispose()
    cleanup()
  }
})

it('disables catalog sync cleanly and logs a warning when catalogApiBaseUrl is empty', async () => {
  const { database, cleanup } = openTestDatabase()
  const ctx = new Context()
  const warnings: string[] = []
  ctx.logger.exporter({
    colors: false,
    export: (message) => {
      if (message.name === 'hua-entitlement' && message.type === 'warn') {
        warnings.push(JSON.stringify(message.args))
      }
    },
  })
  const fetchSpy = vi.spyOn(globalThis, 'fetch')
  try {
    ctx.provide('huaDb', database)
    await ctx.plugin(entitlement, { catalogApiBaseUrl: '' })
    expect(ctx.get('huaCatalog')).toBeUndefined()
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(warnings.some(line => line.includes('disabled'))).toBe(true)
  } finally {
    fetchSpy.mockRestore()
    await ctx.fiber.dispose()
    cleanup()
  }
})

it('logs HUA_CATALOG_INVALID and skips polling when catalogPublicKeys has no key for the API origin', async () => {
  const { database, cleanup } = openTestDatabase()
  const ctx = new Context()
  const warnings: string[] = []
  ctx.logger.exporter({
    colors: false,
    export: (message) => {
      if (message.name === 'hua-entitlement' && message.type === 'warn') {
        warnings.push(JSON.stringify(message.args))
      }
    },
  })
  const fetchSpy = vi.spyOn(globalThis, 'fetch')
  try {
    ctx.provide('huaDb', database)
    await ctx.plugin(entitlement, {
      catalogApiBaseUrl: 'http://127.0.0.1:3999',
      catalogPublicKeys: {},
    })
    expect(ctx.get('huaCatalog')).toBeDefined()
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(warnings.some(line => line.includes('HUA_CATALOG_INVALID'))).toBe(true)
  } finally {
    fetchSpy.mockRestore()
    await ctx.fiber.dispose()
    cleanup()
  }
})
