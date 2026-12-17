/** Client plugin registering the Hua Story Assets board main panel and sidebar switcher. */
import canvasRemote from '@hua/canvas-yjs/remote'
import storyAssetsRemote from '@hua/story-assets/remote'
import type { Context } from '@deepseek-ai/cordis'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@hua/story-assets/types'
import { en, zh, type AssetsLocaleKey } from './locales.ts'
import {
  createStoryAssetsQueryClient,
  invalidateStoryAssetsChange,
  storyAssetsKeys,
  type StoryAssetsActions,
} from './queries.ts'
import { StoryAssetsBoard } from './StoryAssetsBoard.tsx'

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
  useReservedAssetRefsQuery,
  useStoryAssetsQuery,
  useUpsertStoryAssetMutation,
  type StoryAssetsActions,
  type UpsertStoryAssetVariables,
} from './queries.ts'
export {
  ASSET_TYPES,
  assetTypeLocaleKey,
  countAssetsByType,
  filterStoryAssets,
  findDuplicateStoryAsset,
  mapAssetErrorKey,
  normalizeAssetNameKey,
  previewAssetRefKey,
} from './ref-preview.ts'
export { StoryAssetsBoard, type StoryAssetsBoardProps } from './StoryAssetsBoard.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { huaAssets: AssetsLocaleKey }
}

/** Main panel identifier registered with `ctx.layout.selectPanel`. */
export const ASSETS_PANEL_ID = 'hua-assets' as MainPanelId

const NS = 'huaAssets'

/** Required Client services for main panel registration, i18n, and remote queries. */
export const inject = ['slots', 'locale', 'remote', 'layout']

function unwrap<T>(result: RemoteResult<T>): T {
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

/**
 * Mount story-assets and canvas remotes, then register the Story Assets main panel and sidebar entry.
 * @param ctx - Client Cordis context.
 * @returns Cleanup releasing mounted remote descriptors.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const disposeAssets = await ctx.remote.$mount(storyAssetsRemote)
  try {
    const disposeCanvas = await ctx.remote.$mount(canvasRemote)
    ctx.inject(['remote.storyAssets', 'remote.canvas'], registerAssets)
    return async () => { await Promise.all([disposeAssets(), disposeCanvas()]) }
  } catch (error) {
    await disposeAssets()
    throw error
  }
}

function registerAssets(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'hua-ui-assets: locales')

  const queryClient = createStoryAssetsQueryClient()
  ctx.effect(() => () => { queryClient.clear() }, 'hua-ui-assets: query client')

  ctx.on('hua/story-assets/changed', change => {
    invalidateStoryAssetsChange(queryClient, change)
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
    listCanvases: async () => (await ctx.remote.canvas.list().then(unwrap)).items,
    listAssets: (scope, filter) => ctx.remote.storyAssets.list(scope, filter).then(unwrap),
    listReservedRefs: (scope) => ctx.remote.storyAssets.reservedRefs(scope).then(unwrap),
    upsertAsset: (scope, input) => ctx.remote.storyAssets.upsert(scope, input).then(unwrap),
    deleteAsset: (id) => ctx.remote.storyAssets.delete(id).then(unwrap),
    emitChanged: (change) => { ctx.emit('hua/story-assets/changed', change) },
  }

  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: ASSETS_PANEL_ID,
    locale: NS,
    inject: () => ({ actions, queryClient }),
  }, StoryAssetsBoard))

  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: ASSETS_PANEL_ID,
    order: 6,
    locale: NS,
    label: () => ctx.locale.bind(NS)('panel'),
  }, () => null))
}
