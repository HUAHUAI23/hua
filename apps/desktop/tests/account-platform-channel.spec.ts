import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { DesktopAccountPlatformChannel } from '../src/account-platform-channel.ts'

const electron = vi.hoisted(() => ({
  safeStorage: {
    isEncryptionAvailable: vi.fn(() => true),
    getSelectedStorageBackend: vi.fn(() => 'gnome_libsecret'),
    encryptString: vi.fn((value: string) => Buffer.from(`encrypted:${value}`)),
    decryptString: vi.fn((value: Buffer) => value.toString().replace(/^encrypted:/u, '')),
  },
  shell: { openExternal: vi.fn(async () => {}) },
}))
vi.mock('electron', () => electron)

const roots: string[] = []
afterEach(async () => {
  electron.safeStorage.isEncryptionAvailable.mockReturnValue(true)
  electron.safeStorage.encryptString.mockImplementation((value: string) => Buffer.from(`encrypted:${value}`))
  electron.safeStorage.decryptString.mockImplementation((value: Buffer) => value.toString().replace(/^encrypted:/u, ''))
  electron.shell.openExternal.mockClear()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
  vi.useRealTimers()
})

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'hua-account-channel-'))
  roots.push(root)
  const channel = new DesktopAccountPlatformChannel(root)
  const child = Object.assign(new EventEmitter(), {
    connected: true,
    send: vi.fn((_message: unknown, callback?: (error: Error | null) => void) => { callback?.(null); return true }),
    kill: vi.fn(() => true),
  })
  const receive = channel.attach(child, { fail: vi.fn(), stopping: () => false })
  let requestId = 0
  const request = async (op: string, fields: Record<string, unknown> = {}): Promise<unknown> => {
    const id = ++requestId
    receive({ type: 'hua-account-platform', requestId: id, op, ...fields })
    await vi.waitFor(() => {
      const reply = child.send.mock.calls.at(-1)?.[0]
      expect(typeof reply === 'object' && reply !== null && 'requestId' in reply && reply.requestId === id).toBe(true)
    })
    const reply = child.send.mock.calls.at(-1)?.[0]
    if (typeof reply !== 'object' || reply === null || !('ok' in reply)) throw new Error('invalid reply')
    if (reply.ok) return 'value' in reply ? reply.value : null
    throw new Error(String('error' in reply ? reply.error : 'failed'))
  }
  return { root, channel, child, receive, request }
}

it('stores refresh tokens only as safeStorage ciphertext and rejects invalid records', async () => {
  const harness = await setup()
  const token = 'r'.repeat(48)
  await harness.request('write', { token })
  const bytes = await readFile(join(harness.root, 'account-refresh-token.enc'))
  expect(bytes.toString()).toBe(`encrypted:${token}`)
  expect(await harness.request('read')).toBe(token)
  await expect(harness.request('write', { token: 'short' })).rejects.toThrow('invalid')
})

it('does not query the system keychain when no account token exists', async () => {
  const harness = await setup()
  electron.safeStorage.isEncryptionAvailable.mockClear()

  expect(await harness.request('read')).toBe(null)
  expect(electron.safeStorage.isEncryptionAvailable).not.toHaveBeenCalled()
})

it('delivers a callback once and rejects untrusted or repeated callbacks', async () => {
  const harness = await setup()
  const pending = harness.request('wait', { attemptId: 'a'.repeat(32), expiresAt: Date.now() + 10_000 })
  await new Promise(resolve => setImmediate(resolve))
  expect(harness.channel.receiveAuthorizationUrl(`hua://auth/callback?code=${'c'.repeat(40)}`)).toBe(true)
  expect(await pending).toBe('c'.repeat(40))
  expect(harness.channel.receiveAuthorizationUrl(`https://auth/callback?code=${'d'.repeat(40)}`)).toBe(false)
  expect(harness.channel.receiveAuthorizationUrl(`hua://auth/callback?code=${'c'.repeat(40)}&code=${'d'.repeat(40)}`)).toBe(false)
})

it('cancels the pending callback waiter when its Host exits', async () => {
  const harness = await setup()
  const pending = harness.request('wait', { attemptId: 'b'.repeat(32), expiresAt: Date.now() + 10_000 })
  await new Promise(resolve => setImmediate(resolve))
  harness.child.emit('exit')
  await expect(pending).rejects.toThrow('closed')
})
