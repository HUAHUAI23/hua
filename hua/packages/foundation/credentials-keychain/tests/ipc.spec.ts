import { EventEmitter } from 'node:events'
import { expect, it, onTestFinished } from 'vitest'
import { createSafeStorageChannel } from '../../../../../apps/desktop/src/safe-storage-channel.ts'
import { DesktopSafeStorageClient } from '../src/index.ts'

it('preserves sanitized Main failures and distinguishes transport failures', async () => {
  const events = new EventEmitter()
  const fail = (): never => { throw new Error('sensitive native details') }
  const main = createSafeStorageChannel({
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptStringAsync: fail,
    decryptStringAsync: fail,
  }, 'linux')
  const receive = main.attach({
    connected: true,
    send(message, callback) {
      events.emit('message', message)
      callback?.(null)
      return true
    },
    kill: fail,
  }, { fail, stopping: () => false })
  const channel = Object.assign(events, {
    connected: true,
    send(message: object, callback: (error: Error | null) => void) {
      callback(null)
      return receive(message)
    },
  })
  const client = new DesktopSafeStorageClient(channel)
  onTestFinished(() => { client.dispose() })

  await expect(client.decryptString(Buffer.from('broken'))).rejects.toMatchObject({
    code: 'HUA_KEYCHAIN_CIPHERTEXT_INVALID',
    message: 'The encrypted credential document cannot be decrypted.',
  })
  await expect(client.encryptString('test-value')).rejects.toMatchObject({
    code: 'HUA_KEYCHAIN_OPERATION_FAILED',
    message: 'The credential operation failed.',
  })
  channel.send = fail
  await expect(client.encryptString('test-value')).rejects.toMatchObject({
    code: 'HUA_KEYCHAIN_STORAGE_UNAVAILABLE',
    message: 'System secure storage is unavailable.',
  })
})
