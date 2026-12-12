import { describe, expect, test } from 'bun:test'

import { computeDocumentDiffClient } from './document-diff-client'

describe('document diff client', () => {
  test('uses the shared stable source diff when Worker is unavailable', async () => {
    const result = await computeDocumentDiffClient({
      after: '# 场景\n新的对白。',
      before: '# 场景\n旧的对白。',
      format: 'screenplay',
      fromVersion: 1,
      toVersion: 2,
    })
    expect(result.hunks).toHaveLength(1)
    expect(result.hunks[0]?.semantic?.type).toBe('heading')
  })

  test('runs the neutral engine when the caller declares no format', async () => {
    const result = await computeDocumentDiffClient({
      after: '# 场景\n新的对白。',
      before: '# 场景\n旧的对白。',
      fromVersion: 1,
      toVersion: 2,
    })
    expect(result.hunks).toHaveLength(1)
    expect(result.hunks[0]?.semantic).toBeUndefined()
  })
})
