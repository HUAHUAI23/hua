import { expect, it } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { SecretBox } from '../src/payments/secret-box.ts'

const keys = new Map([['1', randomBytes(32)], ['2', randomBytes(32)]])

it('opens earlier key versions after rotation and never stores plaintext', () => {
  const sealed = new SecretBox('1', keys).seal('private', 'row')
  const box = new SecretBox('2', keys)
  expect(box.open(sealed, 'row')).toBe('private')
  expect(box.seal('private', 'row')).toMatchObject({ keyVersion: '2' })
  expect(sealed.ciphertext.includes('private')).toBe(false)
  expect(Bun.inspect(box)).not.toContain(Bun.inspect(keys.get('2')))
})

it('rejects invalid keys, another context, altered bytes and missing versions', () => {
  expect(() => new SecretBox('3', keys)).toThrow('Missing active')
  expect(() => new SecretBox('1', new Map([['1', randomBytes(16)]]))).toThrow('Invalid secret')
  const box = new SecretBox('1', keys)
  const sealed = box.seal('private', 'row')
  expect(() => box.open(sealed, 'other')).toThrow()
  expect(() => box.open({ ...sealed, keyVersion: '3' }, 'row')).toThrow('unavailable')
  const ciphertext = Buffer.from(sealed.ciphertext)
  ciphertext[14]! ^= 1
  expect(() => box.open({ ...sealed, ciphertext }, 'row')).toThrow()
})
