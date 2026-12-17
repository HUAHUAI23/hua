/** TanStack Query keys, hooks, and invalidation helpers for `@hua/ui-assets`. */
import { QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { CanvasMeta } from '@hua/canvas/types'
import type {
  AssetFilter,
  AssetId,
  AssetInput,
  AssetScope,
  AssetType,
  AssetView,
  StoryAssetsChange,
} from '@hua/story-assets/types'

/** Query key factory for story assets and available canvas scopes. */
export const storyAssetsKeys = {
  all: ['hua', 'story-assets'] as const,
  scopes: () => ['hua', 'story-assets', 'scopes'] as const,
  scopeLists: (scope: AssetScope) => ['hua', 'story-assets', 'list', scope.kind, scope.id] as const,
  list: (scope: AssetScope, type?: AssetType) =>
    ['hua', 'story-assets', 'list', scope.kind, scope.id, type ?? 'all'] as const,
  detail: (id: AssetId) => ['hua', 'story-assets', 'detail', id] as const,
}

/** Remote data and event operations injected into the Story Assets board. */
export interface StoryAssetsActions {
  /** List available canvases used to pick a canvas asset scope. */
  readonly listCanvases: () => Promise<readonly CanvasMeta[]>
  /** Fetch live asset summaries for a scope. */
  readonly listAssets: (scope: AssetScope, filter?: AssetFilter) => Promise<readonly AssetView[]>
  /** Create or update an asset in a scope. */
  readonly upsertAsset: (scope: AssetScope, input: AssetInput) => Promise<AssetView>
  /** Soft-delete an asset and its children. */
  readonly deleteAsset: (id: AssetId) => Promise<void>
  /** Emit a client-side `hua/story-assets/changed` notification after a local write. */
  readonly emitChanged?: (change: StoryAssetsChange) => void
}

/**
 * Create a QueryClient configured for local Host RPC queries.
 * @returns Fresh QueryClient instance owned by the plugin or test harness.
 */
export function createStoryAssetsQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnWindowFocus: false,
      },
      mutations: {
        retry: false,
      },
    },
  })
}

/**
 * Invalidate cached story-asset queries affected by a `hua/story-assets/changed` event.
 * @param queryClient - Active TanStack Query client.
 * @param change - Event payload from Host or Client writes.
 */
export function invalidateStoryAssetsChange(queryClient: QueryClient, change: StoryAssetsChange): void {
  void queryClient.invalidateQueries({ queryKey: storyAssetsKeys.scopeLists(change.scope) })
  if (change.kind === 'scope') {
    void queryClient.invalidateQueries({ queryKey: storyAssetsKeys.scopes() })
    return
  }
  if (change.kind === 'delete') {
    queryClient.removeQueries({ queryKey: storyAssetsKeys.detail(change.assetId) })
    return
  }
  void queryClient.invalidateQueries({ queryKey: storyAssetsKeys.detail(change.assetId) })
}

/**
 * Query available canvases when no explicit scope is supplied.
 * @param actions - Injected remote actions.
 * @param enabled - Whether to load canvases.
 * @returns TanStack Query result with canvas metadata.
 */
export function useCanvasScopesQuery(actions: StoryAssetsActions, enabled: boolean) {
  return useQuery({
    queryKey: storyAssetsKeys.scopes(),
    queryFn: () => actions.listCanvases(),
    enabled,
  })
}

/**
 * Query all live story assets in the active scope.
 * @param actions - Injected remote actions.
 * @param scope - Active canvas or project scope, or `null` when none exists.
 * @returns TanStack Query result with live asset summaries.
 */
export function useStoryAssetsQuery(actions: StoryAssetsActions, scope: AssetScope | null) {
  return useQuery({
    queryKey: scope ? storyAssetsKeys.list(scope) : [...storyAssetsKeys.all, 'none'],
    queryFn: () => {
      if (!scope) return Promise.resolve<readonly AssetView[]>([])
      return actions.listAssets(scope)
    },
    enabled: scope !== null,
  })
}

/**
 * Mutation hook for creating or editing a story asset.
 * @param actions - Injected remote actions.
 * @param scope - Target scope for the write.
 * @returns TanStack Query mutation handle.
 */
export function useUpsertStoryAssetMutation(actions: StoryAssetsActions, scope: AssetScope | null) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (input: AssetInput) => {
      if (!scope) throw new Error('No active scope')
      return actions.upsertAsset(scope, input)
    },
    onSuccess: (saved) => {
      const change: StoryAssetsChange = { kind: 'upsert', scope: saved.scope, assetId: saved.id }
      invalidateStoryAssetsChange(queryClient, change)
      actions.emitChanged?.(change)
    },
  })
}

/**
 * Mutation hook for soft-deleting a story asset.
 * @param actions - Injected remote actions.
 * @returns TanStack Query mutation handle.
 */
export function useDeleteStoryAssetMutation(actions: StoryAssetsActions) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (asset: AssetView) => {
      await actions.deleteAsset(asset.id)
      return asset
    },
    onSuccess: (deleted) => {
      const change: StoryAssetsChange = { kind: 'delete', scope: deleted.scope, assetId: deleted.id }
      invalidateStoryAssetsChange(queryClient, change)
      actions.emitChanged?.(change)
    },
  })
}
