import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createSafeStorageChannel } from '../src/safe-storage-channel.ts'
import { DesktopSafeStorageClient, SafeStorageError } from '../src/safe-storage-client.ts'
import { SAFE_STORAGE_MESSAGE as type } from '../src/safe-storage-ipc.ts'

function main(platform: NodeJS.Platform = 'linux') {
  const storage = {
    isAsyncEncryptionAvailable: vi.fn(async () => true),
    getSelectedStorageBackend: vi.fn<Electron.SafeStorage['getSelectedStorageBackend']>(() => 'gnome_libsecret'),
    encryptStringAsync: vi.fn(async (_plaintext: string) => Buffer.from([0, 255, 128])),
    decryptStringAsync: vi.fn(async (_ciphertext: Buffer) => ({ result: 'secret', shouldReEncrypt: false })),
  }
  const child = {
    connected: true,
    send: vi.fn((_message: unknown, callback?: (error: Error | null) => void) => { callback?.(null); return true }),
    kill: vi.fn(() => true),
  }
  const host = { fail: vi.fn<(error: Error) => void>(), stopping: vi.fn(() => false) }
  const receive = createSafeStorageChannel(storage, platform).attach(child, host)
  async function exchange(request: unknown, result: unknown) {
    const requestId = randomUUID()
    expect(receive({ type, requestId, request })).toBe(true)
    await vi.waitFor(() => { expect(child.send).toHaveBeenLastCalledWith({ type, requestId, result }, expect.any(Function)) })
  }
  return { storage, child, host, receive, exchange }
}

const probe = { op: 'probe' }
const encrypt = { op: 'encrypt', plaintext: 'secret' }
const decrypt = { op: 'decrypt', ciphertext: 'AP+A' }
const unavailable = { op: 'error', name: 'SafeStorageError', code: 'SAFE_STORAGE_UNAVAILABLE' }
const disconnected = { name: 'SafeStorageError', code: 'SAFE_STORAGE_IPC_UNAVAILABLE' }

