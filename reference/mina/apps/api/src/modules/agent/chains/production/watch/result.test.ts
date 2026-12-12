import { describe, expect, test } from 'bun:test'
import { ModelCallError } from '../../../../../lib/ai/model-errors'
import { HttpError } from '../../../../../lib/http/http-error'
import { causeOf, isNetworkFailure, parseObservation, watchFailure } from './result'

const valid = {
  picture: [{ from: 0, to: 1, place: 'stage', people: 'dancer', action: 'steps', expression: 'focused', camera: 'wide', words: null }],
  defects: [],
  usable: [{ from: 0, to: 1, note: 'clear movement' }],
  sound: { speech: [{ from: 0, to: 1, text: null }], pauses: [], recognized: false },
  summary: 'A dancer performs on a stage.',
}

describe('production.watch output', () => {
  test('accepts explicit null for optional on-screen text and keeps factual spans', () => {
    const result = parseObservation(JSON.stringify(valid))
    expect(result.picture[0]?.words).toBeUndefined()
    expect(result.sound.speech[0]?.text).toBeUndefined()
    expect(result.usable).toEqual([{ from: 0, to: 1, note: 'clear movement' }])
  })

  test('keeps an observation when nullable descriptive fields are absent', () => {
    const result = parseObservation(JSON.stringify({ ...valid, picture: [{ from: 0, to: 1, place: null, people: null, action: null, expression: null, camera: null, words: null }], defects: null, usable: null, sound: null, summary: null }))
    expect(result.picture[0]).toMatchObject({ from: 0, to: 1, place: '', people: '', action: '', expression: '', camera: '' })
    expect(result.usable).toEqual([])
    expect(result.sound.recognized).toBe(false)
  })

  test('does not invent facts when time bounds are absent', () => {
    expect(() => parseObservation(JSON.stringify({ ...valid, picture: [{ place: 'stage' }] }))).toThrow()
    let failure: ReturnType<typeof watchFailure> | undefined
    try { parseObservation(JSON.stringify({ ...valid, picture: [{ place: 'stage' }] })) } catch (error) { failure = watchFailure(error) }
    expect(failure).toMatchObject({ code: 'MEDIA_VIEWING_OUTPUT_INVALID', stage: 'validate' })
    expect(failure?.issues?.[0]).toContain('picture.0.from:')
    const error = watchFailure(new Error('ignored'), 'watch')
    expect(error).toMatchObject({ code: 'MEDIA_VIEWING_FAILED', stage: 'watch' })
    expect(error.message).not.toContain('ignored')
  })

  test('reports model failure stage without exposing provider text', () => {
    const failure = watchFailure(new ModelCallError('AI_PROVIDER_TIMEOUT', { phase: 'first_chunk' }))
    expect(failure).toMatchObject({ code: 'AI_PROVIDER_TIMEOUT', stage: 'observe', message: 'The selected model could not complete this observation.' })
    expect(failure.details).toMatchObject({ phase: 'first_chunk' })
    expect(failure.message).not.toContain('AI_PROVIDER_TIMEOUT')
  })
})

describe('watch failures say their cause (design 40 §4.3)', () => {
  test('a tool error keeps its own words, local paths taken out', () => {
    const failure = watchFailure(new Error('ffmpeg failed with exit code 1: /tmp/mina-view-x/clip.mp4: Invalid data found'))
    expect(failure.cause).toBe('ffmpeg failed with exit code 1: <path>: Invalid data found')
    expect(causeOf('plain')).toBe('plain')
  })
  test('an error of the service says its own message, such as a range outside the material', () => {
    const failure = watchFailure(new HttpError(400, 'MEDIA_VIEWING_RANGE_OUTSIDE', { fallbackMessage: 'The range starts at 9000 ms; the material is 8000 ms long.' }))
    expect(failure).toMatchObject({ code: 'MEDIA_VIEWING_RANGE_OUTSIDE', message: 'The range starts at 9000 ms; the material is 8000 ms long.' })
  })
  test('only a broken connection while observing is watched again', () => {
    expect(isNetworkFailure({ code: 'AI_NETWORK_ERROR', stage: 'observe', message: 'x' })).toBe(true)
    expect(isNetworkFailure({ code: 'MEDIA_VIEWING_FAILED', stage: 'watch', message: 'x' })).toBe(false)
    expect(isNetworkFailure({ code: 'AI_PROVIDER_TIMEOUT', stage: 'observe', message: 'x' })).toBe(false)
    expect(isNetworkFailure({ code: 'AI_PROVIDER_TIMEOUT', stage: 'observe', message: 'x', details: { failureSource: 'network' } } as never)).toBe(true)
  })
  test('a long cause keeps its start and its end, where a tool writes its error', () => {
    const cause = causeOf(new Error(`ffmpeg failed: ${'frame line '.repeat(800)}Invalid data found when processing input`))!
    expect(cause.length).toBeLessThanOrEqual(4_000)
    expect(cause.startsWith('ffmpeg failed:')).toBe(true)
    expect(cause.endsWith('Invalid data found when processing input')).toBe(true)
  })
})
