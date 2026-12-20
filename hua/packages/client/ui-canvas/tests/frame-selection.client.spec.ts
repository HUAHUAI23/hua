import { describe, expect, it } from 'vitest'
import { VOLCENGINE_SEEDREAM_5_PRO_FRAME as folded, VOLCENGINE_VIDEO_FRAME as split,
  GOOGLE_GENAI_MODEL_SPECS, volcengineSeedream55Spec } from '@hua/model-catalog'
import { frameSelectionPatch, readFrameSelection } from '../src/client/frame-selection.ts'
import { reconcileModelParams, validateModelParams } from '../src/model-params.ts'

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

  it('keeps shared Gemini fields and resets incompatible count, size and ratio on switching to Imagen', () => {
    const imagen = GOOGLE_GENAI_MODEL_SPECS.find(model => model.displayName === 'Imagen 4')!
    const previous = { count: 10, aspectRatio: '21:9', imageSize: '4K', webSearch: true }
    expect(reconcileModelParams(previous, imagen.ui!, imagen.paramsSchema)).toEqual({
      count: 1, aspectRatio: '1:1', imageSize: '1K', personGeneration: 'allow_adult',
    })
    expect(reconcileModelParams({ ...previous, count: 3, aspectRatio: '9:16' }, imagen.ui!, imagen.paramsSchema))
      .toMatchObject({ count: 3, aspectRatio: '9:16' })
  })

  it('permits automatic size only for layer decomposition when reconciling and validating', () => {
    const { ui, paramsSchema } = volcengineSeedream55Spec
    const params = { size: 'auto', layerDecomposition: true }
    expect(validateModelParams(params, ui!, paramsSchema).valid).toBe(true)
    expect(validateModelParams({ size: 'auto' }, ui!, paramsSchema).valid).toBe(false)
    expect(reconcileModelParams(params, ui!, paramsSchema).size).toBe('auto')
  })
})
