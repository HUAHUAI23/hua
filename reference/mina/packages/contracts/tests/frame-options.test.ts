import { describe, expect, test } from 'bun:test'
import {
  filterFrameSelector,
  frameSelectionPatch,
  frameSizeFor,
  readFrameSelection,
} from '../src/modules/tasks/frame-options.schemas'
import {
  GOOGLE_IMAGE_FRAME,
  VOLCENGINE_SEEDREAM_5_PRO_FRAME,
  VOLCENGINE_SEEDREAM_5_PRO_LAYER_FRAME,
  VOLCENGINE_SEEDREAM_5_PRO_PIXEL_SIZES,
} from '../src/modules/tasks/image-model-params.schemas'
import { VOLCENGINE_VIDEO_FRAME } from '../src/modules/tasks/video-model-params.schemas'

describe('model frame selectors', () => {
  test('folds a resolution and a ratio into the size each model documents', () => {
    // The same label means different pixels on Pro, which is why each model
    // carries its own table rather than sharing one keyed by the label.
    expect(frameSelectionPatch(VOLCENGINE_SEEDREAM_5_PRO_FRAME, { ratio: '4:3', resolution: '2K' }))
      .toEqual({ size: '2368x1776' })
    expect(frameSelectionPatch(VOLCENGINE_SEEDREAM_5_PRO_FRAME, { ratio: '16:9', resolution: '1K' }))
      .toEqual({ size: '1424x800' })
  })

  test('reads a stored size back as the cell that produced it', () => {
    expect(readFrameSelection(VOLCENGINE_SEEDREAM_5_PRO_FRAME, { size: '2368x1776' }))
      .toEqual({ ratio: '4:3', resolution: '2K' })
    // A bare label is a resolution with no ratio chosen yet.
    expect(readFrameSelection(VOLCENGINE_SEEDREAM_5_PRO_FRAME, {})).toEqual({ resolution: '1K' })
  })

  test('keeps a hand-written size visible instead of pretending it is a cell', () => {
    expect(readFrameSelection(VOLCENGINE_SEEDREAM_5_PRO_FRAME, { size: '2048x1024' }))
      .toEqual({ custom: '2048x1024', resolution: '1K' })
  })

  test('writes each axis to its own parameter when the model splits them', () => {
    expect(frameSelectionPatch(VOLCENGINE_VIDEO_FRAME, { ratio: '9:16', resolution: '1080p' }))
      .toEqual({ ratio: '9:16', resolution: '1080p' })
    expect(readFrameSelection(VOLCENGINE_VIDEO_FRAME, { ratio: 'adaptive', resolution: '480p' }))
      .toEqual({ ratio: 'adaptive', resolution: '480p' })
    expect(frameSelectionPatch(GOOGLE_IMAGE_FRAME, { ratio: '21:9', resolution: '4K' }))
      .toEqual({ aspectRatio: '21:9', imageSize: '4K' })
  })

  test('narrows the grid for models that drop a resolution or pin the ratio', () => {
    expect(filterFrameSelector(VOLCENGINE_VIDEO_FRAME, { resolutions: ['480p', '720p'] })
      .resolutions.map((option) => option.value)).toEqual(['480p', '720p'])
    expect(filterFrameSelector(VOLCENGINE_VIDEO_FRAME, { ratios: ['adaptive'] })
      .ratios.map((option) => option.value)).toEqual(['adaptive'])
    // Layer decomposition offers resolutions alone, and stores the label.
    expect(VOLCENGINE_SEEDREAM_5_PRO_LAYER_FRAME.ratios).toEqual([])
    expect(frameSelectionPatch(VOLCENGINE_SEEDREAM_5_PRO_LAYER_FRAME, { resolution: 'auto' }))
      .toEqual({ size: 'auto' })
  })

  test('every grid cell is a size the parameter schema accepts, at the ratio it claims', () => {
    const proSizes = new Set<string>(Object.values(VOLCENGINE_SEEDREAM_5_PRO_PIXEL_SIZES).flat())
    const matchesRatio = (size: string | undefined, ratio: string): boolean => {
      const [width = 0, height = 0] = (size ?? '').split('x').map(Number)
      const [ratioWidth = 1, ratioHeight = 1] = ratio.split(':').map(Number)
      return height > 0 && Math.abs(width / height - ratioWidth / ratioHeight) < 0.05
    }

    for (const resolution of VOLCENGINE_SEEDREAM_5_PRO_FRAME.resolutions) {
      for (const ratio of VOLCENGINE_SEEDREAM_5_PRO_FRAME.ratios) {
        const size = frameSizeFor(VOLCENGINE_SEEDREAM_5_PRO_FRAME, resolution.value, ratio.value)
        expect(proSizes.has(size ?? '')).toBe(true)
        expect(matchesRatio(size, ratio.value)).toBe(true)
      }
    }
  })
})
