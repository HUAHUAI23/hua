import { expect, it } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { uuidv7 } from '@hua/ids'
import { ChannelKeyring } from '../src/channels/keyring.ts'

const binding = { channelId: uuidv7(), revision: 9007199254740993n, upstream: 'sample', format: 'chat' }
const credential = randomBytes(40)
const old = randomBytes(32)
const keys = new Map([['old', old], ['current', randomBytes(32)]])
const ring = new ChannelKeyring('current', keys)

it('loads an earlier wrapping key after restart and randomizes every envelope', () => {
  const sealed = new ChannelKeyring('old', keys).seal(binding, credential)
  const current = ring.seal(binding, credential)
  expect(current.keyVersion).toBe('current')
  expect(current.ciphertext).not.toEqual(ring.seal(binding, credential).ciphertext)
  expect(current.ciphertext.includes(credential)).toBe(false)
  expect(ring.open(binding, current)).toEqual(credential)
  expect(ring.open(binding, sealed)).toEqual(credential)
  expect(JSON.stringify(ring)).toBe('{}')
  expect(Bun.inspect(ring)).not.toContain(Bun.inspect(old))
})

it('rejects missing keys, malformed configuration and empty credentials', () => {
  expect(() => new ChannelKeyring('absent', keys)).toThrow('Missing active')
  expect(() => new ChannelKeyring('bad', new Map([['bad', randomBytes(31)]]))).toThrow('Invalid channel')
  expect(() => ring.seal(binding, Buffer.alloc(0))).toThrow('Empty channel')
  const sealed = ring.seal(binding, credential)
  expect(() => ring.open(binding, { ...sealed, keyVersion: 'missing' })).toThrow('unavailable')
  expect(() => ring.open(binding, { ...sealed, ciphertext: Buffer.alloc(0) })).toThrow('unavailable')
})

it('authenticates both envelope parts, the key version and the original destination', () => {
  const sealed = ring.seal(binding, credential)
  const sameKey = new ChannelKeyring('current', new Map([['current', old], ['old', old]]))
  const relabeled = { ...sameKey.seal(binding, credential), keyVersion: 'old' }
  expect(() => sameKey.open(binding, relabeled)).toThrow('authentication failed')
  for (const patch of [{ channelId: uuidv7() }, { revision: 1n }, { upstream: 'other' }, { format: 'other' }]) {
    expect(() => ring.open({ ...binding, ...patch }, sealed)).toThrow('authentication failed')
  }
  for (const offset of [0, sealed.ciphertext.length - 1]) {
    const ciphertext = Buffer.from(sealed.ciphertext)
    ciphertext[offset] = ciphertext[offset]! ^ 1
    expect(() => ring.open(binding, { ...sealed, ciphertext })).toThrow('authentication failed')
  }
})
