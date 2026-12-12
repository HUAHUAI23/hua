import { describe, expect, test } from 'bun:test'

import { scriptBatchMetadata } from './streaming-text-executor'

describe('scriptBatchMetadata', () => {
  test('keeps a valid imported batch identity', () => {
    expect(scriptBatchMetadata({
      batchIndex: 3,
      batchLabel: '第 3 批剧本',
      outline: false,
    })).toEqual({ index: 3, label: '第 3 批剧本' })
  })

  test('normalizes untrusted imported batch metadata defensively', () => {
    expect(scriptBatchMetadata({
      batchIndex: -20,
      batchLabel: ' '.repeat(220),
      outline: false,
    })).toEqual({ index: 1, label: 'Batch 1' })
  })

  test('does not mark ordinary revisions as imported files', () => {
    expect(scriptBatchMetadata(undefined)).toBeUndefined()
  })
})
