import { describe, expect, test } from 'bun:test'
import type { NodeExecutionOutput } from '@mina/contracts/modules/tasks'

import { preparePersistedTaskOutput } from './persisted-task-output'

describe('persisted task output', () => {
  test.each(['data:image/png;base64,cHJpdmF0ZQ==', ' DATA:image/svg+xml,%3Csvg%3E'])('rejects inline media resources without including their body: %s', (url) => {
    const output: NodeExecutionOutput = { resources: [
      { id: 'image', kind: 'image', role: 'generated_image', index: 0, url },
    ], variables: { imageUrls: [url] } }
    try {
      preparePersistedTaskOutput(output)
      throw new Error('Expected inline media to be rejected.')
    } catch (error) {
      expect((error as Error).message).toContain('finalize its resources')
      expect((error as Error).message).not.toContain(url)
    }
  })

  test('repairs derived URLs immutably and preserves non-media variables', () => {
    const output: NodeExecutionOutput = { resources: [
      { id: 'image', kind: 'image', role: 'generated_image', index: 0, url: '/media/image', mediaObjectId: 'image' },
    ], variables: { imageUrls: ['data:image/png;base64,b2xk'], audioUrls: ['data:audio/mpeg;base64,b2xk'], actualCost: 2 } }
    const prepared = preparePersistedTaskOutput(output)
    expect(prepared.variables).toEqual({ imageUrls: ['/media/image'], actualCost: 2 })
    expect(output.variables.imageUrls).toEqual(['data:image/png;base64,b2xk'])
    expect(preparePersistedTaskOutput(prepared)).toBe(prepared)
  })
})
