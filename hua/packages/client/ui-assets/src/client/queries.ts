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

/**
 * Resolve the story-asset scope for a canvas: project canvases share their project scope,
 * while standalone canvases use their own canvas scope.
 * @param canvas - Canvas metadata returned by `canvas.list()`.
 * @returns Project scope when `projectId` is present, otherwise canvas scope.
 */
export function resolveCanvasAssetScope(canvas: Pick<CanvasMeta, 'id' | 'projectId'>): AssetScope {
  return canvas.projectId
    ? { kind: 'project', id: canvas.projectId }
    : { kind: 'canvas', id: canvas.id }
}

/**
 * Compare two asset scopes for kind and id equality.
 * @param a - First asset scope.
 * @param b - Second asset scope.
 * @returns `true` when both scopes target the same kind and id.
 */
export function isSameAssetScope(a: AssetScope, b: AssetScope): boolean {
  return a.kind === b.kind && a.id === b.id
}

/** Query key factory for story assets and available canvas scopes. */
export const storyAssetsKeys = {
  all: ['hua', 'story-assets'] as const,
  scopes: () => ['hua', 'story-assets', 'scopes'] as const,
  scopeLists: (scope: AssetScope) => ['hua', 'story-assets', 'list', scope.kind, scope.id] as const,
  reservedRefs: (scope: AssetScope) => ['hua', 'story-assets', 'reserved-refs', scope.kind, scope.id] as const,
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
  /** Fetch all reserved ref keys in a scope, including soft-deleted tombstones. */
  readonly listReservedRefs?: (scope: AssetScope) => Promise<readonly string[]>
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
  void queryClient.invalidateQueries({ queryKey: storyAssetsKeys.reservedRefs(change.scope) })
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
 * Query all reserved `@ref` keys in the active scope, including soft-deleted tombstones.
 * @param actions - Injected remote actions.
 * @param scope - Active canvas or project scope, or `null` when none exists.
 * @returns TanStack Query result with reserved reference keys.
 */
export function useReservedAssetRefsQuery(actions: StoryAssetsActions, scope: AssetScope | null) {
  return useQuery({
    queryKey: scope ? storyAssetsKeys.reservedRefs(scope) : [...storyAssetsKeys.all, 'reserved-refs', 'none'],
    queryFn: () => {
      if (!scope || !actions.listReservedRefs) return Promise.resolve<readonly string[]>([])
      return actions.listReservedRefs(scope)
    },
    enabled: scope !== null && actions.listReservedRefs !== undefined,
  })
}

/** Variables for {@link useUpsertStoryAssetMutation}. */
export interface UpsertStoryAssetVariables {
  /** Explicit target scope locked when the form opened. */
  readonly scope: AssetScope
  /** Validated create/edit payload. */
  readonly input: AssetInput
}

/**
 * Mutation hook for creating or editing a story asset in an explicit target scope.
 * @param actions - Injected remote actions.
 * @returns TanStack Query mutation handle.
 */
export function useUpsertStoryAssetMutation(actions: StoryAssetsActions) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ scope, input }: UpsertStoryAssetVariables) => actions.upsertAsset(scope, input),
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
