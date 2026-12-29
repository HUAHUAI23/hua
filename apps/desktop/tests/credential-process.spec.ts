/** Only the authorized profile document may leave Main over the single-use CLI connection. */
import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { CliCredentialPermission, credentialReply } from '../src/credential-process.ts'

async function fixture() {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'hua-desktop-grant-')))
  onTestFinished(async () => { await rm(home, { recursive: true, force: true }) })
  const grant = join(home, 'cli-credentials.grant')
  const state = join(home, 'Local State')
  await writeFile(state, JSON.stringify({ os_crypt: { encrypted_key: 'existing' } }))
  await writeFile(join(home, 'credentials.enc'), 'sealed')
  const ciphertext = Buffer.from('sealed').toString('base64')
  const request = { type: 'hua-safe-storage', requestId: randomUUID(), request: { op: 'decrypt', ciphertext } }
  const plaintext = JSON.stringify({ version: 1, refs: { TEST: 'disposable-secret' }, records: {} })
  const storage = {
    isAsyncEncryptionAvailable: vi.fn(async () => true),
    decryptStringAsync: vi.fn(async (bytes: Buffer) => {
      const result = bytes.toString() === 'permit' ? JSON.stringify(['hua-cli-credentials', 1, home]) : plaintext
      return { result, shouldReEncrypt: false }
    }),
  }
  return { home, grant, state, request, plaintext, storage }
}

it('reads the matching document only with the original encrypted grant and Windows profile key', async () => {
  const { home, grant, state, request, plaintext, storage } = await fixture()
  const read = () => credentialReply(request, storage, home, home)
  expect(await read()).toBeUndefined()
  expect(storage.isAsyncEncryptionAvailable).not.toHaveBeenCalled()
  await writeFile(grant, 'permit')
  expect(await read()).toEqual({ type: request.type, requestId: request.requestId, result: { op: 'decrypt', plaintext } })
  await writeFile(state, '{}')
  storage.isAsyncEncryptionAvailable.mockClear()
  expect(await read()).toBeUndefined()
  expect(storage.isAsyncEncryptionAvailable).not.toHaveBeenCalled()
})

it('rejects encryption, arbitrary ciphertext and foreign or malformed grants', async () => {
  const { home, grant, request, storage } = await fixture()
  await writeFile(grant, 'foreign')
  for (const op of [{ op: 'encrypt', plaintext: 'input' }, { op: 'decrypt', ciphertext: 'YWJj' }, { op: 'probe' }]) {
    expect(await credentialReply({ ...request, request: op }, storage, home)).toBeUndefined()
  }
  expect(storage.decryptStringAsync).not.toHaveBeenCalled()
  expect(await credentialReply(request, storage, home)).toBeUndefined()
  expect(storage.decryptStringAsync).toHaveBeenCalledExactlyOnceWith(Buffer.from('foreign'))
})

it('discards revoked reads, locked keychain errors and decrypted data outside the credential document', async () => {
  const { home, grant, request, plaintext, storage } = await fixture()
  const read = () => credentialReply(request, storage, home)
  await writeFile(grant, 'permit')
  storage.isAsyncEncryptionAvailable.mockResolvedValueOnce(false)
  expect(await read()).toBeUndefined()
  storage.decryptStringAsync.mockRejectedValueOnce(new Error(plaintext))
  expect(await read()).toBeUndefined()
  const permit = { result: JSON.stringify(['hua-cli-credentials', 1, home]), shouldReEncrypt: false }
  storage.decryptStringAsync.mockResolvedValueOnce(permit).mockResolvedValueOnce({ result: 'refresh-token', shouldReEncrypt: false })
  expect(await read()).toBeUndefined()
  storage.decryptStringAsync.mockResolvedValueOnce(permit).mockImplementationOnce(async () => {
    await rm(grant)
    return { result: plaintext, shouldReEncrypt: false }
  })
  expect(await read()).toBeUndefined()
})

it('serializes authorization changes and revokes without a keychain prompt', async () => {
  const { home, grant, storage, request, plaintext } = await fixture()
  const protect = {
    ...storage,
    getSelectedStorageBackend: (): 'gnome_libsecret' => 'gnome_libsecret',
    encryptStringAsync: vi.fn(async (value: string) => {
      expect(value).toBe(JSON.stringify(['hua-cli-credentials', 1, home]))
      return Buffer.from('permit')
    }),
  }
  const permission = new CliCredentialPermission(home, protect)
  expect(await permission.get()).toBe('disabled')
  expect(await permission.set('true')).toBe('unavailable')
  expect(protect.isAsyncEncryptionAvailable).not.toHaveBeenCalled()
  await expect(Promise.all([permission.set(true), permission.get(), permission.set(false)])).resolves.toEqual([
    'enabled', 'enabled', 'disabled',
  ])
  expect(await credentialReply(request, storage, home)).toBeUndefined()
  expect(await permission.set(true)).toBe('enabled')
  expect(await new CliCredentialPermission(home, protect).get()).toBe('enabled')
  expect((await credentialReply(request, storage, home))?.result.plaintext).toBe(plaintext)
  protect.isAsyncEncryptionAvailable.mockResolvedValue(false)
  expect(await permission.get()).toBe('unavailable')
  expect(await permission.set(false)).toBe('disabled')
  expect(await permission.set(false)).toBe('disabled')
  expect(await permission.get()).toBe('disabled')
  await writeFile(grant, '')
  expect(await permission.get()).toBe('unavailable')
  expect(await permission.set(false)).toBe('disabled')
  protect.isAsyncEncryptionAvailable.mockResolvedValue(true)
  protect.encryptStringAsync.mockRejectedValueOnce(new Error(plaintext))
  expect(await permission.set(true)).toBe('unavailable')
  expect(await permission.get()).toBe('disabled')
})
