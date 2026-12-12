import { describe, expect, test } from 'bun:test'

import { continuationFirstFrameOnly } from './capability'

describe('a continuation on a first-frame-only model (design 40 §1)', () => {
  const probe = (modes: string[]) => ({ defaultDurationSeconds: 5, canPrepareVideo: (input: { mode: string }) => modes.includes(input.mode) }) as unknown as Parameters<typeof continuationFirstFrameOnly>[0]
  test('is said only when the model takes a first frame and no reference image', () => {
    expect(continuationFirstFrameOnly(probe(['first_frame', 'text_to_video']))).toBe(true)
    expect(continuationFirstFrameOnly(probe(['reference_images', 'first_frame']))).toBe(false)
    expect(continuationFirstFrameOnly(probe(['text_to_video']))).toBe(false)
  })
})
