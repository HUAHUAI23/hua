import { describe, expect, test } from 'bun:test'

import { identityKey } from './plan-graph-to-canvas'

describe('plan item identity', () => {
  test('serializes shot identity with its document host', () => {
    expect(identityKey({ documentId: 'doc_1', kind: 'shot', shotId: 'sh_a1b2' }))
      .toBe('shot:doc_1:sh_a1b2')
    expect(identityKey({ documentId: 'doc_2', kind: 'shot', shotId: 'sh_a1b2' }))
      .not.toBe('shot:doc_1:sh_a1b2')
  })

  test('keeps asset variant identity separate from shot identity', () => {
    expect(identityKey({ kind: 'asset_variant', variantId: 'variant_1' }))
      .toBe('asset_variant:variant_1')
  })
})
