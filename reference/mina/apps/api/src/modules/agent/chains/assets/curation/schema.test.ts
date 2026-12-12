import { describe, expect, test } from 'bun:test'

import { parseCurationPlan, plainStateKey } from './schema'

const plan = (operations: unknown[]) => JSON.stringify({ operations })

describe('curation plan parsing', () => {
  test('a state key with underscores, spaces or capitals is read as its lowercase hyphenated form', () => {
    expect(plainStateKey('window_black')).toBe('window-black')
    expect(plainStateKey(' Classroom Smart_Casual ')).toBe('classroom-smart-casual')
    expect(plainStateKey('bloodied')).toBe('bloodied')
    const parsed = parseCurationPlan(plan([
      { op: 'create_variant', assetRef: 'char_voice-cursor', stateKey: 'window_black', title: '窗边', description: '黑色上衣', inheritsFrom: 'base' },
      { op: 'create_variant', assetRef: 'char_voice-cursor', stateKey: 'garden_light', title: '户外', description: '浅色外套', inheritsFrom: 'window_black' },
      { op: 'create_asset', assetType: 'character', name: '男性同事', description: '灰衣' },
    ]))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.value.operations.map(operation => 'stateKey' in operation ? operation.stateKey : undefined)).toEqual(['window-black', 'garden-light', undefined])
    // A state inheriting from a renamed one follows the new spelling; a variant ref is never rewritten.
    expect(parsed.value.operations[1]).toMatchObject({ inheritsFrom: 'window-black' })
    expect(parseCurationPlan(plan([{ op: 'create_variant', assetRef: 'char_a', stateKey: 'Wet', title: 't', description: 'd', inheritsFrom: 'var_char-a-base' }])))
      .toMatchObject({ ok: true, value: { operations: [{ stateKey: 'wet', inheritsFrom: 'var_char-a-base' }] } })
  })

  test('a key with other characters stays as written, so the error names it', () => {
    expect(plainStateKey('雨夜')).toBe('雨夜')
    const parsed = parseCurationPlan(plan([{ op: 'create_variant', assetRef: 'char_a', stateKey: '雨夜', title: 't', description: 'd' }]))
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.errors.join('\n')).toContain('operations.0.stateKey')
  })
})
