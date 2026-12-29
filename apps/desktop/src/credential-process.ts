/** One read-only safeStorage request from the installed CLI, while Main owns the Electron profile. */
import { readFile, realpath, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { secureStorageAvailable } from './safe-storage-channel.ts'
import type { CliCredentialState } from './ipc.ts'
import { z } from 'zod'
import { SAFE_STORAGE_MESSAGE, safeStorageRequest } from './safe-storage-ipc.ts'

const envelope = z.strictObject({ type: z.literal(SAFE_STORAGE_MESSAGE), requestId: z.uuid(), request: safeStorageRequest })
const windowsState = z.object({ os_crypt: z.object({ encrypted_key: z.string().min(1) }) })
const credentialDocument = z.object({ version: z.literal(1), refs: z.object({}), records: z.object({}) })

const grantFile = 'cli-credentials.grant'

async function grantPayload(home: string): Promise<string> {
  return JSON.stringify(['hua-cli-credentials', 1, await realpath(home)])
}

function missing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

/** Serialize reads and updates across settings pages. A locked keychain must never prevent revocation. */
export class CliCredentialPermission {
  #pending = Promise.resolve()

  constructor(
    private readonly home: string,
    private readonly storage: Pick<Electron.SafeStorage, 'isAsyncEncryptionAvailable' | 'getSelectedStorageBackend' | 'encryptStringAsync' | 'decryptStringAsync'>,
  ) {}

  /** @returns Current permission, distinguishing an unreadable grant from an absent one. */
  get(): Promise<CliCredentialState> {
    return this.#request()
  }

  /**
   * @param enabled - The requested permission from the owned application frame.
   * @returns Confirmed state, or unavailable when the change cannot be confirmed.
   */
  set(enabled: unknown): Promise<CliCredentialState> {
    if (typeof enabled !== 'boolean') return Promise.resolve('unavailable')
    return this.#request(enabled)
  }

  #request(enabled?: boolean): Promise<CliCredentialState> {
    const result = this.#pending.then(() => this.#apply(enabled)).catch(() => 'unavailable' as const)
    this.#pending = result.then(() => undefined)
    return result
  }

  async #apply(enabled?: boolean): Promise<CliCredentialState> {
    const file = join(this.home, grantFile)
    if (enabled === false) {
      try {
        await unlink(file)
      } catch (error) {
        if (!missing(error)) return 'unavailable'
      }
      return 'disabled'
    }
    if (enabled === true) {
      if (!await secureStorageAvailable(this.storage, process.platform)) return 'unavailable'
      const grant = await this.storage.encryptStringAsync(await grantPayload(this.home))
      if (grant.length === 0) return 'unavailable'
      await writeFileAtomic(file, grant, { mode: 0o600, dirMode: 0o700 })
      return 'enabled'
    }
    let grant: Buffer
    try {
      grant = await readFile(file)
    } catch (error) {
      return missing(error) ? 'disabled' : 'unavailable'
    }
    if (!grant.length || !await secureStorageAvailable(this.storage, process.platform)) return 'unavailable'
    const { result } = await this.storage.decryptStringAsync(grant)
    return result === await grantPayload(this.home) ? 'enabled' : 'unavailable'
  }
}

type Storage = Pick<Electron.SafeStorage, 'isAsyncEncryptionAvailable' | 'decryptStringAsync'>

/**
 * Only the current credentials.enc can be read. Recheck the encrypted authorization after any keychain prompt.
 * @param message - Untrusted message from the parent.
 * @param storage - Electron's application-bound encryption service.
 * @param home - Hua data directory already locked by the CLI.
 * @param windowsProfile - Chromium user data directory on Windows, where the original key must already exist.
 * @returns The correlated reply or undefined for every denial, including native exceptions.
 */
export async function credentialReply(message: unknown, storage: Storage, home: string, windowsProfile?: string) {
  const parsed = envelope.safeParse(message)
  if (!parsed.success || parsed.data.request.op !== 'decrypt') return undefined
  try {
    const grantPath = join(home, grantFile)
    const grant = await readFile(grantPath)
    const ciphertext = await readFile(join(home, 'credentials.enc'))
    if (!grant.length || ciphertext.toString('base64') !== parsed.data.request.ciphertext) return undefined
    if (windowsProfile !== undefined) {
      const state = await readFile(join(windowsProfile, 'Local State'), 'utf8')
      if (!windowsState.safeParse(JSON.parse(state)).success) return undefined
    }
    if (!await storage.isAsyncEncryptionAvailable()) return undefined
    const authorization = await storage.decryptStringAsync(grant)
    if (authorization.result !== await grantPayload(home)) return undefined
    const { result: plaintext } = await storage.decryptStringAsync(ciphertext)
    if (!credentialDocument.safeParse(JSON.parse(plaintext)).success || !grant.equals(await readFile(grantPath))) return undefined
    return { type: SAFE_STORAGE_MESSAGE, requestId: parsed.data.requestId, result: { op: 'decrypt', plaintext } }
  } catch (_deniedOrUnreadable) {
    // Neither native errors nor JSON parse errors may leave this process with fragments of the document.
    return undefined
  }
}

/**
 * Handle just one message, without starting the Desktop Host, renderer or crash reporting.
 * @param app - Main application holding the single-instance lock.
 * @param storage - Main's private safeStorage instance.
 * @param home - Data directory shared with the invoking CLI.
 */
export function serveCredentialRequest(app: Electron.App, storage: Storage, home: string): void {
  const fail = (): void => { app.exit(1) }
  if (!app.isPackaged || !process.connected || !process.send || !['darwin', 'win32'].includes(process.platform)) {
    fail()
    return
  }
  process.once('disconnect', fail)
  process.once('error', fail)
  setTimeout(fail, 30_000).unref()
  process.once('message', (message: unknown) => {
    void app.whenReady().then(async () => {
      const reply = await credentialReply(message, storage, home, process.platform === 'win32' ? app.getPath('userData') : undefined)
      if (!reply || !process.connected || !process.send) { fail(); return }
      process.send(reply, (error: Error | null) => { app.exit(error === null ? 0 : 1) })
    }).catch(fail)
  })
}
