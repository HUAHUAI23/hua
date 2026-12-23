import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

const nonceBytes = 12
const tagBytes = 16

export interface SealedSecret {
  keyVersion: string
  /** Nonce, ciphertext and authentication tag. */
  ciphertext: Buffer
}

/** AES-256-GCM with versioned keys. Keep earlier versions configured while any stored secret uses them. */
export class SecretBox {
  readonly #keys = new Map<string, Buffer>()
  readonly #active: string

  constructor(active: string, keys: ReadonlyMap<string, Uint8Array>) {
    for (const [version, key] of keys) {
      if (!version.trim() || key.length !== 32) throw new Error('Invalid secret encryption key')
      this.#keys.set(version, Buffer.from(key))
    }
    if (!this.#keys.has(active)) throw new Error('Missing active secret encryption key')
    this.#active = active
  }

  seal(plaintext: string, context: string): SealedSecret {
    const nonce = randomBytes(nonceBytes)
    const cipher = createCipheriv('aes-256-gcm', this.#keys.get(this.#active)!, nonce)
    cipher.setAAD(Buffer.from(context))
    const ciphertext = Buffer.concat([nonce, cipher.update(plaintext, 'utf8'), cipher.final(), cipher.getAuthTag()])
    return { keyVersion: this.#active, ciphertext }
  }

  /** Fails unless the context matches the one sealed. Never tries another key version. */
  open({ keyVersion, ciphertext }: SealedSecret, context: string) {
    const key = this.#keys.get(keyVersion)
    if (!key || ciphertext.length < nonceBytes + tagBytes) throw new Error('Sealed secret unavailable')
    const decipher = createDecipheriv('aes-256-gcm', key, ciphertext.subarray(0, nonceBytes))
    decipher.setAAD(Buffer.from(context))
    decipher.setAuthTag(ciphertext.subarray(-tagBytes))
    return Buffer.concat([decipher.update(ciphertext.subarray(nonceBytes, -tagBytes)), decipher.final()]).toString('utf8')
  }
}
