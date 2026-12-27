/** Signed release checks use local responses only. */
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { selectPackagedCloud, writePackagedCloud } from '../scripts/prepare-cloud-environment.ts'
import { CLOUD_RESOURCE, readPackagedCloud } from '../src/cloud-environment.ts'
import { ClientReleaseSource } from '../src/client-release.ts'
import { UpdateState } from '../src/update-state.ts'

// Captured from cloud/api/test/fake-platform.ts via POST /v1/admin/client/releases.
const sample = {
  platform: 'windows', arch: 'x64', channel: 'stable', version: '1.2.0', minimum_version: '1.1.0',
  mandatory: false, notes: 'Update', url: 'https://cdn.example.test/client/01a2b588-e52a-7904-8df0-184a46fff18f',
  length: '6', sha256: '9a3a45d01531a20e89ac6ae10b0b0beb0492acd7216a368aa062d1a5fecaf9cd',
  published_at: '2026-12-25T00:00:00.000Z', kid: 'fake-catalog',
  signature: 'a98lnhqG7X-XpaiO7EeTGCPfgnkm4p3GUdu3RzBzk9yrLQAvDi4bl8zSq_epItqhUmZydnw9j4imvVBjOHHVCA',
}
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const cloud = {
  environment: 'staging', schemaVersion: 1, apiBaseUrl: 'https://api.example.test/base/',
  downloadPageUrl: 'https://www.example.test/download',
  mediaOrigins: ['https://objects.example.test'],
  gatewayBaseUrl: 'https://gateway.example.test', entitlementPublicKeys: [],
  catalogPublicKeys: [
    { kid: sample.kid, x: 'YkxrWEbL6nPM7SE_xb28SVa0pl6xrbofz6VIawXhHxU' },
    { kid: 'test', x: publicKey.export({ format: 'jwk' }).x! },
  ],
  artifactOrigins: ['https://cdn.example.test'],
} as const
const target = { platform: 'windows', arch: 'x64', channel: 'stable', currentVersion: '1.1.0' } as const
const failure = { code: 'HUA_UPDATE_MANIFEST_INVALID' }
const request = vi.fn<typeof fetch>()
let dir: string
let state: UpdateState
let source: ClientReleaseSource
const signal = new AbortController().signal

function signed(fields: object) {
  const { signature: _signature, kid: _kid, ...rest } = sample
  const unsigned = { kid: 'test', ...rest, ...fields }
  return { ...unsigned, signature: sign(null, Buffer.from(JSON.stringify(unsigned)), privateKey).toString('base64url') }
}

beforeEach(async () => {
  vi.stubGlobal('fetch', request.mockReset())
  dir = await mkdtemp(join(tmpdir(), 'hua-release-'))
  state = new UpdateState(dir)
  source = new ClientReleaseSource(cloud, target, state)
})
afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(dir, { recursive: true, force: true })
})

it('shares one anonymous request and accepts the fake platform signature', async () => {
  const packaged = selectPackagedCloud({ unsigned: true, skipNotarization: false, cloud: 'staging' }, undefined, {
    staging: { ...cloud, entitlementPublicKeys: [{ kid: 'entitlement', x: 'E'.repeat(43) }] },
  })
  writePackagedCloud(join(dir, CLOUD_RESOURCE), packaged)
  source = new ClientReleaseSource(await readPackagedCloud(dir), target, state)
  request.mockResolvedValueOnce(Response.json(sample))
  const result = source.check(signal)
  expect(source.check(signal)).toBe(result)
  await expect(result).resolves.toMatchObject({ kind: 'optional', release: { length: 6, minimumVersion: '1.1.0' } })
  const { deviceId } = await state.read()
  expect(deviceId).toMatch(/^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/u)
  expect(request).toHaveBeenCalledExactlyOnceWith(
    'https://api.example.test/base/v1/client/latest?platform=windows&arch=x64&channel=stable',
    {
      signal, credentials: 'omit', redirect: 'error',
      headers: {
        'X-Client-Platform': 'windows', 'X-Client-Version': '1.1.0',
        'X-Hua-Device-Id': deviceId,
      },
    },
  )
})

it('rejects changes to every field and unsigned extensions', async () => {
  for (const [key, value] of Object.entries(sample)) {
    request.mockResolvedValueOnce(Response.json({ ...sample, [key]: typeof value === 'boolean' ? !value : value + '1' }))
    await expect(source.check(signal), key).rejects.toMatchObject(failure)
  }
  request.mockResolvedValueOnce(Response.json({ ...sample, extra: true }))
  await expect(source.check(signal)).rejects.toMatchObject(failure)
  expect((await state.read()).publishedAt).toEqual({})
})

