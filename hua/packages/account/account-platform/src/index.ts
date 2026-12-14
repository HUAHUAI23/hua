/** Desktop Host bridge to Electron Main's account-only secure-storage channel. */

import type { Context } from '@deepseek-ai/cordis'
import type { AccountPlatform } from '@hua/account'

interface MainRequest {
  readonly type: 'hua-account-platform'
  readonly requestId: number
  readonly op: string
  readonly [field: string]: unknown
}

interface MainReply {
  readonly type: 'hua-account-platform'
  readonly requestId: number
  readonly ok: boolean
  readonly value?: unknown
  readonly error?: string
}

/** Account platform service backed by one Desktop Host's private IPC connection. */
export class DesktopAccountPlatform implements AccountPlatform {
  readonly #pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  readonly #listener: (message: unknown) => void
  #nextRequestId = 0
  #disposed = false

  constructor(readonly channel: NodeJS.Process = process) {
    this.#listener = message => {
      if (!isReply(message)) return
      const pending = this.#pending.get(message.requestId)
      if (!pending) return
      this.#pending.delete(message.requestId)
      if (message.ok) pending.resolve(message.value)
      else pending.reject(new Error(typeof message.error === 'string' ? message.error : 'Account platform operation failed'))
    }
    channel.on('message', this.#listener)
  }

  readRefreshToken(): Promise<string | null> {
    return this.request('read').then(value => {
      if (value === null || typeof value === 'string') return value
      throw new Error('Account platform returned an invalid secure record')
    })
  }

  async writeRefreshToken(token: string): Promise<void> { await this.request('write', { token }) }
  async deleteRefreshToken(): Promise<void> { await this.request('delete') }
  async openExternal(url: string): Promise<void> { await this.request('open', { url }) }

  async waitForAuthorization(attemptId: string, expiresAt: number, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted()
    const pending = this.request('wait', { attemptId, expiresAt })
    const cancel = (): void => {
      void this.request('cancel', { attemptId }).catch((_cancelFailed: unknown) => {
        // Main also expires the waiter at the server-provided deadline.
      })
    }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      const value = await pending
      if (typeof value !== 'string') throw new Error('Account callback code is invalid')
      return value
    } finally { signal.removeEventListener('abort', cancel) }
  }

  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    this.channel.off('message', this.#listener)
    for (const pending of this.#pending.values()) pending.reject(new Error('Desktop Host account channel closed'))
    this.#pending.clear()
  }

  private request(op: string, fields: Readonly<Record<string, unknown>> = {}): Promise<unknown> {
    if (this.#disposed || !this.channel.connected || this.channel.send === undefined) {
      return Promise.reject(new Error('Desktop Host account channel is unavailable'))
    }
    const send = this.channel.send.bind(this.channel)
    const requestId = ++this.#nextRequestId
    return new Promise((resolve, reject) => {
      this.#pending.set(requestId, { resolve, reject })
      const message: MainRequest = { type: 'hua-account-platform', requestId, op, ...fields }
      try {
        send(message, error => {
          if (error === null) return
          this.#pending.delete(requestId)
          reject(new Error('Desktop Host account request could not be sent', { cause: error }))
        })
      } catch (error) {
        this.#pending.delete(requestId)
        reject(new Error('Desktop Host account request could not be sent', { cause: error }))
      }
    })
  }
}

/** Publish the bridge only while running under the Desktop Host parent process. */
export function apply(ctx: Context): void {
  if (!process.connected) throw new Error('Desktop account platform requires the Desktop Host IPC parent')
  const platform = new DesktopAccountPlatform()
  ctx.effect(() => {
    ctx.provide('huaAccountPlatform', platform)
    return () =>{  platform.dispose(); }
  }, 'desktop account platform')
}

/** Plugin name used by the Desktop profile. */
export const name = 'hua-account-platform'

function isReply(value: unknown): value is MainReply {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && 'type' in value && value.type === 'hua-account-platform'
    && 'requestId' in value && typeof value.requestId === 'number' && Number.isSafeInteger(value.requestId)
    && 'ok' in value && typeof value.ok === 'boolean'
}
