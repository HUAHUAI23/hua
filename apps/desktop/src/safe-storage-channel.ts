/** Electron Main endpoint for the private Desktop Host safeStorage channel. */

import { assertNever } from '@deepseek-ai/dsh-util-values'
import { z } from 'zod'
import type { DesktopHostChannel } from './host-process.ts'
import { SAFE_STORAGE_MESSAGE, safeStorageRequest, type SafeStorageRequest, type SafeStorageResult } from './safe-storage-ipc.ts'

type Storage = Pick<Electron.SafeStorage, 'isEncryptionAvailable' | 'getSelectedStorageBackend' | 'encryptString' | 'decryptString'>
type Failure = Extract<SafeStorageResult, { op: 'error' }>
const requestId = z.uuid()

function failure(code: Failure['code']): Failure {
  return { op: 'error', name: 'SafeStorageError', code }
}

function available(storage: Storage, platform: NodeJS.Platform): boolean {
  try {
    if (!storage.isEncryptionAvailable()) return false
    // Linux can report encryption available with a shared, hardcoded password.
    return platform !== 'linux' || ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(storage.getSelectedStorageBackend())
  } catch (_keyringUnavailable) {
    return false
  }
}

function handle(storage: Storage, platform: NodeJS.Platform, request: SafeStorageRequest): SafeStorageResult {
  if (!available(storage, platform)) return failure('SAFE_STORAGE_UNAVAILABLE')
  switch (request.op) {
    case 'probe': return { op: 'probe' }
    case 'encrypt':
      try {
        const bytes = storage.encryptString(request.plaintext)
        if (bytes.length === 0) return failure('SAFE_STORAGE_ENCRYPT_FAILED')
        return { op: 'encrypt', ciphertext: bytes.toString('base64') }
      } catch (_encryptionFailed) {
        return failure('SAFE_STORAGE_ENCRYPT_FAILED')
      }
    case 'decrypt':
      try {
        return { op: 'decrypt', plaintext: storage.decryptString(Buffer.from(request.ciphertext, 'base64')) }
      } catch (_decryptionFailed) {
        return failure('SAFE_STORAGE_DECRYPT_FAILED')
      }
    default: return assertNever(request)
  }
}

/**
 * @param storage - Main's Electron safeStorage.
 * @param platform - OS selecting the keyring availability check.
 * @returns A receiver per child. Only an uncorrelatable request or broken transport fails the Host.
 */
export function createSafeStorageChannel(storage: Storage, platform: NodeJS.Platform): DesktopHostChannel {
  return {
    attach(child, host) {
      return (message) => {
        if (typeof message !== 'object' || message === null || !('type' in message) || message.type !== SAFE_STORAGE_MESSAGE) return false
        if (!child.connected) return true
        const id = requestId.safeParse('requestId' in message ? message.requestId : undefined)
        if (!id.success) {
          host.fail(new Error('Desktop Host sent an invalid safeStorage request ID'))
          child.kill('SIGTERM')
          return true
        }
        const request = safeStorageRequest.safeParse('request' in message ? message.request : undefined)
        let result: SafeStorageResult
        if (host.stopping()) result = failure('SAFE_STORAGE_UNAVAILABLE')
        else if (!request.success) result = failure('SAFE_STORAGE_INVALID_REQUEST')
        else result = handle(storage, platform, request.data)

        // A transport error can retain the decrypted reply.
        const failed = (): void => { host.fail(new Error('Desktop safeStorage reply could not be sent')) }
        try {
          child.send({ type: SAFE_STORAGE_MESSAGE, requestId: id.data, result }, (error) => {
            if (error !== null) failed()
          })
        } catch (_sendFailed) {
          failed()
        }
        return true
      }
    },
  }
}
