import { expect, test } from 'bun:test'
import { UpdateLanguageModelPreferencesSchema } from '../src/modules/language-models/language-models.schemas'

test('partial preference updates never fill or reset omitted roles during API validation', () => {
  const input = { values: { assistant: 'official-a' } }
  expect(UpdateLanguageModelPreferencesSchema.parse(input)).toEqual(input)
  const workspace = { scope: { type: 'workflow', id: 'canvas' }, values: { assistant: null } }
  expect(UpdateLanguageModelPreferencesSchema.parse(workspace)).toEqual(workspace)
})
