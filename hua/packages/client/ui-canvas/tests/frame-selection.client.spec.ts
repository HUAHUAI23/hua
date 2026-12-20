import { describe, expect, it } from 'vitest'
import type { ModelFrameSelector } from '../src/types.ts'
import { frameSelectionPatch, readFrameSelection } from '../src/client/frame-selection.ts'

const split: ModelFrameSelector = {
  ratioKey: 'ratio', resolutionKey: 'resolution',
  ratios: [{ label: '9:16', value: '9:16' }],
  resolutions: ['720p', '1080p'].map(value => ({ label: value, value })),
}
const folded: ModelFrameSelector = {
  resolutionKey: 'size',
  ratios: [{ label: '4:3', value: '4:3' }],
  resolutions: ['1K', '2K'].map(value => ({ label: value, value })),
  sizes: { '1K': { '4:3': '1152x864' }, '2K': { '4:3': '2368x1776' } },
}

describe('generation toolbar', () => {
  it('reads split keys and writes the new resolution without losing the ratio', () => {
    const selection = readFrameSelection(split, { ratio: '9:16', resolution: '720p' })
    expect(frameSelectionPatch(split, { ...selection, resolution: '1080p' })).toEqual({ ratio: '9:16', resolution: '1080p' })
  })

  it('round trips pixel presets, plain tiers and custom sizes without adding a ratio key', () => {
    const selection = readFrameSelection(folded, { size: '2368x1776' })
    expect(selection).toEqual({ ratio: '4:3', resolution: '2K' })
    expect(frameSelectionPatch(folded, selection)).toEqual({ size: '2368x1776' })
    expect(frameSelectionPatch(folded, { ...selection, resolution: '1K' })).toEqual({ size: '1152x864' })
    expect(readFrameSelection(folded, { size: '2K' })).toEqual({ resolution: '2K' })
    expect(readFrameSelection(folded, { size: '1300x1300' }).custom).toBe('1300x1300')
  })
})
