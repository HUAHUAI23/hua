import { describe, expect, test } from 'bun:test'

import { applyStyleBindPatch, type StyleProfileFields } from './patch'
import { StyleBindPatchSchema } from './schema'

const bound = (): StyleProfileFields => ({
  image: { negativePrompt: 'photorealism', prompt: 'hand-painted gouache, muted palette' },
  referenceNotes: ['matches the moodboard'],
  summary: '手绘水粉，低饱和怀旧色调。',
  video: { prompt: 'gouache texture, soft film grain' },
})

describe('applyStyleBindPatch', () => {
  test('overwrites only the named fields and keeps the rest byte-for-byte', () => {
    const current = bound()
    const applied = applyStyleBindPatch(current, { image: { negativePrompt: 'harsh flash' } })

    expect(applied?.changed).toEqual(['image.negativePrompt'])
    expect(applied?.profile).toEqual({
      image: { negativePrompt: 'harsh flash', prompt: 'hand-painted gouache, muted palette' },
      referenceNotes: ['matches the moodboard'],
      summary: '手绘水粉，低饱和怀旧色调。',
      video: { prompt: 'gouache texture, soft film grain' },
    })
  })

  test('a null negative prompt clears it; an absent one leaves it alone', () => {
    expect(applyStyleBindPatch(bound(), { image: { negativePrompt: null } })?.profile.image)
      .toEqual({ prompt: 'hand-painted gouache, muted palette' })
    expect(applyStyleBindPatch(bound(), { image: { prompt: 'ink wash, wet edges' } })?.profile.image)
      .toEqual({ negativePrompt: 'photorealism', prompt: 'ink wash, wet edges' })
  })

  test('a field restated at its bound value is not reported as overwritten', () => {
    const current = bound()
    const applied = applyStyleBindPatch(current, {
      referenceNotes: ['matches the moodboard'],
      summary: current.summary,
      video: { prompt: '24fps hand-drawn cadence' },
    })

    expect(applied?.changed).toEqual(['video.prompt'])
  })

  test('an empty patch changes nothing', () => {
    const applied = applyStyleBindPatch(bound(), {})

    expect(applied?.changed).toEqual([])
    expect(applied?.profile).toEqual(bound())
  })

  test('reference notes replace the whole list', () => {
    const applied = applyStyleBindPatch(bound(), { referenceNotes: ['new board', 'second board'] })

    expect(applied?.changed).toEqual(['referenceNotes'])
    expect(applied?.profile.referenceNotes).toEqual(['new board', 'second board'])
  })

  test('a first bind needs a whole profile and reports every field it wrote', () => {
    expect(applyStyleBindPatch(undefined, { image: { prompt: 'ink wash' } })).toBeUndefined()

    const applied = applyStyleBindPatch(undefined, {
      image: { prompt: 'ink wash' },
      summary: '水墨。',
      video: { negativePrompt: 'jitter', prompt: 'paper grain drift' },
    })

    expect(applied?.changed).toEqual(['summary', 'image.prompt', 'video.prompt', 'video.negativePrompt'])
    expect(applied?.profile.referenceNotes).toEqual([])
  })
})

describe('StyleBindPatchSchema', () => {
  test('accepts a single-field revision and an empty patch', () => {
    expect(StyleBindPatchSchema.safeParse({ summary: '改成冷调。' }).success).toBe(true)
    expect(StyleBindPatchSchema.safeParse({}).success).toBe(true)
  })

  test('rejects a medium that names no field, so a misspelling is repaired', () => {
    expect(StyleBindPatchSchema.safeParse({ image: {} }).success).toBe(false)
    expect(StyleBindPatchSchema.safeParse({ image: { prmopt: 'typo' } }).success).toBe(false)
  })
})
