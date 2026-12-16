/** RunAsNode client for Main's private safeStorage IPC. This module has no Electron runtime dependency. */

import { randomUUID } from 'node:crypto'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { SAFE_STORAGE_MESSAGE, safeStorageResult, type SafeStorageRequest, type SafeStorageResult } from './safe-storage-ipc.ts'

interface Parent extends Pick<NodeJS.EventEmitter, 'on' | 'off'> {
  readonly connected: boolean
  send?(message: object, callback: (error: Error | null) => void): boolean
}

const messages = {
  SAFE_STORAGE_UNAVAILABLE: 'The system keyring is unavailable. Unlock it before retrying.',
  SAFE_STORAGE_INVALID_REQUEST: 'Main rejected the safeStorage request.',
  SAFE_STORAGE_ENCRYPT_FAILED: 'The system keyring could not encrypt the credential.',
  SAFE_STORAGE_DECRYPT_FAILED: 'The system keyring could not decrypt the credential.',
  SAFE_STORAGE_INVALID_REPLY: 'Main returned an invalid safeStorage reply.',
  SAFE_STORAGE_IPC_UNAVAILABLE: 'The private connection to Desktop Main is unavailable.',
  SAFE_STORAGE_TIMEOUT: 'Desktop Main did not answer the safeStorage request in time.',
}

/** Callers must stop the credential operation on any failure, including missing IPC or keyring access. */
export class SafeStorageError extends HarnessError {
  declare readonly code: keyof typeof messages

  constructor(code: keyof typeof messages) {
    super(messages[code], code)
    this.name = 'SafeStorageError'
  }
}

/** One listener pair per Host client. Requests may complete in any order, including across client restarts. */
export class DesktopSafeStorageClient {
  readonly #parent: Parent
  readonly #pending = new Map<string, Pick<PromiseWithResolvers<SafeStorageResult>, 'resolve' | 'reject'>>()
  #disposed = false

  /** @param parent - The Host process connected to Electron Main. */
  constructor(parent: Parent = process) {
    this.#parent = parent
    parent.on('message', this.#receive)
    parent.on('disconnect', this.#disconnect)
  }

  /** Resolves only when Main currently has a usable keyring. Each operation checks again. */
  async probe(): Promise<void> {
    const result = await this.#request({ op: 'probe' })
    if (result.op !== 'probe') throw new SafeStorageError('SAFE_STORAGE_INVALID_REPLY')
  }

  /**
   * @param plaintext - Credential data for Main to encrypt.
   * @returns Opaque bytes suitable for persistence only on success.
   */
  async encryptString(plaintext: string): Promise<Buffer> {
    const result = await this.#request({ op: 'encrypt', plaintext })
    if (result.op !== 'encrypt') throw new SafeStorageError('SAFE_STORAGE_INVALID_REPLY')
    return Buffer.from(result.ciphertext, 'base64')
  }

  /**
   * @param ciphertext - Bytes previously returned by encryptString.
   * @returns Plaintext for use within the Host only.
   */
  async decryptString(ciphertext: Buffer): Promise<string> {
    const result = await this.#request({ op: 'decrypt', ciphertext: ciphertext.toString('base64') })
    if (result.op !== 'decrypt') throw new SafeStorageError('SAFE_STORAGE_INVALID_REPLY')
    return result.plaintext
  }

  /** Detach from the shared IPC connection and reject all outstanding and future calls. */
  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    this.#parent.off('message', this.#receive)
    this.#parent.off('disconnect', this.#disconnect)
    for (const pending of this.#pending.values()) pending.reject(new SafeStorageError('SAFE_STORAGE_IPC_UNAVAILABLE'))
    this.#pending.clear()
  }

  readonly #disconnect = (): void => { this.dispose() }

  readonly #receive = (message: unknown): void => {
    if (typeof message !== 'object' || message === null || !('type' in message) || message.type !== SAFE_STORAGE_MESSAGE
      || !('requestId' in message) || typeof message.requestId !== 'string') return
    const pending = this.#pending.get(message.requestId)
    if (!pending) return
    const result = safeStorageResult.safeParse('result' in message ? message.result : undefined)
    if (!result.success) pending.reject(new SafeStorageError('SAFE_STORAGE_INVALID_REPLY'))
    else if (result.data.op === 'error') pending.reject(new SafeStorageError(result.data.code))
    else pending.resolve(result.data)
  }

  async #request(request: SafeStorageRequest): Promise<SafeStorageResult> {
    if (this.#disposed || !this.#parent.connected || this.#parent.send === undefined) {
      throw new SafeStorageError('SAFE_STORAGE_IPC_UNAVAILABLE')
    }
    const requestId = randomUUID()
    const { promise, resolve, reject } = Promise.withResolvers<SafeStorageResult>()
    this.#pending.set(requestId, { resolve, reject })
    const timer = setTimeout(() => { reject(new SafeStorageError('SAFE_STORAGE_TIMEOUT')) }, 30_000)
    try {
      // IPC errors can retain the credential. Backpressure alone is not a failed send.
      this.#parent.send({ type: SAFE_STORAGE_MESSAGE, requestId, request }, (error) => {
        if (error !== null) reject(new SafeStorageError('SAFE_STORAGE_IPC_UNAVAILABLE'))
      })
    } catch (_sendFailed) {
      reject(new SafeStorageError('SAFE_STORAGE_IPC_UNAVAILABLE'))
    }
    try {
      return await promise
    } finally {
      clearTimeout(timer)
      this.#pending.delete(requestId)
    }
  }
}
