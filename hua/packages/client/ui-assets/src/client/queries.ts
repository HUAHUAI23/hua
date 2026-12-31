/** TanStack Query keys, hooks, and invalidation helpers for `@hua/ui-assets`. */
import { QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { CanvasListValue } from '@hua/canvas-yjs/types'
import type { MediaObjectId } from '@hua/ids'
import type { CanvasMeta } from '@hua/canvas/types'
import type {
  AddImageRequest,
  AssetDetail,
  AssetFilter,
  AssetId,
  AssetImage,
  AssetImageId,
  AssetInput,
  AssetScope,
  AssetType,
  AssetView,
  StoryAssetsChange,
  UpdateImageInput,
  VariantId, VoiceAction,
} from '@hua/story-assets/types'
import type { CanvasFocus } from '@hua/ui-layout/client'
import type { MediaViewerOpenRequest } from '@hua/ui-media/client'
import type {
  OpenAssetImageNodeRequest,
  OpenAssetImageNodeResult,
  SaveAssetVariantRequest,
  UploadAssetImageRequest,
} from '../types.ts'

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
  /** Script documents and writing projects on this canvas or in its workspace. */
  readonly hasScript?: (canvas: CanvasMeta) => Promise<boolean>
  /** List available canvases used to pick a canvas asset scope. */
  directory?(): Promise<CanvasListValue>
  libraryDirectory?(): Promise<CanvasListValue & { unreadableIds: readonly string[] }>
  libraryStories?(scope: AssetScope): Promise<{ items: readonly AssetView[]; incomplete: boolean }>
  readonly listCanvases: () => Promise<readonly CanvasMeta[]>
  /** Create the first standalone canvas without leaving the assets board. */
  readonly createCanvas?: (title: string) => Promise<CanvasMeta>
  /** Fetch live asset summaries for a scope. */
  readonly listAssets: (scope: AssetScope, filter?: AssetFilter) => Promise<readonly AssetView[]>
  /** Fetch all reserved ref keys in a scope, including soft-deleted tombstones. */
  readonly listReservedRefs?: (scope: AssetScope) => Promise<readonly string[]>
  /** Fetch a full asset detail snapshot with variants and image bindings. */
  readonly getAsset?: (id: AssetId) => Promise<AssetDetail>
  /** Create or update an asset (and optionally merge variants) in a scope. */
  readonly upsertAsset: (scope: AssetScope, input: AssetInput) => Promise<AssetView>
  /** Copy an asset with its states, images and voices into another scope under the given name. */
  readonly copyAsset?: (id: AssetId, scope: AssetScope, name: string) => Promise<AssetView>
  /** Create or update a single variant on Host while preserving the asset's current metadata (such as name). */
  readonly saveVariant?: (request: SaveAssetVariantRequest) => Promise<AssetView>
  /** Soft-delete an asset and its children. */
  readonly deleteAsset: (id: AssetId) => Promise<void>
  /** Soft-delete a non-default variant and its image bindings. */
  readonly deleteVariant?: (id: VariantId) => Promise<void>
  readonly removeVideo?: (id: AssetId, mediaId: MediaObjectId) => Promise<void>
  readonly changeVoice?: (id: AssetId, mediaId: MediaObjectId, action: VoiceAction) => Promise<void>
  /** Bind an existing media object to a variant. */
  readonly addImage?: (variantId: VariantId, input: AddImageRequest) => Promise<AssetImage>
  /** Upload a local image to `@hua/media-store` and bind it to a variant. */
  readonly uploadImage?: (request: UploadAssetImageRequest) => Promise<AssetImage>
  /** Update caption or primary status of an image binding. */
  readonly updateImage?: (id: AssetImageId, input: UpdateImageInput) => Promise<AssetImage>
  /** Remove an image binding from its variant. */
  readonly removeImage?: (imageId: AssetImageId) => Promise<void>
  /** Locate or create an image-generation node for an asset/variant on the target canvas. */
  readonly openImageNode?: (request: OpenAssetImageNodeRequest) => Promise<OpenAssetImageNodeResult>
  /** Open the frame-wide `@hua/ui-media` viewer overlay. */
  readonly openMedia?: (request: MediaViewerOpenRequest) => void
  /** Navigate the canvas panel to a specific canvas and node. */
  readonly navigateCanvas?: (target: CanvasFocus) => void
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
  void queryClient.invalidateQueries({ queryKey: [...storyAssetsKeys.all, 'library'] })
  void queryClient.invalidateQueries({ queryKey: [...storyAssetsKeys.all, 'media'] })
  void queryClient.invalidateQueries({ queryKey: storyAssetsKeys.scopeLists(change.scope) })
  void queryClient.invalidateQueries({ queryKey: storyAssetsKeys.reservedRefs(change.scope) })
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
 * @param library - Allow a partial directory in the library's separate cache entry.
 * @returns TanStack Query result with canvas metadata.
 */
export function useCanvasScopesQuery(actions: StoryAssetsActions, enabled: boolean, library = false) {
  return useQuery({
    queryKey: library ? [...storyAssetsKeys.scopes(), 'library'] : storyAssetsKeys.scopes(),
    queryFn: async (): Promise<Pick<CanvasListValue, 'workspaces' | 'currentProjectId' | 'items'> & { unreadableIds?: readonly string[] }> => {
      if (library && actions.libraryDirectory) return actions.libraryDirectory()
      return actions.directory ? actions.directory() : { items: await actions.listCanvases() }
    },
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

/**
 * Query full hydrated detail (variants and images) for one selected story asset.
 * @param actions - Injected remote actions.
 * @param assetId - Selected asset ID, or `null` when detail is closed.
 * @returns TanStack Query result with `AssetDetail`.
 */
export function useStoryAssetDetailQuery(actions: StoryAssetsActions, assetId: AssetId | null) {
  return useQuery({
    queryKey: assetId ? storyAssetsKeys.detail(assetId) : [...storyAssetsKeys.all, 'detail', 'none'],
    queryFn: () => {
      if (!assetId || !actions.getAsset) {
        return Promise.reject(new Error('HUA_ASSET_NOT_FOUND'))
      }
      return actions.getAsset(assetId)
    },
    enabled: assetId !== null && actions.getAsset !== undefined,
  })
}

/** Variables for {@link useCopyStoryAssetMutation}. */
export interface CopyStoryAssetVariables {
  /** Asset to copy. */
  readonly id: AssetId
  /** Destination scope. */
  readonly scope: AssetScope
  /** Name of the copy. */
  readonly name: string
}

/**
 * Mutation hook for copying an asset into another scope.
 * @param actions - Injected remote actions.
 * @returns TanStack Query mutation handle.
 */
export function useCopyStoryAssetMutation(actions: StoryAssetsActions) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, scope, name }: CopyStoryAssetVariables) => {
      if (!actions.copyAsset) throw new Error('HUA_ASSET_STORAGE_FAILED')
      return actions.copyAsset(id, scope, name)
    },
    onSuccess: ({ id, scope }) => {
      const change: StoryAssetsChange = { kind: 'upsert', scope, assetId: id }
      invalidateStoryAssetsChange(queryClient, change)
      actions.emitChanged?.(change)
    },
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
 * Mutation hook for creating or editing a story asset (or merging its variants) in an explicit target scope.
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
 * Mutation hook for creating or updating one variant while preserving the asset's authoritative Host name.
 * @param actions - Injected remote actions.
 * @returns TanStack Query mutation handle.
 */
export function useSaveVariantMutation(actions: StoryAssetsActions) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (request: SaveAssetVariantRequest) => {
      if (!actions.saveVariant) throw new Error('HUA_ASSET_STORAGE_FAILED')
      return actions.saveVariant(request)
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

/** Variables for {@link useDeleteVariantMutation}. */
export interface DeleteVariantVariables {
  /** Owning asset scope for cache invalidation. */
  readonly scope: AssetScope
  /** Owning asset ID. */
  readonly assetId: AssetId
  /** Non-default variant ID to soft-delete. */
  readonly variantId: VariantId
}

/**
 * Mutation hook for soft-deleting a non-default variant.
 * @param actions - Injected remote actions.
 * @returns TanStack Query mutation handle.
 */
export function useDeleteVariantMutation(actions: StoryAssetsActions) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ variantId, scope, assetId }: DeleteVariantVariables) => {
      if (!actions.deleteVariant) throw new Error('HUA_ASSET_STORAGE_FAILED')
      await actions.deleteVariant(variantId)
      return { scope, assetId }
    },
    onSuccess: ({ scope, assetId }) => {
      const change: StoryAssetsChange = { kind: 'upsert', scope, assetId }
      invalidateStoryAssetsChange(queryClient, change)
      actions.emitChanged?.(change)
    },
  })
}

