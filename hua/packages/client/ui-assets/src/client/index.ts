/** Register the global library and workspace-scoped canvas drawers. */
import { IconLayersOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-ui-file-actions/client'
import type {} from '@hua/canvas-yjs/remote'
import type {} from '@hua/documents/remote'
import type {} from '@hua/media-review/remote'
import type {} from '@hua/playbooks/remote'
import storyAssetsRemote from '@hua/story-assets/remote'
import assetActionsRemote from '@hua/ui-assets/remote'
import type { Context } from '@deepseek-ai/cordis'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@hua/story-assets/types'
import type {} from '@hua/ui-layout/client'
import type {} from '@hua/ui-layout-host/remote'
import type {} from '@hua/ui-media/client'
import {
  ASSET_IMAGE_UPLOAD_PATH,
  MAX_ASSET_IMAGE_UPLOAD_BYTES,
  type UploadAssetImageRequest,
} from '../types.ts'
import type { AssetImage } from '@hua/story-assets/types'
import { AssetDetailPanel, type AssetDetailPanelProps } from './AssetDetailPanel.tsx'
import { en, zh, type AssetsLocaleKey } from './locales.ts'
import {
  createStoryAssetsQueryClient,
  invalidateStoryAssetsChange,
  resolveCanvasAssetScope,
  storyAssetsKeys,
  type StoryAssetsActions,
} from './queries.ts'
import { registerCanvasAssets } from './CanvasAssets.tsx'
import type { LibraryActions } from './LibraryActions.tsx'
import { AssetLibrary } from './AssetLibrary.tsx'
import type { MediaFilter } from '@hua/media-store/library-types'

export { AssetDetailPanel, type AssetDetailPanelProps }
export { AssetFormModal, type AssetFormModalProps, type FormTargetStatus } from './AssetFormModal.tsx'
export { DeleteAssetDialog, type DeleteAssetDialogProps } from './DeleteAssetDialog.tsx'
export { en, zh, type AssetsLocaleKey } from './locales.ts'
export {
  createStoryAssetsQueryClient,
  invalidateStoryAssetsChange,
  isSameAssetScope,
  resolveCanvasAssetScope,
  storyAssetsKeys,
  useCanvasScopesQuery,
  useDeleteStoryAssetMutation,
  useDeleteVariantMutation,
  useOpenAssetImageNodeMutation,
  useRemoveAssetImageMutation,
  useReservedAssetRefsQuery,
  useSaveVariantMutation,
  useStoryAssetDetailQuery,
  useStoryAssetsQuery,
  useUpdateAssetImageMutation,
  useUploadAssetImageMutation,
  useUpsertStoryAssetMutation,
  type DeleteVariantVariables,
  type RemoveAssetImageVariables,
  type StoryAssetsActions,
  type UpdateAssetImageVariables,
  type UploadAssetImageVariables,
  type UpsertStoryAssetVariables,
} from './queries.ts'
export {
  ASSET_MEDIA_ROUTE_PREFIX,
  ASSET_MEDIA_THUMB_REV,
  ASSET_TYPES,
  assetMediaThumbUrl,
  assetTypeLocaleKey,
  countAssetsByType,
  filterStoryAssets,
  findDuplicateStoryAsset,
  isAllowedAssetImageMime,
  isAllowedAssetImageSize,
  mapAssetErrorKey,
  normalizeAssetNameKey,
  orderAssetVariants,
  previewAssetRefKey,
  previewVariantRefKey,
  resolveVariantImages,
  resolveVariantInheritanceChain,
  sortVariantImages,
  type InheritedVariantImage,
  type VariantImageResolution,
} from './ref-preview.ts'
export { StoryAssetsBoard, type StoryAssetsBoardProps } from './StoryAssetsBoard.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { huaAssets: AssetsLocaleKey }
}

/** Main panel identifier registered with `ctx.layout.selectPanel`. */
export const ASSETS_PANEL_ID = 'hua-assets' as MainPanelId

const NS = 'huaAssets'

/** Required Client services for main panel registration, i18n, and remote queries. */
export const inject = ['slots', 'locale', 'remote', 'layout', 'remote.canvas', 'remote.canvasLayout']

