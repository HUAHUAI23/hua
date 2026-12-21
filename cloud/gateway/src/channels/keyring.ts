import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

const nonceBytes = 12
const tagBytes = 16
const keyBytes = 32
const wrappedBytes = nonceBytes + keyBytes + tagBytes

type Binding = { channelId: string; revision: bigint; upstream: string; format: string }
type Envelope = { keyVersion: string; ciphertext: Buffer }

function context({ channelId, revision, upstream, format }: Binding, version: string) {
  return Buffer.from(JSON.stringify(['gateway.channel.v1', channelId, String(revision), upstream, format, version]))
}

function encrypt(key: Buffer, plaintext: Uint8Array, aad: Buffer) {
  const nonce = randomBytes(nonceBytes)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(aad)
  return Buffer.concat([nonce, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()])
}

function decrypt(key: Buffer, sealed: Buffer, aad: Buffer) {
  const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, nonceBytes))
  decipher.setAAD(aad)
  decipher.setAuthTag(sealed.subarray(-tagBytes))
  const bytes = decipher.update(sealed.subarray(nonceBytes, -tagBytes))
  try {
    decipher.final()
    return bytes
  } catch {
    bytes.fill(0)
    throw new Error('Channel authentication failed')
  }
}

/** Gateway-only wrapping keys. Keep earlier versions configured while any pinned call uses them. */
export class ChannelKeyring {
  readonly #keys = new Map<string, Buffer>()
  readonly #active: string

  constructor(active: string, keys: ReadonlyMap<string, Uint8Array>) {
    for (const [version, key] of keys) {
      if (!version.trim() || key.length !== keyBytes) throw new Error('Invalid channel key configuration')
      this.#keys.set(version, Buffer.from(key))
    }
    if (!this.#keys.has(active)) throw new Error('Missing active channel key')
    this.#active = active
  }

  /** A fresh data key per revision. Store the wrapped key followed by the sealed credential. */
  seal(binding: Binding, credential: Uint8Array): Envelope {
    if (!credential.length) throw new Error('Empty channel credential')
    const keyVersion = this.#active
    const aad = context(binding, keyVersion)
    const dataKey = randomBytes(keyBytes)
    try {
      const wrapped = encrypt(this.#keys.get(keyVersion)!, dataKey, aad)
      return { keyVersion, ciphertext: Buffer.concat([wrapped, encrypt(dataKey, credential, aad)]) }
    } finally {
      dataKey.fill(0)
    }
  }

  /** The caller owns the plaintext buffer and must clear it after use. Never try another version. */
  open(binding: Binding, { keyVersion, ciphertext }: Envelope): Buffer {
    const key = this.#keys.get(keyVersion)
    if (!key || ciphertext.length <= wrappedBytes + nonceBytes + tagBytes) {
      throw new Error('Channel credential unavailable')
    }
    const aad = context(binding, keyVersion)
    const dataKey = decrypt(key, ciphertext.subarray(0, wrappedBytes), aad)
    try {
      return decrypt(dataKey, ciphertext.subarray(wrappedBytes), aad)
    } finally {
      dataKey.fill(0)
    }
  }
}
