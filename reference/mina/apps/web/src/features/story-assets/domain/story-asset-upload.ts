/** Resolves media-upload ownership for project and standalone-workflow assets. */
import type { AssetScope } from '@mina/contracts/modules/story-assets'

export interface StoryAssetUploadOptions {
  purpose: 'story_asset'
  workflowId?: string | undefined
}

export const storyAssetUploadOptions = (scope: AssetScope): StoryAssetUploadOptions => ({
  purpose: 'story_asset',
  ...(scope.type === 'workflow' ? { workflowId: scope.id } : {}),
})