/** Variables for {@link useUploadAssetImageMutation}. */
export interface UploadAssetImageVariables {
  /** Owning asset scope for cache invalidation. */
  readonly scope: AssetScope
  /** Owning asset ID. */
  readonly assetId: AssetId
  /** Upload request payload. */
  readonly request: UploadAssetImageRequest
}

/**
 * Mutation hook for uploading a local image and binding it to a variant.
 * @param actions - Injected remote actions.
 * @returns TanStack Query mutation handle.
 */
export function useUploadAssetImageMutation(actions: StoryAssetsActions) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ scope, assetId, request }: UploadAssetImageVariables) => {
      if (!actions.uploadImage) throw new Error('HUA_ASSET_STORAGE_FAILED')
      const image = await actions.uploadImage(request)
      return { scope, assetId, image }
    },
    onSuccess: ({ scope, assetId }) => {
      const change: StoryAssetsChange = { kind: 'upsert', scope, assetId }
      invalidateStoryAssetsChange(queryClient, change)
      actions.emitChanged?.(change)
    },
  })
}

/** Variables for {@link useUpdateAssetImageMutation}. */
export interface UpdateAssetImageVariables {
  /** Owning asset scope for cache invalidation. */
  readonly scope: AssetScope
  /** Owning asset ID. */
  readonly assetId: AssetId
  /** Image binding ID to update. */
  readonly imageId: AssetImageId
  /** Metadata update payload. */
  readonly input: UpdateImageInput
}

