import { describe, expect, test } from 'bun:test'

import { shouldRunSemanticRecall } from './semantic-asset-recall'

describe('shouldRunSemanticRecall', () => {
  test('stays off when the whole library fits the budget', () => {
    // Nothing is truncated, so recall cannot change the outcome.
    expect(shouldRunSemanticRecall({ assetCount: 9, deterministicPoolSize: 2, limit: 9 })).toBe(false)
  })

  test('runs even when literal matching fills the run-level budget', () => {
    // A single shot may still describe a place or person in other words than the asset name.
    expect(shouldRunSemanticRecall({ assetCount: 500, deterministicPoolSize: 12, limit: 9 })).toBe(true)
  })

  test('runs when the library is large and literal matching falls short', () => {
    // Slots would otherwise be filled from arbitrary library order.
    expect(shouldRunSemanticRecall({ assetCount: 500, deterministicPoolSize: 3, limit: 9 })).toBe(true)
  })
})
