/**
 * Electron Main endpoint for the private Desktop Host safeStorage channel.
 * Requests use Electron's asynchronous safeStorage API, so Main's UI thread keeps running
 * while the system keychain asks the user to authorize Hua.
 */

import { assertNever } from '@deepseek-ai/dsh-util-values'
import { z } from 'zod'
import type { DesktopHostChannel } from './host-process.ts'
import { SAFE_STORAGE_MESSAGE, safeStorageRequest, type SafeStorageRequest, type SafeStorageResult } from './safe-storage-ipc.ts'

type Storage = Pick<Electron.SafeStorage, 'isAsyncEncryptionAvailable' | 'getSelectedStorageBackend' | 'encryptStringAsync' | 'decryptStringAsync'>
type Failure = Extract<SafeStorageResult, { op: 'error' }>
const requestId = z.uuid()

function failure(code: Failure['code']): Failure {
  return { op: 'error', name: 'SafeStorageError', code }
}

/** Check native encryption without accepting Linux's plaintext backend.
 * @param storage - Electron Main storage.
 * @param platform - OS selecting the backend check.
 * @returns Whether protected storage is available.
 */
export async function secureStorageAvailable(storage: Storage, platform: NodeJS.Platform): Promise<boolean> {
  diagnostic('safeStorage availability check started')
  try {
    if (!await storage.isAsyncEncryptionAvailable()) {
      diagnostic('safeStorage availability check unavailable')
      return false
    }
    // Linux can report encryption available with a shared, hardcoded password.
    const isAvailable = platform !== 'linux' || ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(storage.getSelectedStorageBackend())
    diagnostic(`safeStorage availability check completed (${String(isAvailable)})`)
    return isAvailable
  } catch (_keyringUnavailable) {
    diagnostic('safeStorage availability check failed')
    return false
  }
}

async function handle(storage: Storage, platform: NodeJS.Platform, request: SafeStorageRequest): Promise<SafeStorageResult> {
  if (!await secureStorageAvailable(storage, platform)) return failure('SAFE_STORAGE_UNAVAILABLE')
  diagnostic(`safeStorage ${request.op} started`)
  switch (request.op) {
    case 'probe':
      diagnostic('safeStorage probe completed')
      return { op: 'probe' }
    case 'encrypt':
      try {
        const bytes = await storage.encryptStringAsync(request.plaintext)
        if (bytes.length === 0) return failure('SAFE_STORAGE_ENCRYPT_FAILED')
        diagnostic('safeStorage encrypt completed')
        return { op: 'encrypt', ciphertext: bytes.toString('base64') }
      } catch (_encryptionFailed) {
        diagnostic('safeStorage encrypt failed')
        return failure('SAFE_STORAGE_ENCRYPT_FAILED')
      }
    case 'decrypt':
      try {
        const { result: plaintext } = await storage.decryptStringAsync(Buffer.from(request.ciphertext, 'base64'))
        diagnostic('safeStorage decrypt completed')
        return { op: 'decrypt', plaintext }
      } catch (_decryptionFailed) {
        diagnostic('safeStorage decrypt failed')
        return failure('SAFE_STORAGE_DECRYPT_FAILED')
      }
    default: return assertNever(request)
  }
}

function diagnostic(message: string): void {
  if (process.env.DSH_DESKTOP_HOST_STDERR === '1') console.error(`desktop secure storage: ${message}`)
}

/**
 * @param storage - Main's Electron safeStorage.
 * @param platform - OS selecting the keyring availability check.
 * @param waitForVisibleWindow - Resolves once a product window is visible, showing one when none has been shown yet, before
 * Electron storage APIs run, so a system keychain prompt appears over a visible Hua window.
 * @returns A receiver per child. Only an uncorrelatable request or broken transport fails the Host.
 */
export function createSafeStorageChannel(
  storage: Storage,
  platform: NodeJS.Platform,
  waitForVisibleWindow: () => Promise<void> = () => Promise.resolve(),
): DesktopHostChannel {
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
        void (async () => {
          let result: SafeStorageResult
          if (host.stopping()) result = failure('SAFE_STORAGE_UNAVAILABLE')
          else if (!request.success) result = failure('SAFE_STORAGE_INVALID_REQUEST')
          else {
            await waitForVisibleWindow()
            result = host.stopping() ? failure('SAFE_STORAGE_UNAVAILABLE') : await handle(storage, platform, request.data)
          }

          // A transport error can retain the decrypted reply.
          const failed = (): void => { host.fail(new Error('Desktop safeStorage reply could not be sent')) }
          try {
            child.send({ type: SAFE_STORAGE_MESSAGE, requestId: id.data, result }, (error) => {
              if (error !== null) failed()
            })
          } catch (_sendFailed) {
            failed()
          }
        })().catch(() => {
          host.fail(new Error('Desktop safeStorage request could not be completed'))
        })
        return true
      }
    },
  }
}