/**
 * Mutation hook for updating an image binding (e.g. setting primary image or caption).
 * @param actions - Injected remote actions.
 * @returns TanStack Query mutation handle.
 */
export function useUpdateAssetImageMutation(actions: StoryAssetsActions) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ scope, assetId, imageId, input }: UpdateAssetImageVariables) => {
      if (!actions.updateImage) throw new Error('HUA_ASSET_STORAGE_FAILED')
      const image = await actions.updateImage(imageId, input)
      return { scope, assetId, image }
    },
    onSuccess: ({ scope, assetId }) => {
      const change: StoryAssetsChange = { kind: 'upsert', scope, assetId }
      invalidateStoryAssetsChange(queryClient, change)
      actions.emitChanged?.(change)
    },
  })
}

/** Variables for {@link useRemoveAssetImageMutation}. */
export interface RemoveAssetImageVariables {
  /** Owning asset scope for cache invalidation. */
  readonly scope: AssetScope
  /** Owning asset ID. */
  readonly assetId: AssetId
  /** Image binding ID to remove. */
  readonly imageId: AssetImageId
}

/**
 * Mutation hook for removing an image binding from a variant.
 * @param actions - Injected remote actions.
 * @returns TanStack Query mutation handle.
 */
export function useRemoveAssetImageMutation(actions: StoryAssetsActions) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ scope, assetId, imageId }: RemoveAssetImageVariables) => {
      if (!actions.removeImage) throw new Error('HUA_ASSET_STORAGE_FAILED')
      await actions.removeImage(imageId)
      return { scope, assetId }
    },
    onSuccess: ({ scope, assetId }) => {
      const change: StoryAssetsChange = { kind: 'upsert', scope, assetId }
      invalidateStoryAssetsChange(queryClient, change)
      actions.emitChanged?.(change)
    },
  })
}

/**
 * Mutation hook for locating or creating an associated image-generation node on a canvas and navigating to it.
 * @param actions - Injected remote actions.
 * @returns TanStack Query mutation handle.
 */
export function useOpenAssetImageNodeMutation(actions: StoryAssetsActions) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (request: OpenAssetImageNodeRequest) => {
      if (!actions.openImageNode) throw new Error('HUA_ASSET_STORAGE_FAILED')
      return actions.openImageNode(request)
    },
    onSuccess: (result, request) => {
      void client.invalidateQueries({ queryKey: storyAssetsKeys.detail(request.assetId) })
      actions.navigateCanvas?.({ canvasId: result.canvasId, nodeId: result.nodeId })
    },
  })
}
