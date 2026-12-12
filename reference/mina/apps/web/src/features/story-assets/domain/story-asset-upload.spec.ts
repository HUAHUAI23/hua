/** Verifies that shared-canvas uploads are homed with the workflow owner. */
import { describe, expect, test } from 'bun:test'

import { storyAssetUploadOptions } from './story-asset-upload'

describe('story asset upload context', () => {
  test('includes workflow ownership context for standalone canvases', () => {
    expect(storyAssetUploadOptions({ id: 'workflow_1', type: 'workflow' })).toEqual({
      purpose: 'story_asset',
      workflowId: 'workflow_1',
    })
  })

  test('keeps project uploads account scoped', () => {
    expect(storyAssetUploadOptions({ id: 'project_1', type: 'project' })).toEqual({
      purpose: 'story_asset',
    })
  })
})
