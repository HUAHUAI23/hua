/** Covers BYOK envelope uniqueness, AAD isolation, and key rotation. */
import { describe, expect, test } from 'bun:test'

import { AesGcmSecretBox, parseSecretKeyring } from './secret-box'

const encodedKey = (value: number): string => Buffer.alloc(32, value).toString('base64')

describe('AesGcmSecretBox', () => {
  test('uses a fresh IV and binds ciphertext to AAD', () => {
    const box = new AesGcmSecretBox(parseSecretKeyring('1', `1:${encodedKey(1)}`))
    const first = box.seal('provider-secret', 'account:credential:version-1')
    const second = box.seal('provider-secret', 'account:credential:version-1')

    expect(first.ciphertext).not.toBe(second.ciphertext)
    expect(first.iv).not.toBe(second.iv)
    expect(box.open(first, 'account:credential:version-1')).toBe('provider-secret')
    expect(() => box.open(first, 'other:credential:version-1')).toThrow('could not be authenticated')
  })

  test('decrypts old versions while sealing with the current key', () => {
    const oldBox = new AesGcmSecretBox(parseSecretKeyring('1', `1:${encodedKey(1)}`))
    const old = oldBox.seal('old-secret', 'aad')
    const rotated = new AesGcmSecretBox(parseSecretKeyring(
      '2',
      `1:${encodedKey(1)},2:${encodedKey(2)}`,
    ))

    expect(rotated.open(old, 'aad')).toBe('old-secret')
    expect(rotated.seal('new-secret', 'aad').keyVersion).toBe(2)
  })

  test('rejects malformed keyrings', () => {
    expect(() => parseSecretKeyring('v1', `1:${encodedKey(1)}`)).toThrow(
      'MINA_SECRET_ENCRYPTION_KEY_CURRENT_VERSION',
    )
    expect(() => parseSecretKeyring('1', encodedKey(1))).toThrow('bare Base64')
    expect(() => parseSecretKeyring('2', `1:${encodedKey(1)}`)).toThrow('current')
    expect(() => parseSecretKeyring('1', '1:c2hvcnQ=')).toThrow('32 bytes')
    expect(() => parseSecretKeyring('1', `1:${encodedKey(1)}!`)).toThrow('32 bytes')
    expect(() => parseSecretKeyring('1', `1:${encodedKey(1)},1:${encodedKey(2)}`)).toThrow('duplicated')
  })
})
