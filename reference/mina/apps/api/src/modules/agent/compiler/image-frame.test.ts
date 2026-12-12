import { describe, expect, test } from 'bun:test'

import { characterSheetLayout, imageFrameRatio } from './image-frame'

describe('image frame', () => {
  test('reads the output shape from an aspect ratio or a pixel size, and nothing from a named size', () => {
    expect(imageFrameRatio({ aspectRatio: '16:9' })).toBeCloseTo(16 / 9)
    expect(imageFrameRatio({ aspectRatio: '9:16', size: '2048x2048' })).toBeCloseTo(9 / 16)
    expect(imageFrameRatio({ size: '1536x1024' })).toBeCloseTo(1.5)
    expect(imageFrameRatio({ imageSize: '1024x1792' })).toBeCloseTo(1024 / 1792)
    expect(imageFrameRatio({ size: '2K' })).toBeUndefined()
    expect(imageFrameRatio({ size: 'auto' })).toBeUndefined()
    expect(imageFrameRatio({})).toBeUndefined()
  })

  test('a landscape frame holds a turnaround with a face close-up; anything narrower holds a full body with a face close-up', () => {
    expect(characterSheetLayout(16 / 9)).toBe('turnaround_with_face')
    expect(characterSheetLayout(4 / 3)).toBe('turnaround_with_face')
    expect(characterSheetLayout(1)).toBe('full_body_with_face')
    expect(characterSheetLayout(9 / 16)).toBe('full_body_with_face')
    expect(characterSheetLayout(undefined)).toBe('full_body_with_face')
  })
})
