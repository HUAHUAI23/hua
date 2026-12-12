import type { QueryKey } from '@tanstack/react-query'
import type { AssetScope } from '@mina/contracts/modules/story-assets'

export const storyAssetKeys = {
  all: ['story-assets'] as const,
  scope: (scope: AssetScope) => [...storyAssetKeys.all, scope.type, scope.id] as const,
}

export const storyAssetInvalidationKeys = (scope?: AssetScope | undefined): QueryKey[] => [
  scope ? storyAssetKeys.scope(scope) : storyAssetKeys.all,
]
