import { expect, test } from 'bun:test'
import { durationChoices } from './duration-options'

test('duration shortcuts follow the model range and integer step', () => {
  const choices = durationChoices({ key: 'durationSeconds', label: 'Duration', kind: 'integer', section: 'basic', min: 4, max: 15, step: 1 })
  expect(choices.presets).toEqual([6, 8, 10, 13, 15])
  expect(choices.accepts(11)).toBe(true)
  for (const value of [0, 3, 15.6, 16, NaN]) expect(choices.accepts(value)).toBe(false)
  const limited = durationChoices({ key: 'durationSeconds', label: 'Duration', kind: 'integer', section: 'basic', min: 4, max: 12, step: 2 })
  expect(limited.presets).toEqual([6, 8, 10])
  expect(limited.accepts(7)).toBe(false)
})

test('fixed-duration models expose only supported positive values', () => {
  const choices = durationChoices({ key: 'durationSeconds', label: 'Duration', kind: 'select', section: 'basic', options: [-1, 4, 8].map(value => ({ value: String(value), label: String(value) })) })
  expect(choices.custom).toBe(false)
  expect(choices.presets).toEqual([4, 8])
  expect(choices.accepts(6)).toBe(false)
  expect(choices.accepts(-1)).toBe(false)
})
