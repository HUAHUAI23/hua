import { describe, expect, test } from 'bun:test'

import { AssetIntentSchema } from './asset-intent'

const decision = (requirement: Record<string, unknown>) => ({ operation: 'revise', scope: 'selected', targetRefs: ['prop_1'], source: 'none', planImages: false,
  certainty: 'clear', question: '', requirements: [{ title: '洗发水', description: '半透明浅绿色瓶身', evidence: '只改包装外观', ...requirement }] })

describe('asset intent normalization', () => {
  test('a requirement kind or view key outside the vocabulary is read as unclear, not a failed request', () => {
    const parsed = AssetIntentSchema.parse(decision({ kind: 'appearance', renderKey: 'Front View' }))
    expect(parsed.requirements[0]).toMatchObject({ kind: 'unclear', title: '洗发水' })
    expect(parsed.requirements[0]?.renderKey).toBeUndefined()
  })
  test('valid values are kept as they are', () => {
    expect(AssetIntentSchema.parse(decision({ kind: 'state', renderKey: 'object_anchor' })).requirements[0]).toMatchObject({ kind: 'state', renderKey: 'object_anchor' })
  })
})