it.each([
  { kid: 'unknown' }, { kind: null }, { platform: 'macos' }, { arch: 'arm64' }, { channel: 'nightly' },
  { version: 'v2.0.0' }, { minimum_version: '1.1' }, { minimum_version: '2.0.0' },
  { length: '9007199254740992' }, { length: 6 }, { sha256: 'bad' }, { published_at: 'yesterday' },
  { url: 'https://other.example.test/' }, { url: 'http://cdn.example.test/' },
  { url: 'https://user@cdn.example.test/' }, { url: 'not a URL' },
])('rejects a signed invalid manifest %j', async (fields) => {
  request.mockResolvedValueOnce(Response.json(signed(fields)))
  await expect(source.check(signal)).rejects.toMatchObject(failure)
  expect((await state.read()).publishedAt).toEqual({})
})

it.each([
  [{ extra: { ignored: true } }, 'optional'],
  [{ mandatory: true }, 'mandatory'],
  [{ minimum_version: '1.1.1' }, 'mandatory'],
  [{ version: '1.1.0', mandatory: true }, 'none'],
  [{ version: '1.1.0-beta.1', minimum_version: '1.0.0', mandatory: true }, 'none'],
] as const)('decides %j as %s', async (fields, kind) => {
  request.mockResolvedValueOnce(Response.json(signed(fields)))
  await expect(source.check(signal)).resolves.toMatchObject({ kind })
})

it('defaults to the API origin and skips disabled environments', async () => {
  const disabled = new ClientReleaseSource({ environment: 'none', schemaVersion: 1 }, target, state)
  await expect(disabled.check(signal)).resolves.toEqual({ kind: 'none' })
  expect(request).not.toHaveBeenCalled()
  const { artifactOrigins: _origins, ...settings } = cloud
  const sameOrigin = new ClientReleaseSource(settings, target, state)
  request.mockResolvedValueOnce(Response.json(sample))
  await expect(sameOrigin.check(signal)).rejects.toMatchObject(failure)
  request.mockResolvedValueOnce(Response.json(signed({ url: 'https://api.example.test/file' })))
  await expect(sameOrigin.check(signal)).resolves.toMatchObject({ kind: 'optional' })
})

it('rejects older releases after restart, independently for each channel', async () => {
  request.mockResolvedValueOnce(Response.json(sample))
  await source.check(signal)
  const older = { published_at: '2026-12-24T00:00:00Z' }
  request.mockResolvedValueOnce(Response.json(signed(older)))
  await expect(new ClientReleaseSource(cloud, target, new UpdateState(dir)).check(signal)).rejects.toMatchObject(failure)
  request.mockResolvedValueOnce(Response.json(signed({ ...older, channel: 'nightly' })))
  const nightly = new ClientReleaseSource(cloud, { ...target, channel: 'nightly' }, state)
  await expect(nightly.check(signal)).resolves.toMatchObject({ kind: 'optional' })
})

it('bounds the response by bytes and rejects malformed JSON', async () => {
  const body = JSON.stringify(signed({ notes: '更新' }))
  const padded = body + ' '.repeat(65536 - Buffer.byteLength(body))
  request.mockResolvedValueOnce(new Response(padded))
  await expect(source.check(signal)).resolves.toMatchObject({ kind: 'optional' })
  for (const raw of [padded + ' ', '{']) {
    request.mockResolvedValueOnce(new Response(raw))
    await expect(source.check(signal)).rejects.toMatchObject(failure)
  }
})

it('distinguishes a missing release from service failures and preserves Retry-After', async () => {
  request.mockResolvedValueOnce(Response.json({ code: 'HUA_CLIENT_NOT_FOUND' }, { status: 404 }))
  await expect(source.check(signal)).resolves.toEqual({ kind: 'none' })
  request.mockResolvedValueOnce(Response.json({}, { status: 404 }))
  await expect(source.check(signal)).rejects.toMatchObject({ status: 404 })
  request.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '60' } }))
  await expect(source.check(signal)).rejects.toMatchObject({ status: 429, retryAfter: '60' })
  request.mockRejectedValueOnce(new TypeError('offline'))
  await expect(source.check(signal)).rejects.toMatchObject({ code: 'HUA_UPDATE_UNAVAILABLE' })
})
