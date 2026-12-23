import { describe, expect, it } from 'vitest'
import { isUuidV7, newCanvasId, newNodeId, newOrderId, newSlotItemId, uuidv7, uuidv7Timestamp, UUID_V7_PATTERN } from '../src/index.ts'

describe('uuidv7', () => {
  it('embeds the timestamp and sets the version and variant bits', () => {
    const now = Date.UTC(2026, 11, 12, 8, 30, 0, 123)
    const id = uuidv7(now)
    expect(id).toMatch(UUID_V7_PATTERN)
    expect(uuidv7Timestamp(id)).toBe(now)
  })

  it('accepts the full 48-bit timestamp range', () => {
    expect(uuidv7Timestamp(uuidv7(0))).toBe(0)
    expect(uuidv7Timestamp(uuidv7(2 ** 48 - 1))).toBe(2 ** 48 - 1)
    expect(uuidv7(0).startsWith('00000000-0000-7')).toBe(true)
  })

  it.each([-1, 2 ** 48, 1.5, Number.NaN])('rejects timestamp %s', (now) => {
    expect(() => uuidv7(now)).toThrow(RangeError)
  })

  it('sorts by creation time across milliseconds', () => {
    const ids = [3, 1, 2].map(offset => uuidv7(1_700_000_000_000 + offset))
    expect([...ids].sort().map(uuidv7Timestamp)).toEqual([1_700_000_000_001, 1_700_000_000_002, 1_700_000_000_003])
  })

  it('produces distinct ids within one millisecond', () => {
    const ids = new Set(Array.from({ length: 1000 }, () => uuidv7(1_700_000_000_000)))
    expect(ids.size).toBe(1000)
  })
})

describe('isUuidV7', () => {
  it.each([
    ['trailing newline', '018f3c1e-8b2a-7c4d-9e5f-0123456789ab\n'],
    ['uppercase', '018F3C1E-8B2A-7C4D-9E5F-0123456789AB'],
    ['version 4', '018f3c1e-8b2a-4c4d-9e5f-0123456789ab'],
    ['wrong variant', '018f3c1e-8b2a-7c4d-ce5f-0123456789ab'],
    ['missing hyphens', '018f3c1e8b2a7c4d9e5f0123456789ab'],
  ])('rejects %s', (_label, value) => {
    expect(isUuidV7(value)).toBe(false)
  })

  it('accepts generated entity ids', () => {
    expect(isUuidV7(newCanvasId())).toBe(true)
    expect(isUuidV7(newNodeId())).toBe(true)
    expect(isUuidV7(newSlotItemId())).toBe(true)
    expect(isUuidV7(newOrderId())).toBe(true)
  })

  it('refuses to read a timestamp from a non-UUIDv7 value', () => {
    expect(() => uuidv7Timestamp('not-an-id')).toThrow(TypeError)
  })
})