describe('Main safeStorage channel', () => {
  it('preserves opaque ciphertext bytes and checks availability again after a successful probe', async () => {
    const { storage, exchange } = main('darwin')
    await exchange(probe, probe)
    await exchange(encrypt, { op: 'encrypt', ciphertext: decrypt.ciphertext })
    expect(storage.encryptStringAsync).toHaveBeenCalledWith('secret')
    await exchange(decrypt, { op: 'decrypt', plaintext: encrypt.plaintext })
    expect(storage.decryptStringAsync).toHaveBeenCalledWith(Buffer.from([0, 255, 128]))
    storage.isAsyncEncryptionAvailable.mockResolvedValue(false)
    await exchange(encrypt, unavailable)
    expect(storage.encryptStringAsync).toHaveBeenCalledTimes(1)
    expect(storage.getSelectedStorageBackend).not.toHaveBeenCalled()
  })

  it('waits until an application window is visible before touching safeStorage', async () => {
    const storage = {
      isAsyncEncryptionAvailable: vi.fn(async () => true),
      getSelectedStorageBackend: vi.fn<Electron.SafeStorage['getSelectedStorageBackend']>(() => 'gnome_libsecret'),
      encryptStringAsync: vi.fn(async (_plaintext: string) => Buffer.from([0, 255, 128])),
      decryptStringAsync: vi.fn(async (_ciphertext: Buffer) => ({ result: 'secret', shouldReEncrypt: false })),
    }
    const child = {
      connected: true,
      send: vi.fn((_message: unknown, callback?: (error: Error | null) => void) => { callback?.(null); return true }),
      kill: vi.fn(() => true),
    }
    const host = { fail: vi.fn<(error: Error) => void>(), stopping: vi.fn(() => false) }
    let allowStorage: () => void = () => {}
    const visible = new Promise<void>((resolve) => { allowStorage = resolve })
    const receive = createSafeStorageChannel(storage, 'darwin', () => visible).attach(child, host)
    const requestId = randomUUID()
    expect(receive({ type, requestId, request: encrypt })).toBe(true)
    expect(storage.isAsyncEncryptionAvailable).not.toHaveBeenCalled()
    expect(storage.encryptStringAsync).not.toHaveBeenCalled()

    allowStorage()
    await vi.waitFor(() => { expect(child.send).toHaveBeenCalledTimes(1) })
    expect(storage.isAsyncEncryptionAvailable).toHaveBeenCalledOnce()
    expect(storage.encryptStringAsync).toHaveBeenCalledWith('secret')
    expect(child.send).toHaveBeenCalledWith({ type, requestId, result: { op: 'encrypt', ciphertext: decrypt.ciphertext } }, expect.any(Function))
  })

  it('answers other requests while a keychain authorization is pending, then reports a denial as unavailable', async () => {
    const { storage, child, receive, exchange } = main('darwin')
    let answer: (available: boolean) => void = () => {}
    storage.isAsyncEncryptionAvailable.mockImplementationOnce(() => new Promise<boolean>((resolve) => { answer = resolve }))
    const pendingId = randomUUID()
    expect(receive({ type, requestId: pendingId, request: encrypt })).toBe(true)
    await exchange(probe, probe)
    expect(child.send).not.toHaveBeenCalledWith(expect.objectContaining({ requestId: pendingId }), expect.any(Function))
    answer(false)
    await vi.waitFor(() => {
      expect(child.send).toHaveBeenLastCalledWith({ type, requestId: pendingId, result: unavailable }, expect.any(Function))
    })
    expect(storage.encryptStringAsync).not.toHaveBeenCalled()
  })

  it.each(['basic_text', 'unknown'] as const)('rejects Linux backend %s before touching credentials', async (backend) => {
    const { storage, exchange, host } = main()
    storage.getSelectedStorageBackend.mockReturnValue(backend)
    for (const request of [probe, encrypt, decrypt]) await exchange(request, unavailable)
    expect(storage.encryptStringAsync).not.toHaveBeenCalled()
    expect(storage.decryptStringAsync).not.toHaveBeenCalled()
    expect(host.fail).not.toHaveBeenCalled()
  })

  it('omits native error details from availability, encryption and decryption failures', async () => {
    const { storage, exchange, host } = main()
    const fail = (): never => { throw new Error('native error containing secret') }
    storage.isAsyncEncryptionAvailable.mockImplementationOnce(fail)
    storage.getSelectedStorageBackend.mockImplementationOnce(fail)
    storage.encryptStringAsync.mockImplementationOnce(fail)
    storage.decryptStringAsync.mockImplementationOnce(fail)
    await exchange(probe, unavailable)
    await exchange(probe, unavailable)
    await exchange(encrypt, { ...unavailable, code: 'SAFE_STORAGE_ENCRYPT_FAILED' })
    await exchange(decrypt, { ...unavailable, code: 'SAFE_STORAGE_DECRYPT_FAILED' })
    await exchange(probe, probe)
    expect(host.fail).not.toHaveBeenCalled()
  })

  it('rejects malformed payloads without passing them to Electron and leaves unrelated events alone', async () => {
    const { storage, receive, exchange, child, host } = main()
    expect(receive({ type: 'hua-account-platform' })).toBe(false)
    for (const request of [null, { op: 'write' }, { ...encrypt, plaintext: 1 }, { ...decrypt, ciphertext: '??' },
      { ...decrypt, ciphertext: '' }, { ...probe, path: 'credentials.enc' }]) {
      await exchange(request, { ...unavailable, code: 'SAFE_STORAGE_INVALID_REQUEST' })
    }
    host.stopping.mockReturnValue(true)
    await exchange(decrypt, unavailable)
    expect(storage.isAsyncEncryptionAvailable).not.toHaveBeenCalled()
    expect(receive({ type, requestId: 'secret', request: encrypt })).toBe(true)
    expect(host.fail.mock.calls[0]?.[0].message).not.toContain('secret')
    expect(child.kill).toHaveBeenCalledWith('SIGTERM')
  })

  it('reports failed sends without forwarding a transport error containing plaintext', async () => {
    const { child, host, receive } = main()
    const error = new Error('secret')
    child.send.mockImplementationOnce(() => { throw error })
      .mockImplementationOnce((_message, callback) => { callback?.(error); return false })
    const request = { type, requestId: randomUUID(), request: decrypt }
    receive(request)
    receive(request)
    await vi.waitFor(() => { expect(host.fail).toHaveBeenCalledTimes(2) })
    child.connected = false
    receive(request)
    expect(child.send).toHaveBeenCalledTimes(2)
    expect(host.fail).toHaveBeenCalledTimes(2)
    for (const [failure] of host.fail.mock.calls) {
      expect(failure.message).not.toContain('secret')
      expect(failure.cause).toBeUndefined()
    }
  })
})

