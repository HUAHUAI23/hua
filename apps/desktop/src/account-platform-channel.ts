/** Main-process owner of the account Host's encrypted refresh-token and browser channels. */

import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { safeStorage, shell } from 'electron'
import type { DesktopHostChannel, DesktopHostChild } from './host-process.ts'

const MESSAGE = 'hua-account-platform'
const RECORD = 'account-refresh-token.enc'
const MAX_TOKEN_LENGTH = 16_384

interface Waiter {
  readonly child: DesktopHostChild
  readonly attemptId: string
  readonly resolve: (code: string) => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
  readonly signal?: AbortSignal
  readonly abort?: () => void
}

/** Owns one Main-to-Host account channel and the app-private encrypted token record. */
export class DesktopAccountPlatformChannel implements DesktopHostChannel {
  readonly #path: string
  readonly #waiters = new Map<string, Waiter>()
  #child: DesktopHostChild | null = null

  /** Reject outstanding browser callbacks when the Host channel shuts down. */
  dispose(): void {
    for (const waiter of this.#waiters.values()) {
      clearTimeout(waiter.timer)
      if (waiter.abort) waiter.child.off?.('exit', waiter.abort)
      waiter.reject(new Error('Desktop Host account channel closed'))
    }
    this.#waiters.clear()
    this.#child = null
  }

  constructor(home: string) {
    this.#path = join(home, RECORD)
  }

