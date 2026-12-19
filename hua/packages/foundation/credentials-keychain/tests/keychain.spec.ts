import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { credentialKey, credentialRef } from '@deepseek-ai/dsh-credentials'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { SafeStorage } from '../src/index.ts'
import { HuaKeychainError, KeychainCredentialProvider, resolveConfig } from '../src/index.ts'

class TestStorage implements SafeStorage {
  failDecrypt = false

  async encryptString(plaintext: string): Promise<Buffer> {
    return Buffer.from(`encrypted:${Buffer.from(plaintext).toString('base64')}`)
  }

  async decryptString(ciphertext: Buffer): Promise<string> {
    if (this.failDecrypt || !ciphertext.toString().startsWith('encrypted:')) throw new Error('failed to decrypt sensitive plaintext')
    return Buffer.from(ciphertext.toString().slice('encrypted:'.length), 'base64').toString()
  }
}

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!()
})

async function mount(path: string, storage: TestStorage) {
  const ctx = new Context()
  const fiber = ctx.plugin((pluginCtx) => {
    new KeychainCredentialProvider(pluginCtx, { path }, storage)
  })
  cleanups.push(async () => { await fiber.dispose() })
  await fiber
  return ctx.credentials
}

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'hua-credentials-keychain-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'credentials.enc')
  const storage = new TestStorage()
  return { provider: await mount(path, storage), path, storage }
}

describe('resolveConfig', () => {
  it('uses HUA_HOME for the encrypted credential filename', () => {
    expect(resolveConfig({}, { HUA_HOME: '/data/hua' })).toEqual({ path: '/data/hua/credentials.enc' })
  })
})

describe('@hua/credentials-keychain', () => {
  it('writes ciphertext with private permissions and resolves the key in Host', async () => {
    const { provider, path } = await fixture()
    const ref = credentialRef('HUA_TEST_KEY')
    const secret = 'sk-test-secret-value'
    await provider.set(ref, secret)

    const ciphertext = await readFile(path)
    expect(ciphertext.toString()).not.toContain(secret)
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    expect((await stat(join(path, '..'))).mode & 0o777).toBe(0o700)
    expect(await provider.resolve(ref)).toEqual({ value: secret, source: 'keychain' })
    const info = await provider.describe(ref)
    expect(info).toMatchObject({ configured: true, source: 'keychain', writable: true })
    expect(info.masked).toContain('sk-test-')
    expect(info.masked).not.toContain(secret)
    expect(JSON.stringify(info)).not.toContain(secret)
  })

  it('uses the atomic document for the full credential CRUD path', async () => {
    const { provider } = await fixture()
    const ref = credentialRef('HUA_TEST_KEY')
    const key = credentialKey('hua-test-plugin', 'default')
    await provider.set(ref, 'first-secret')
    await provider.set(ref, 'second-secret')
    expect(await provider.resolve(ref)).toEqual({ value: 'second-secret', source: 'keychain' })
    await provider.unset(ref)
    expect(await provider.resolve(ref)).toBeUndefined()

    await provider.modifyRecord(key, async () => ({ kind: 'grant', payload: { token: 'grant-secret' } }))
    expect(await provider.readRecord(key)).toEqual({ kind: 'grant', payload: { token: 'grant-secret' } })
    expect(await provider.describeRecord(key)).toEqual({ configured: true, kind: 'grant', writable: true })
    expect(await provider.listRecords()).toEqual([{ key, kind: 'grant' }])
    await provider.deleteRecord(key)
    expect(await provider.readRecord(key)).toBeUndefined()
  })

  it('keeps confirmed ambient authentication configured when reopened', async () => {
    const { provider, path } = await fixture()
    const key = credentialKey('hua-test-plugin', 'ambient')
    await provider.modifyRecord(key, async () => ({ kind: 'api-key' }))

    const reopened = await mount(path, new TestStorage())
    expect(await reopened.readRecord(key)).toStrictEqual({ kind: 'api-key' })
    expect(await reopened.describeRecord(key)).toEqual({ configured: true, kind: 'api-key', writable: true })
  })

  it.each(['constructor', 'toString', '__proto__'])('stores %s as an own name in refs and env', async name => {
    const { provider } = await fixture()
    const ref = credentialRef(name)
    const key = credentialKey('hua-test-plugin', 'env')
    expect(await provider.resolve(ref)).toBeUndefined()
    expect(await provider.describe(ref)).toEqual({ configured: false, writable: true })

    await provider.set(ref, 'test-value')
    await provider.modifyRecord(key, async () => ({ kind: 'api-key', env: { [name]: 'test-env' } }))
    await provider.set(credentialRef('OTHER'), 'other-value')
    expect(await provider.resolve(ref)).toEqual({ value: 'test-value', source: 'keychain' })
    expect(await provider.readRecord(key)).toEqual({ kind: 'api-key', env: { [name]: 'test-env' } })

    await provider.unset(ref)
    expect(await provider.resolve(ref)).toBeUndefined()
    expect(await provider.describe(ref)).toEqual({ configured: false, writable: true })
    expect(await provider.resolve(credentialRef('OTHER'))).toEqual({ value: 'other-value', source: 'keychain' })
  })

  it('preserves concurrent writes to independent references', async () => {
    const { provider, path } = await fixture()
    const otherProvider = await mount(path, new TestStorage())
    const first = credentialRef('HUA_FIRST_KEY')
    const second = credentialRef('HUA_SECOND_KEY')
    await Promise.all([provider.set(first, 'first-secret'), otherProvider.set(second, 'second-secret')])
    expect(await provider.resolve(first)).toEqual({ value: 'first-secret', source: 'keychain' })
    expect(await provider.resolve(second)).toEqual({ value: 'second-secret', source: 'keychain' })
  })

  it('rejects corrupted ciphertext without returning decrypt details', async () => {
    const { provider, path, storage } = await fixture()
    await provider.set(credentialRef('HUA_TEST_KEY'), 'corrupt-test-secret')
    storage.failDecrypt = true
    await expect(provider.resolve(credentialRef('HUA_TEST_KEY'))).rejects.toMatchObject({
      code: 'HUA_KEYCHAIN_CIPHERTEXT_INVALID',
      message: 'The encrypted credential document cannot be decrypted.',
    })
    expect((await readFile(path)).toString()).not.toContain('corrupt-test-secret')
  })

  it('rejects empty values without including them in errors', async () => {
    const { provider } = await fixture()
    await expect(provider.set(credentialRef('HUA_TEST_KEY'), '')).rejects.toBeInstanceOf(HuaKeychainError)
    await expect(provider.set(credentialRef('HUA_TEST_KEY'), '')).rejects.toThrow('The credential operation failed.')
  })

  it('reaches Remote callers with its stable code instead of a generic gateway failure', () => {
    const failure = remoteErrorOf(new HuaKeychainError('HUA_KEYCHAIN_STORAGE_UNAVAILABLE'))
    expect(failure).toMatchObject({ code: 'HUA_KEYCHAIN_STORAGE_UNAVAILABLE', message: 'System secure storage is unavailable.', details: {} })
  })
})