function unwrap<T>(result: RemoteResult<T>): T {
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

/**
 * Mount the story and media remotes, then register the library and canvas drawer.
 * @param ctx - Client Cordis context.
 * @returns Cleanup releasing mounted remote descriptors.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const disposeAssets = await ctx.remote.$mount(storyAssetsRemote)
  try {
    const disposeActions = await ctx.remote.$mount(assetActionsRemote)
    ctx.inject(['remote.storyAssets', 'remote.assetActions', 'remote.documents', 'remote.playbooks', 'remote.mediaReview'], registerAssets)
    return async () => { await Promise.all([disposeAssets(), disposeActions()]) }
  } catch (error) {
    await disposeAssets()
    throw error
  }
}

async function uploadAssetImageBinary(request: UploadAssetImageRequest): Promise<AssetImage> {
  if (request.file.size === 0 || request.file.size > MAX_ASSET_IMAGE_UPLOAD_BYTES) {
    const error = new Error('HUA_ASSET_MEDIA_INVALID') as Error & { code?: string }
    error.code = 'HUA_ASSET_MEDIA_INVALID'
    throw error
  }
  const params = new URLSearchParams({ variantId: request.variantId })
  if (request.caption !== undefined) params.set('caption', request.caption)
  if (request.isPrimary !== undefined) params.set('isPrimary', request.isPrimary ? 'true' : 'false')
  const response = await fetch(`${ASSET_IMAGE_UPLOAD_PATH}?${params.toString()}`, {
    method: 'POST',
    headers: { 'content-type': request.mimeType },
    body: request.file,
  })
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { code?: string; message?: string } | null
    const error = new Error(body?.code ?? body?.message ?? 'HUA_ASSET_MEDIA_INVALID') as Error & { code?: string }
    if (body?.code) error.code = body.code
    throw error
  }
  return response.json() as Promise<AssetImage>
}

function registerAssets(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'hua-ui-assets: locales')

  const queryClient = createStoryAssetsQueryClient()
  ctx.effect(() => () => { queryClient.clear() }, 'hua-ui-assets: query client')

  ctx.on('hua/story-assets/changed', change => {
    invalidateStoryAssetsChange(queryClient, change)
  })
  ctx.on('hua/workspace/session-changed', () => {
    const directory = { queryKey: storyAssetsKeys.scopes() }
    void queryClient.cancelQueries(directory).then(() => queryClient.invalidateQueries(directory))
  })
  ctx.on('connection/reset', () => {
    void queryClient.invalidateQueries({ queryKey: storyAssetsKeys.all })
  })

  ctx.effect(() => {
    const controller = new AbortController()
    const stream = ctx.remote.$stream({
      name: 'storyAssets',
      open: signal => ctx.remote.storyAssets.watch(signal),
      ended: () => new Error('Story assets stream ended'),
    })
    void (async () => {
      for await (const frame of stream) {
        if (controller.signal.aborted) return
        ctx.emit('hua/story-assets/changed', frame.value)
        frame.accept()
      }
    })().catch((_error: unknown) => {
      // Stream ends on disconnect or unmount; connection/reset refreshes on reconnect.
    })
    return () => {
      controller.abort()
      void stream.dispose()
    }
  }, 'hua-ui-assets: host changes')

  const actions: StoryAssetsActions = {
    createCanvas: title => {
      const sessionId = ctx.bail('hua/workspace/current-session')
      return ctx.remote.canvas.create({ title, ...(sessionId && { sessionId }) }).then(unwrap)
    },
    libraryDirectory: () => ctx.remote.canvas.listForLibrary(ctx.bail('hua/workspace/current-session')).then(unwrap),
    libraryStories: scope => ctx.remote.storyAssets.listForLibrary(scope).then(unwrap),
    directory: () => ctx.remote.canvas.list(ctx.bail('hua/workspace/current-session')).then(unwrap),
    listCanvases: async () => (await ctx.remote.canvas.list(undefined).then(unwrap)).items,
    async hasScript(canvas) {
      const scope = resolveCanvasAssetScope(canvas)
      const [documents, projectDocuments, scripts] = await Promise.all([
        ctx.remote.documents.list({ kind: 'canvas', id: canvas.id }, { kind: 'script' }).then(unwrap),
        scope.kind === 'project' ? ctx.remote.documents.list(scope, { kind: 'script' }).then(unwrap) : [],
        ctx.remote.playbooks.list(undefined, { limit: 1 }).then(unwrap),
      ])
      return documents.length > 0 || projectDocuments.length > 0 || scripts.items.length > 0
    },
    listAssets: (scope, filter) => ctx.remote.storyAssets.list(scope, filter).then(unwrap),
    listReservedRefs: (scope) => ctx.remote.storyAssets.reservedRefs(scope).then(unwrap),
    getAsset: (id) => ctx.remote.storyAssets.get(id).then(unwrap),
    upsertAsset: (scope, input) => ctx.remote.storyAssets.upsert(scope, input).then(unwrap),
    copyAsset: (id, scope, name) => ctx.remote.storyAssets.copy(id, scope, { name }).then(unwrap),
    saveVariant: (request) => ctx.remote.assetActions.saveVariant(request).then(unwrap),
    deleteAsset: (id) => ctx.remote.storyAssets.delete(id).then(unwrap),
    deleteVariant: (id) => ctx.remote.storyAssets.deleteVariant(id).then(unwrap),
    removeVideo: (id, mediaId) => ctx.remote.storyAssets.changeVideo(id, { mediaId, action: 'remove' }).then(unwrap),
    changeVoice: (id, mediaId, action) => ctx.remote.storyAssets.changeVoice(id, { mediaId, action }).then(unwrap),
    addImage: (variantId, input) => ctx.remote.storyAssets.addImage(variantId, input).then(unwrap),
    updateImage: (id, input) => ctx.remote.storyAssets.updateImage(id, input).then(unwrap),
    removeImage: (imageId) => ctx.remote.storyAssets.removeImage(imageId).then(unwrap),
    uploadImage: uploadAssetImageBinary,
    openImageNode: (request) => ctx.remote.assetActions.openImageNode(request).then(unwrap),
    openMedia: (request) => {
      const media = ctx.get('huaMedia')
      if (media) {
        media.open(request)
        return
      }
      ctx.emit('hua/media/open', request)
    },
    navigateCanvas: (target) => {
      ctx.emit('hua/canvas/navigate', target)
    },
    emitChanged: (change) => { ctx.emit('hua/story-assets/changed', change) },
  }

  const { openStory, lastCanvas, reference } = registerCanvasAssets(ctx, { actions, queryClient })
  const listMedia = (filter: MediaFilter) => ctx.remote.assetActions.listMedia(filter).then(unwrap)

  const library: LibraryActions = {
    reviews: {
      list: () => ctx.remote.mediaReview.list().then(unwrap),
      retry: id => ctx.remote.mediaReview.retry(id).then(unwrap),
      remove: (id, remoteDeletion) => ctx.remote.mediaReview.deleteRegistration(id, remoteDeletion).then(unwrap),
    },
    currentCanvas() {
      const session = ctx.bail('hua/workspace/current-session')
      return (session && ctx.bail('hua/canvas/selected-target', session)) ?? lastCanvas()
    },
    uses: ids => ctx.remote.assetActions.mediaUses(ids).then(unwrap),
    remove: (items, uses) => ctx.remote.assetActions.removeMedia(items, uses).then(unwrap),
    view: (canvasId, nodeId) => {
      if (nodeId) ctx.emit('hua/canvas/navigate', { canvasId, nodeId })
      else ctx.emit('hua/canvas/navigate', { canvasId })
    },
    async add(canvasId, items) {
      const { nodeId } = unwrap(await ctx.remote.assetActions.addMedia({ canvasId, items }))
      ctx.emit('hua/canvas/navigate', { canvasId, nodeId })
    },
    async reference(item, canvasId) {
      const current = ctx.bail('hua/workspace/current-session')
      const sessionId = canvasId
        ? unwrap(await ctx.remote.canvasLayout.ensureMainSession({ canvasId, draft: true })).sessionId
        : current
      if (!sessionId) return 'unavailable'
      const allowed = unwrap(await ctx.remote.assetActions.canReferenceMedia({
        mediaId: item.id, sessionId, ...(canvasId && { canvasId }),
      }))
      if (!allowed) return 'needsLink'
      reference(item, sessionId, canvasId)
      return 'inserted'
    },
    async save(item, name) {
      const url = new URL('/hua/media/' + item.id, location.href).href
      const files = ctx.get('fileActions')
      if (!files) throw new Error('HUA_FILE_ACTIONS_UNAVAILABLE')
      const result = await files.save({
        url, name, mediaType: item.mime,
        async read(signal) {
          const response = await fetch('/hua/media/' + item.id, { signal })
          if (!response.ok) throw new Error('HUA_MEDIA_UNAVAILABLE')
          return response.blob()
        },
      }, files.canSaveAs ? 'saveAs' : 'download')
      return result.status !== 'cancelled'
    },
  }

  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: ASSETS_PANEL_ID,
    locale: NS,
    inject: () => ({ actions, queryClient, openStory, listMedia, library }),
  }, AssetLibrary))

  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: ASSETS_PANEL_ID,
    order: -1,
    locale: NS,
    label: () => ctx.locale.bind(NS)('panel'),
  }, IconLayersOutlineRegular))
}
