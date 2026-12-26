import type { ElectronApplication } from 'playwright/test'

/**
 * Replace only the operating system's secure storage, for machines without a desktop keychain. The Host still
 * writes its encrypted credential file through the product code.
 * @param app - Running Electron application; call again after a restart.
 */
export async function stubSafeStorage(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ safeStorage }) => {
    const scramble = (value: Buffer): Buffer => Buffer.from(value.map(byte => byte ^ 0x5a))
    safeStorage.isEncryptionAvailable = () => true
    safeStorage.getSelectedStorageBackend = () => 'gnome_libsecret'
    safeStorage.encryptString = value => scramble(Buffer.from(value))
    safeStorage.decryptString = value => scramble(value).toString()
  })
}