function setupClient() {
  const parent = Object.assign(new EventEmitter(), {
    connected: true,
    send: vi.fn((_message: object, callback: (error: Error | null) => void) => { callback(null); return false }),
  })
  const client = new DesktopSafeStorageClient(parent)
  onTestFinished(() => { client.dispose() })
  function reply(index: number, result: unknown, channel: string = type) {
    const sent = parent.send.mock.calls[index]?.[0]
    if (!sent || !('requestId' in sent)) throw new Error('Missing request ID')
    parent.emit('message', { type: channel, requestId: sent.requestId, result })
  }
  return { parent, client, reply }
}

describe('Host safeStorage client', () => {
  it('correlates out-of-order replies across clients, ignoring unrelated messages and late duplicates', async () => {
    const { parent, client, reply } = setupClient()
    const second = new DesktopSafeStorageClient(parent)
    onTestFinished(() => { second.dispose() })
    const a = client.encryptString('one')
    const b = second.encryptString('two')
    const c = client.decryptString(Buffer.from([3]))
    reply(0, unavailable, 'hua-account-platform')
    reply(2, { op: 'decrypt', plaintext: 'three' })
    reply(1, { op: 'encrypt', ciphertext: 'Ag==' })
    reply(1, unavailable)
    reply(0, { op: 'encrypt', ciphertext: 'AQ==' })
    expect(await Promise.all([a, b, c])).toEqual([Buffer.from([1]), Buffer.from([2]), 'three'])
  })

  it('rejects mismatched or invalid replies before the caller can persist a value', async () => {
    const { client, reply } = setupClient()
    for (const [index, result] of [
      { op: 'decrypt', plaintext: 'secret' }, { op: 'encrypt', ciphertext: '!' }, { ...unavailable, code: 'secret' },
    ].entries()) {
      const pending = client.encryptString('secret')
      reply(index, result)
      await expect(pending).rejects.toMatchObject({ name: 'SafeStorageError', code: 'SAFE_STORAGE_INVALID_REPLY' })
    }
  })

  it.each(['disconnect', 'dispose'])('rejects outstanding calls and detaches on %s', async (event) => {
    const { parent, client } = setupClient()
    const pending = [client.probe(), client.encryptString('secret')]
    if (event === 'disconnect') parent.emit('disconnect')
    else client.dispose()
    for (const call of [...pending, client.probe()]) await expect(call).rejects.toMatchObject(disconnected)
    expect(parent.listenerCount('message')).toBe(0)
    expect(parent.listenerCount('disconnect')).toBe(0)
    expect(parent.send).toHaveBeenCalledTimes(2)
  })

  it('handles a missing Main or failed send without retaining the original error', async () => {
    const { parent, client } = setupClient()
    const error = new Error('secret')
    parent.send.mockImplementationOnce(() => { throw error })
      .mockImplementationOnce((_message, callback) => { callback(error); return false })
    for (let i = 0; i < 2; i++) {
      const failure: unknown = await client.encryptString('secret').catch((reason: unknown) => reason)
      expect(failure).toBeInstanceOf(SafeStorageError)
      expect(failure).toMatchObject(disconnected)
      expect(failure).not.toHaveProperty('cause')
      expect(String(failure)).not.toContain('secret')
    }
    parent.connected = false
    await expect(client.probe()).rejects.toMatchObject(disconnected)
  })

  it('bounds unanswered calls and isolates the next request from late replies', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const { client, reply } = setupClient()
    const expired = expect(client.probe()).rejects.toMatchObject({ name: 'SafeStorageError', code: 'SAFE_STORAGE_TIMEOUT' })
    await vi.runAllTimersAsync()
    await expired
    const next = client.probe()
    reply(0, unavailable)
    reply(1, probe)
    await next
    expect(vi.getTimerCount()).toBe(0)
  })
})
