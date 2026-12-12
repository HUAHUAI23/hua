/** Encrypts BYOK secrets with an explicit versioned AES-256-GCM keyring. */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

export interface SealedSecret {
  ciphertext: string
  iv: string
  authTag: string
  keyVersion: number
}

export interface SecretBox {
  seal(plaintext: string, aad: string): SealedSecret
  open(sealed: SealedSecret, aad: string): string
}

export interface SecretKeyring {
  currentVersion: number
  keys: ReadonlyMap<number, Uint8Array>
}

const parseVersion = (value: string, variableName: string): number => {
  const version = Number(value)
  if (!Number.isInteger(version) || version <= 0) {
    throw new Error(`${variableName} must be a positive integer (for example, 1; do not use "v1").`)
  }
  return version
}

const decodeKey = (value: string): Uint8Array => {
  const encoded = value.trim()
  const decoded = Buffer.from(encoded, 'base64')
  if (decoded.byteLength !== 32 || decoded.toString('base64') !== encoded) {
    throw new Error('Every secret encryption key must decode to exactly 32 bytes.')
  }
  return decoded
}

export const parseSecretKeyring = (currentVersionValue: string, serializedKeys: string): SecretKeyring => {
  const currentVersion = parseVersion(
    currentVersionValue,
    'MINA_SECRET_ENCRYPTION_KEY_CURRENT_VERSION',
  )
  const keys = new Map<number, Uint8Array>()

  for (const entry of serializedKeys.split(',').map((item) => item.trim()).filter(Boolean)) {
    const separator = entry.indexOf(':')
    if (separator <= 0 || separator === entry.length - 1) {
      throw new Error(
        'MINA_SECRET_ENCRYPTION_KEYS must contain comma-separated version:base64 entries; a bare Base64 key is not valid.',
      )
    }
    const version = parseVersion(entry.slice(0, separator), 'MINA_SECRET_ENCRYPTION_KEYS entry version')
    if (keys.has(version)) {
      throw new Error(`Secret encryption key version ${version} is duplicated.`)
    }
    keys.set(version, decodeKey(entry.slice(separator + 1)))
  }

  if (!keys.has(currentVersion)) {
    throw new Error('The current secret encryption key version is missing from the keyring.')
  }
  return { currentVersion, keys }
}

export class AesGcmSecretBox implements SecretBox {
  constructor(private readonly keyring: SecretKeyring) {}

  seal(plaintext: string, aad: string): SealedSecret {
    const key = this.keyring.keys.get(this.keyring.currentVersion)
    if (!key) throw new Error('The current secret encryption key is unavailable.')
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(Buffer.from(aad, 'utf8'))
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
    return {
      authTag: cipher.getAuthTag().toString('base64'),
      ciphertext: ciphertext.toString('base64'),
      iv: iv.toString('base64'),
      keyVersion: this.keyring.currentVersion,
    }
  }

  open(sealed: SealedSecret, aad: string): string {
    const key = this.keyring.keys.get(sealed.keyVersion)
    if (!key) throw new Error(`Secret encryption key version ${sealed.keyVersion} is unavailable.`)
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.iv, 'base64'))
      decipher.setAAD(Buffer.from(aad, 'utf8'))
      decipher.setAuthTag(Buffer.from(sealed.authTag, 'base64'))
      return Buffer.concat([
        decipher.update(Buffer.from(sealed.ciphertext, 'base64')),
        decipher.final(),
      ]).toString('utf8')
    } catch {
      throw new Error('The encrypted secret could not be authenticated.')
    }
  }
}

export const credentialSecretAad = (accountId: string, credentialId: string, versionId: string): string =>
  `${accountId}:${credentialId}:${versionId}`
