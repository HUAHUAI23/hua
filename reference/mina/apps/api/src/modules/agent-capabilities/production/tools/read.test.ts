import { describe, expect, test } from 'bun:test'

import { frameOf } from './read'

describe('reading a frame', () => {
  test('ratios, pixels and other separators read as the frame they mean', () => {
    expect(frameOf('9:16')).toEqual({ aspect: '9:16', nearest: false })
    expect(frameOf('1080x1920')).toEqual({ aspect: '9:16', nearest: false })
    expect(frameOf('1920 × 1080')).toEqual({ aspect: '16:9', nearest: false })
    // A reference's own pixels: the nearest standard frame.
    expect(frameOf('1080:2132')).toEqual({ aspect: '9:16', nearest: true })
    expect(frameOf('0:16')).toBeUndefined()
  })
})