  /** Attach the channel to the single Desktop Host process. */
  attach(child: DesktopHostChild, host: { fail(error: Error): void; stopping(): boolean }): (message: unknown) => boolean {
    if (this.#child !== null && this.#child !== child) this.dispose()
    this.#child = child
    return (message) => {
      if (!isRecord(message) || message.type !== MESSAGE) return false
      if (!Number.isSafeInteger(message.requestId) || typeof message.op !== 'string') {
        host.fail(new Error('Desktop Host sent an invalid account platform request'))
        child.kill('SIGTERM')
        return true
      }
      void this.#handle(child, message).then((value) => {
        if (!child.connected) return
        child.send({ type: MESSAGE, requestId: message.requestId, ok: true, value }, (error) => {
          if (error !== null) host.fail(error)
        })
      }, (error: unknown) => {
        const reason = error instanceof Error ? error.message : 'Account platform operation failed'
        if (!child.connected) return
        child.send({ type: MESSAGE, requestId: message.requestId, ok: false, error: reason }, (sendError) => {
          if (sendError !== null) host.fail(sendError)
        })
      })
      return true
    }
  }

  /** Open only a validated Cloud authorization URL in the user's system browser. */
  async openExternal(value: string): Promise<void> {
    const url = trustedExternalUrl(value)
    await shell.openExternal(url.toString())
  }

  /** Deliver one validated OAuth callback to the matching active Host attempt. */
  receiveAuthorizationUrl(value: string): boolean {
    let url: URL
    try { url = new URL(value) } catch (_invalidUrl) { return false }
    if (url.protocol !== 'hua:' || url.hostname !== 'auth' || url.pathname !== '/callback'
      || url.username || url.password || url.hash) return false
    const codes = url.searchParams.getAll('code')
    if (url.searchParams.size !== 1 || codes.length !== 1 || !/^[A-Za-z0-9_-]{32,512}$/u.test(codes[0] ?? '')) return false
    const waiter = this.#waiters.values().next().value
    if (!waiter) return false
    this.#waiters.delete(waiter.attemptId)
    clearTimeout(waiter.timer)
    if (waiter.abort) waiter.child.off?.('exit', waiter.abort)
    waiter.resolve(codes[0] as string)
    return true
  }

  async #handle(child: DesktopHostChild, message: Record<string, unknown>): Promise<unknown> {
    if (this.#child !== child || !child.connected) throw new Error('Desktop Host account channel is unavailable')
    switch (message.op) {
      case 'read':
        return this.readToken()
      case 'write':
        if (typeof message.token !== 'string' || message.token.length < 32 || message.token.length > MAX_TOKEN_LENGTH) {
          throw new Error('Account refresh token is invalid')
        }
        await this.writeToken(message.token)
        return null
      case 'delete':
        await this.deleteToken()
        return null
      case 'open':
        if (typeof message.url !== 'string') throw new Error('Account authorization URL is invalid')
        await this.openExternal(message.url)
        return null
      case 'wait':
        if (this.#waiters.size > 0) throw new Error('An account authorization is already active')
        return this.waitForAuthorization(child, message)
      case 'cancel':
        if (typeof message.attemptId === 'string') this.cancelWaiter(message.attemptId, child)
        return null
      default:
        throw new Error('Unknown account platform operation')
    }
  }

  async #readToken(): Promise<string | null> {
    let info
    try { info = await lstat(this.#path) } catch (error) {
      if (isErrno(error, 'ENOENT')) return null
      throw new Error('Account secure storage could not be read')
    }
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('Account secure storage record is invalid')
    diagnostic('account token decrypt started')
    assertSecureStorage()
    try {
      const token = safeStorage.decryptString(await readFile(this.#path))
      if (token.length < 32 || token.length > MAX_TOKEN_LENGTH) throw new Error('invalid token length')
      diagnostic('account token decrypt completed')
      return token
    } catch (error) {
      diagnostic('account token decrypt failed')
      throw new Error('Account secure storage record could not be decrypted', { cause: error })
    }
  }

  private readToken(): Promise<string | null> { return this.#readToken() }

  private async writeToken(token: string): Promise<void> {
    diagnostic('account token encrypt started')
    assertSecureStorage()
    const directory = dirname(this.#path)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const temporary = join(directory, `.account-token-${randomUUID()}.tmp`)
    try {
      await writeFile(temporary, safeStorage.encryptString(token), { flag: 'wx', mode: 0o600 })
      await rename(temporary, this.#path)
      diagnostic('account token encrypt completed')
    } catch (error) {
      diagnostic('account token encrypt failed')
      await rm(temporary, { force: true }).catch((_cleanupFailed: unknown) => {
        // The unique encrypted temporary file is not a readable token record.
      })
      throw new Error('Account secure storage record could not be written', { cause: error })
    }
  }

  private async deleteToken(): Promise<void> {
    try { await rm(this.#path) } catch (error) {
      if (!isErrno(error, 'ENOENT')) throw new Error('Account secure storage record could not be deleted', { cause: error })
    }
  }

  private waitForAuthorization(child: DesktopHostChild, message: Record<string, unknown>): Promise<string> {
    if (typeof message.attemptId !== 'string' || !/^[a-f0-9]{32}$/u.test(message.attemptId)
      || typeof message.expiresAt !== 'number' || !Number.isSafeInteger(message.expiresAt)) {
      throw new Error('Account authorization attempt is invalid')
    }
    const { attemptId } = message
    this.cancelWaiter(attemptId, child)
    const remaining = message.expiresAt - Date.now()
    if (remaining <= 0 || remaining > 600_000) return Promise.reject(new Error('Account authorization expired'))
    return new Promise((resolve, reject) => {
      const closeSignal = (): void => {
        const waiter = this.#waiters.get(attemptId)
        if (waiter?.child !== child) return
        this.#waiters.delete(attemptId)
        clearTimeout(waiter.timer)
        child.off?.('exit', disconnected)
        reject(new Error('Desktop Host account channel closed'))
      }
      const disconnected = (): void => {
        closeSignal()
        if (this.#child === child) this.#child = null
      }
      child.on?.('exit', disconnected)
      const timer = setTimeout(() => {
        this.#waiters.delete(attemptId)
        child.off?.('exit', disconnected)
        reject(new Error('Account authorization expired'))
      }, remaining)
      this.#waiters.set(attemptId, { child, attemptId, resolve, reject, timer, abort: disconnected })
    })
  }

  private cancelWaiter(attemptId: string, child: DesktopHostChild): void {
    const waiter = this.#waiters.get(attemptId)
    if (!waiter || waiter.child !== child) return
    this.#waiters.delete(attemptId)
    clearTimeout(waiter.timer)
    if (waiter.abort) waiter.child.off?.('exit', waiter.abort)
    waiter.reject(new Error('Account authorization cancelled'))
  }
}

function assertSecureStorage(): void {
  diagnostic('safeStorage availability check started')
  if (!safeStorage.isEncryptionAvailable()) throw new Error('System secure storage is unavailable')
  if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') {
    throw new Error('Linux secure storage is unavailable')
  }
  diagnostic('safeStorage availability check completed')
}

function diagnostic(message: string): void {
  if (process.env.DSH_DESKTOP_HOST_STDERR === '1') console.error(`desktop account storage: ${message}`)
}

function trustedExternalUrl(value: string): URL {
  const url = new URL(value)
  if (url.protocol === 'https:' || (url.protocol === 'http:' && isLoopback(url.hostname))) return url
  throw new Error('Account verification URL must use HTTPS')
}

function isLoopback(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isErrno(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code
}
