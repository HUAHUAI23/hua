/** One read-only safeStorage request from the installed CLI, while Main owns the Electron profile. */
import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { SAFE_STORAGE_MESSAGE, safeStorageRequest } from './safe-storage-ipc.ts'

const envelope = z.strictObject({ type: z.literal(SAFE_STORAGE_MESSAGE), requestId: z.uuid(), request: safeStorageRequest })
const windowsState = z.object({ os_crypt: z.object({ encrypted_key: z.string().min(1) }) })
const credentialDocument = z.object({ version: z.literal(1), refs: z.object({}), records: z.object({}) })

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
    const grantPath = join(home, 'cli-credentials.grant')
    const grant = await readFile(grantPath)
    const ciphertext = await readFile(join(home, 'credentials.enc'))
    if (!grant.length || ciphertext.toString('base64') !== parsed.data.request.ciphertext) return undefined
    if (windowsProfile !== undefined) {
      const state = await readFile(join(windowsProfile, 'Local State'), 'utf8')
      if (!windowsState.safeParse(JSON.parse(state)).success) return undefined
    }
    if (!await storage.isAsyncEncryptionAvailable()) return undefined
    const authorization = await storage.decryptStringAsync(grant)
    if (authorization.result !== JSON.stringify(['hua-cli-credentials', 1, await realpath(home)])) return undefined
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
