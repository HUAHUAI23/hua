// @vitest-environment jsdom
/** Client unit tests for variant management, image gallery, @hua/ui-media viewer linkage, and canvas image-node jump. */
import { assetNames } from '@hua/story-assets/types'
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { CanvasMeta } from '@hua/canvas/types'
import { TaskInitiatorSchema } from '@hua/contracts'
import { newCanvasId, newGenTaskId, newMediaObjectId, newNodeId } from '@hua/ids'
import {
  AssetError,
  createFakeStoryAssets,
  imageRequest,
  type AddImageRequest,
  type AssetFilter,
  type AssetId,
  type AssetImageId,
  type AssetInput,
  type AssetScope,
  type StoryAssetsChange,
  type UpdateImageInput,
  type VariantId,
} from '@hua/story-assets'
import * as uiMedia from '@hua/ui-media/client'
import type { MediaViewerOpenRequest } from '@hua/ui-media/client'
import type { CanvasFocus } from '@hua/ui-layout/client'
import {
  MAX_ASSET_IMAGE_UPLOAD_BYTES,
  type OpenAssetImageNodeRequest,
  type SaveAssetVariantRequest,
  type UploadAssetImageRequest,
} from '../src/types.ts'
import * as uiAssets from '../src/client/index.ts'
import {
  ASSETS_PANEL_ID,
  assetMediaThumbUrl,
  createStoryAssetsQueryClient,
  en,
  isAllowedAssetImageMime,
  isAllowedAssetImageSize,
  orderAssetVariants,
  previewVariantRefKey,
  resolveVariantImages,
  resolveVariantInheritanceChain,
  sortVariantImages,
  StoryAssetsBoard,
  zh,
  type StoryAssetsActions,
} from '../src/client/index.ts'

afterEach(cleanup)

function createTranslator(language: 'en' | 'zh' = 'en') {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const locale = new LocaleRuntime(ctx)
  ctx.effect(() => locale.register('huaAssets', { en, zh }), 'test: story assets dictionaries')
  locale.setLocale(language)
  return locale.bind('huaAssets')
}

function createFullFakeActions(canvases: readonly CanvasMeta[]) {
  const store = createFakeStoryAssets()
  const openedMedia: MediaViewerOpenRequest[] = []
  const navigatedTargets: CanvasFocus[] = []
  const createdNodeId = newNodeId()

  const actions: StoryAssetsActions = {
    listCanvases: vi.fn(async () => canvases),
    listAssets: vi.fn(async (scope: AssetScope, filter?: AssetFilter) => store.list(scope, filter)),
    listReservedRefs: vi.fn(async (scope: AssetScope) => store.reservedRefs(scope)),
    getAsset: vi.fn(async (id: AssetId) => store.get(id)),
    upsertAsset: vi.fn(async (scope: AssetScope, input: AssetInput) => store.upsert(scope, input, { author: 'person' })),
    saveVariant: vi.fn(async (request: SaveAssetVariantRequest) => {
      const current = store.get(request.assetId)
      if (request.mode === 'edit') {
        const target = request.variantId
          ? current.variants.find(item => item.id === request.variantId)
          : undefined
        if (!target || target.stateKey !== request.variant.stateKey) {
          throw new AssetError('HUA_ASSET_CONFLICT')
        }
        return store.upsert(current.scope, {
          id: current.id,
          type: current.type,
          name: current.name,
          variants: [{ stateKey: target.stateKey, title: request.variant.title }],
        }, { author: 'person' })
      }
      if (current.variants.some(item => item.stateKey === request.variant.stateKey.normalize('NFKC').trim())) {
        throw new AssetError('HUA_ASSET_CONFLICT')
      }
      return store.upsert(current.scope, {
        id: current.id,
        type: current.type,
        name: current.name,
        variants: [request.variant],
      }, { author: 'person' })
    }),
    deleteAsset: vi.fn(async (id: AssetId) => { store.delete(id) }),
    deleteVariant: vi.fn(async (id: VariantId) => { store.deleteVariant(id) }),
    addImage: vi.fn(async (variantId: VariantId, input: AddImageRequest) => store.addImage(variantId, input.mediaId, input)),
    uploadImage: vi.fn(async (request: UploadAssetImageRequest) => {
      const mediaId = newMediaObjectId()
      return store.addImage(request.variantId, mediaId, {
        ...(request.caption !== undefined ? { caption: request.caption } : {}),
        ...(request.isPrimary !== undefined ? { isPrimary: request.isPrimary } : {}),
      })
    }),
    updateImage: vi.fn(async (id: AssetImageId, input: UpdateImageInput) => store.updateImage(id, input)),
    removeImage: vi.fn(async (id: AssetImageId) => { store.removeImage(id) }),
    openImageNode: vi.fn(async (request: OpenAssetImageNodeRequest) => ({
      canvasId: request.canvasId,
      nodeId: createdNodeId,
      created: true,
    })),
    openMedia: vi.fn((request: MediaViewerOpenRequest) => { openedMedia.push(request) }),
    navigateCanvas: vi.fn((target: CanvasFocus) => { navigatedTargets.push(target) }),
    emitChanged: vi.fn((_change: StoryAssetsChange) => {}),
  }

  return { store, actions, openedMedia, navigatedTargets, createdNodeId }
}

describe('variant and gallery pure helpers', () => {
  it('previews stable @var_* ref keys with collision suffixes and rejects blank or base', () => {
    expect(previewVariantRefKey('char_alice', '')).toBeNull()
    expect(previewVariantRefKey('char_alice', 'base')).toBeNull()
    expect(previewVariantRefKey('char_alice', 'ep02')).toBe('var_char-alice-ep02')
    expect(previewVariantRefKey('char_alice', 'ep02', new Set(['var_char-alice-ep02']))).toBe('var_char-alice-ep02-2')
  })

  it('orders default variant first, resolves inheritance chains, and resolves inherited images', () => {
    const scope: AssetScope = { kind: 'canvas', id: newCanvasId() }
    const store = createFakeStoryAssets()
    const alice = store.upsert(scope, { type: 'character', name: 'Alice' }, { author: 'person' })
    const baseMedia = newMediaObjectId()
    const baseImage = store.addImage(alice.defaultVariantId, baseMedia, { caption: 'Base look', isPrimary: true })

    store.upsert(scope, {
      id: alice.id,
      type: 'character',
      name: 'Alice',
      variants: [{ stateKey: 'ep02', title: 'Episode 2', inheritsFromVariantId: alice.defaultVariantId }],
    }, { author: 'person' })

    const detail = store.get(alice.id)
    const ep02 = detail.variants.find(item => item.stateKey === 'ep02')!
    store.upsert(scope, {
      id: alice.id,
      type: 'character',
      name: 'Alice',
      variants: [{ stateKey: 'ep02-rain', title: 'Episode 2 Rain', inheritsFromVariantId: ep02.id }],
    }, { author: 'person' })

    const updated = store.get(alice.id)
    const rain = updated.variants.find(item => item.stateKey === 'ep02-rain')!

    const ordered = orderAssetVariants(updated.variants, updated.defaultVariantId)
    expect(ordered[0]?.stateKey).toBe('base')

    const chain = resolveVariantInheritanceChain(updated.variants, rain.id)
    expect(chain.map(item => item.stateKey)).toEqual(['ep02-rain', 'ep02', 'base'])

    const resolution = resolveVariantImages(updated, rain.id)
    expect(resolution.own).toHaveLength(0)
    expect(resolution.inherited).toHaveLength(1)
    expect(resolution.inherited[0]?.image.id).toBe(baseImage.id)
    expect(resolution.inherited[0]?.fromVariant.stateKey).toBe('base')

    const extraMedia = newMediaObjectId()
    const secondImage = store.addImage(alice.defaultVariantId, extraMedia, { caption: 'Side', isPrimary: false })
    expect(sortVariantImages([secondImage, baseImage]).map(item => item.id)).toEqual([baseImage.id, secondImage.id])
    expect(isAllowedAssetImageMime('image/png')).toBe(true)
    expect(isAllowedAssetImageMime('text/plain')).toBe(false)
    expect(isAllowedAssetImageSize(1024)).toBe(true)
    expect(isAllowedAssetImageSize(0)).toBe(false)
    expect(isAllowedAssetImageSize(MAX_ASSET_IMAGE_UPLOAD_BYTES + 1)).toBe(false)
  })
})

describe('AssetDetailPanel variants, gallery, media viewer, and canvas jump', () => {
  it('manages variants (add, edit, inheritance preview, delete, copy by name)', async () => {
    const t = createTranslator('en')
    const canvasId = newCanvasId()
    const scope: AssetScope = { kind: 'canvas', id: canvasId }
    const canvases: CanvasMeta[] = [{ id: canvasId, title: 'Episode 1', createdAt: 1, updatedAt: 1 }]
    const { store, actions } = createFullFakeActions(canvases)
    const alice = store.upsert(scope, {
      type: 'character',
      name: 'Alice',
      description: 'Red coat detective',
    }, { author: 'person' })

    const writeText = vi.fn(async (_text: string) => {})
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })

    const queryClient = createStoryAssetsQueryClient()
    onTestFinished(() => { queryClient.clear() })

    const view = render(
      <StoryAssetsBoard actions={actions} queryClient={queryClient} t={t} />,
    )

    await waitFor(() => {
      expect(view.getByTestId('hua-asset-detail-btn-char_alice')).toBeTruthy()
    })

    // Open detail panel
    fireEvent.click(view.getByTestId('hua-asset-detail-btn-char_alice'))
    const detailPanel = await waitFor(() => view.getByTestId('hua-asset-detail-panel'))
    await waitFor(() => {
      expect(within(detailPanel).getByTestId('hua-variant-item-base')).toBeTruthy()
    })

    fireEvent.click(within(detailPanel).getByTestId('hua-variant-copy-base'))
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('@Alice')
    })
    expect(within(detailPanel).getByTestId('hua-variant-copy-base').textContent).toBe(en.copiedRef)

    // Add a new variant inheriting from default
    fireEvent.click(within(detailPanel).getByTestId('hua-variant-add-btn'))
    const form = within(detailPanel).getByTestId('hua-variant-form')

    expect(within(form).getByRole<HTMLButtonElement>('button', { name: en.variantCreate }).disabled).toBe(true)
    expect(form.textContent).not.toMatch(/@var_|State key/)
    fireEvent.change(within(form).getByLabelText(en.variantTitle), { target: { value: 'Episode 2 Rain Coat' } })
    fireEvent.click(within(form).getByRole('button', { name: en.variantCreate }))

    await waitFor(() => {
      expect(within(detailPanel).getByText('Episode 2 Rain Coat')).toBeTruthy()
    })

    const rain = store.get(alice.id).variants[1]!
    const key = rain.stateKey
    fireEvent.click(within(detailPanel).getByTestId('hua-variant-copy-' + key))
    await waitFor(() => { expect(writeText).toHaveBeenLastCalledWith('@Alice · Episode 2 Rain Coat') })
    const vocabulary = assetNames(store.list(scope))
    const pasted = writeText.mock.calls.at(-1)![0]
    const saved = vocabulary.encode(pasted).text
    expect(saved).toBe('@' + rain.refKey)
    expect(vocabulary.display(saved)).toBe(pasted)
    expect(vocabulary.encode(vocabulary.display(saved)).text).toBe(saved)

    fireEvent.click(within(within(detailPanel).getByTestId('hua-variant-item-' + key)).getByText('Episode 2 Rain Coat'))
    await waitFor(() => {
      const preview = within(detailPanel).getByTestId('hua-variant-inheritance-preview')
      expect(preview.textContent).toContain('Episode 2 Rain Coat')
      expect(preview.textContent).toContain(en.variantDefaultBadge)
      expect(detailPanel.textContent).not.toMatch(/@(?:var|img)_/)
    })

    // Edit ep02 variant title
    fireEvent.click(within(detailPanel).getByTestId('hua-variant-edit-' + key))
    const editForm = within(detailPanel).getByTestId('hua-variant-form')
    expect(within(editForm).getAllByRole('textbox')).toHaveLength(1)
    fireEvent.change(within(editForm).getByLabelText(en.variantTitle), { target: { value: 'Episode 2 Storm Coat' } })
    fireEvent.click(within(editForm).getByRole('button', { name: en.variantSave }))

    await waitFor(() => {
      expect(within(detailPanel).getByTestId('hua-variant-item-' + key).textContent).toContain('Episode 2 Storm Coat')
    })

    // Delete ep02 variant
    fireEvent.click(within(detailPanel).getByTestId('hua-variant-delete-' + key))
    await waitFor(() => {
      expect(within(detailPanel).queryByTestId('hua-variant-item-' + key)).toBeNull()
    })
  })

  it('uploads local images, opens @hua/ui-media viewer, sets primary, removes images, and jumps to canvas image node', async () => {
    const t = createTranslator('en')
    const canvasId = newCanvasId()
    const scope: AssetScope = { kind: 'canvas', id: canvasId }
    const canvases: CanvasMeta[] = [{ id: canvasId, title: 'Episode 1', createdAt: 1, updatedAt: 1 }]
    const { store, actions, openedMedia, navigatedTargets, createdNodeId } = createFullFakeActions(canvases)

    const alice = store.upsert(scope, {
      type: 'character',
      name: 'Alice',
      description: 'Red coat detective',
      variants: [{ stateKey: 'ep02', title: 'Episode 2' }],
    }, { author: 'person' })
    const initialMediaId = newMediaObjectId()
    const initialImage = store.addImage(alice.defaultVariantId, initialMediaId, {
      caption: 'Reference portrait',
      isPrimary: true,
    })

    const queryClient = createStoryAssetsQueryClient()
    onTestFinished(() => { queryClient.clear() })

    const view = render(
      <StoryAssetsBoard
        actions={actions}
        initialSelectedAssetId={alice.id}
        queryClient={queryClient}
        t={t}
      />,
    )

    const detailPanel = await waitFor(() => view.getByTestId('hua-asset-detail-panel'))
    await waitFor(() => {
      expect(within(detailPanel).getByTestId(`hua-gallery-image-${initialImage.refKey}`)).toBeTruthy()
    })

    // Thumbnail uses same-origin thumb URL (?v=thumb&rev=1)
    const imgEl = within(detailPanel).getByTestId(`hua-gallery-image-${initialImage.refKey}`).querySelector('img')
    expect(imgEl?.getAttribute('src')).toBe(assetMediaThumbUrl(initialMediaId))

    // Clicking image opens @hua/ui-media viewer
    fireEvent.click(within(within(detailPanel).getByTestId(`hua-gallery-image-${initialImage.refKey}`)).getByRole('button', {
      name: 'Reference portrait',
    }))
    expect(openedMedia).toHaveLength(1)
    expect(openedMedia[0]).toMatchObject({
      index: 0,
      source: 'gallery',
      items: [{ mediaId: initialMediaId, kind: 'image', title: 'Reference portrait' }],
    })

    // Reject invalid file type before upload
    const fileInput = within(detailPanel).getByTestId<HTMLInputElement>('hua-gallery-file-input')
    const invalidFile = new File(['hello'], 'notes.txt', { type: 'text/plain' })
    fireEvent.change(fileInput, { target: { files: [invalidFile] } })
    await waitFor(() => {
      expect(within(detailPanel).getByTestId('hua-gallery-upload-error').textContent).toBe(en.galleryInvalidFile)
    })
    expect(actions.uploadImage).not.toHaveBeenCalled()

    // Reject oversized file (> 20 MiB) before reading or sending it
    const oversizedFile = new File([new Uint8Array([137, 80, 78, 71])], 'huge.png', { type: 'image/png' })
    Object.defineProperty(oversizedFile, 'size', { value: MAX_ASSET_IMAGE_UPLOAD_BYTES + 1 })
    const arrayBufferSpy = vi.fn(async () => new ArrayBuffer(0))
    Object.defineProperty(oversizedFile, 'arrayBuffer', { value: arrayBufferSpy })
    fireEvent.change(fileInput, { target: { files: [oversizedFile] } })
    await waitFor(() => {
      expect(within(detailPanel).getByTestId('hua-gallery-upload-error').textContent).toBe(en.galleryFileTooLarge)
    })
    expect(arrayBufferSpy).not.toHaveBeenCalled()
    expect(actions.uploadImage).not.toHaveBeenCalled()

    // Upload valid PNG file as raw Blob -> binds new image without base64 encoding
    const pngFile = new File([new Uint8Array([137, 80, 78, 71])], 'alice-turnaround.png', { type: 'image/png' })
    fireEvent.change(fileInput, { target: { files: [pngFile] } })
    await waitFor(() => {
      expect(actions.uploadImage).toHaveBeenCalledTimes(1)
    })
    expect(actions.uploadImage).toHaveBeenCalledWith({
      variantId: alice.defaultVariantId,
      file: pngFile,
      mimeType: 'image/png',
    })

    // Wait for second image to appear in gallery, then promote to primary and remove the first image
    await waitFor(() => {
      expect(within(detailPanel).getAllByRole('button', { name: en.galleryRemove })).toHaveLength(2)
    })
    fireEvent.click(within(detailPanel).getByRole('button', { name: en.gallerySetPrimary }))
    await waitFor(() => {
      expect(actions.updateImage).toHaveBeenCalledTimes(1)
    })

    fireEvent.click(within(detailPanel).getByTestId(`hua-gallery-remove-${initialImage.refKey}`))
    await waitFor(() => {
      expect(within(detailPanel).queryByTestId(`hua-gallery-image-${initialImage.refKey}`)).toBeNull()
    })

    const policy = within(detailPanel).getByRole('button', { name: en.resultPolicy + ' ' + en.primaryResult })
    fireEvent.click(policy)
    fireEvent.click(within(document.body).getByRole('menuitem', { name: en.additionalResult }))
    fireEvent.click(within(detailPanel).getByTestId('hua-asset-generate-canvas-btn'))
    await waitFor(() => {
      expect(actions.openImageNode).toHaveBeenCalledWith({
        canvasId,
        assetId: alice.id,
        variantId: alice.defaultVariantId,
        resultPolicy: 'additional',
      })
    })
    expect(navigatedTargets).toEqual([{ canvasId, nodeId: createdNodeId }])
    expect(within(detailPanel).getByTestId('hua-asset-canvas-notice').textContent).toBe(en.openImageNodeCreated)
  })

  it('shows stale and late reasons, previews, dismisses and adopts candidates', async () => {
    const id = newCanvasId()
    const { store, actions, openedMedia } = createFullFakeActions([{ id, title: 'A', createdAt: 1, updatedAt: 1 }])
    const scope = { kind: 'canvas', id } as const
    const asset = store.upsert(scope, { name: '林岚', type: 'character' }, { author: 'person' })
    const variant = store.get(asset.id).variants[0]!
    const request = imageRequest(asset, variant, { prompt: '水墨' }, 'primary')
    store.addImage(variant.id, newMediaObjectId())
    const media = [newMediaObjectId(), newMediaObjectId()]
    store.applyImageResults(variant.id, newGenTaskId(), request, media)
    store.upsert(scope, { id: asset.id, name: asset.name, type: asset.type, description: '短发' }, { author: 'person' })
    const queryClient = createStoryAssetsQueryClient()
    onTestFinished(() => { queryClient.clear() })
    const view = render(<StoryAssetsBoard actions={actions} initialSelectedAssetId={asset.id}
      queryClient={queryClient} t={createTranslator('zh')} />)
    const candidates = within(await view.findByTestId('hua-asset-candidates'))
    expect(candidates.getAllByText(zh.selectionChanged)).toHaveLength(2)
    expect(candidates.getAllByText(zh.outdatedBoth)).toHaveLength(2)
    fireEvent.click(candidates.getByRole('button', { name: zh.galleryOpenViewer + ' 2' }))
    expect(openedMedia[0]).toMatchObject({ index: 1, items: media.map(mediaId => ({ mediaId })) })
    fireEvent.click(candidates.getAllByText(zh.dismissCandidate)[0]!)
    await waitFor(() => { expect(candidates.getAllByText(zh.adoptCandidate)).toHaveLength(1) })
    fireEvent.click(candidates.getByText(zh.adoptCandidate))
    await waitFor(() => { expect(view.queryByTestId('hua-asset-candidates')).toBeNull() })
    expect(store.get(asset.id).images.find(image => image.isPrimary)?.mediaId).toBe(media[1])
  })

  it('shows inherited preview images on child variants and handles detail error + retry', async () => {
    const t = createTranslator('zh')
    const canvasId = newCanvasId()
    const scope: AssetScope = { kind: 'canvas', id: canvasId }
    const canvases: CanvasMeta[] = [{ id: canvasId, title: '第一集', createdAt: 1, updatedAt: 1 }]
    const { store, actions } = createFullFakeActions(canvases)

    const alice = store.upsert(scope, { type: 'character', name: '林晚' }, { author: 'person' })
    const baseMediaId = newMediaObjectId()
    const baseImage = store.addImage(alice.defaultVariantId, baseMediaId, { caption: '默认造型', isPrimary: true })
    store.upsert(scope, {
      id: alice.id,
      type: 'character',
      name: '林晚',
      variants: [{ stateKey: 'ep02', title: '雨夜造型', inheritsFromVariantId: alice.defaultVariantId }],
    }, { author: 'person' })

    const getAssetSpy = vi.fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockImplementation(async (id: AssetId) => store.get(id))
    const actionsWithFlakyDetail: StoryAssetsActions = { ...actions, getAsset: getAssetSpy }

    const queryClient = createStoryAssetsQueryClient()
    onTestFinished(() => { queryClient.clear() })

    const view = render(
      <StoryAssetsBoard
        actions={actionsWithFlakyDetail}
        initialSelectedAssetId={alice.id}
        queryClient={queryClient}
        t={t}
      />,
    )

    // Initial load error -> retry succeeds
    await waitFor(() => {
      expect(view.getByTestId('hua-asset-detail-error')).toBeTruthy()
    })
    fireEvent.click(within(view.getByTestId('hua-asset-detail-error')).getByRole('button', { name: zh.retry }))

    await waitFor(() => {
      expect(view.getByTestId('hua-variant-item-ep02')).toBeTruthy()
    })

    // Switch to child variant ep02 -> shows inherited preview from base variant
    fireEvent.click(within(view.getByTestId('hua-variant-item-ep02')).getByText('雨夜造型'))
    await waitFor(() => {
      expect(view.getByTestId('hua-asset-gallery-inherited')).toBeTruthy()
      const card = view.getByTestId(`hua-gallery-inherited-${baseImage.refKey}`)
      expect(card.textContent).not.toContain('@img_')
      expect(within(card).getByRole('button').getAttribute('aria-label')).not.toContain('@img_')
    })
  })

  it('opens original details and navigates to a live canvas use', async () => {
    const runtime = await SlotTestRuntime.create()
    onTestFinished(() => runtime.dispose())
    const { ctx } = runtime

    const locale = new LocaleRuntime(ctx)
    locale.setLocale('en')
    ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)
    ctx.provide('layout', { selectPanel: vi.fn() } as never)

    const store = createFakeStoryAssets()
    const canvasId = newCanvasId()
    const scope: AssetScope = { kind: 'canvas', id: canvasId }
    const alice = store.upsert(scope, { type: 'character', name: 'Alice', description: 'Detective' }, { author: 'person' })
    const mediaId = newMediaObjectId()
    store.addImage(alice.defaultVariantId, mediaId, { caption: 'Hero portrait', isPrimary: true })
    const navigated: CanvasFocus[] = []
    ctx.on('hua/canvas/navigate', target => { navigated.push(target) })

    vi.spyOn(runtime.remote, '$mount').mockResolvedValue(async () => {})
    const nodeId = newNodeId()
    const directory = { items: [{ id: canvasId, title: 'Episode 1', createdAt: 1, updatedAt: 1 }], views: [] }
    runtime.remote.provideNamespaces({
      canvasLayout: {},
      documents: {}, playbooks: {}, mediaReview: {},
      storyAssets: {
        listForLibrary: async (s: AssetScope) => ({ ok: true, value: { items: store.list(s), incomplete: false } }),
        list: vi.fn(async (s: AssetScope, filter?: AssetFilter) => ({ ok: true as const, value: store.list(s, filter) })),
        get: vi.fn(async (id: AssetId) => ({ ok: true as const, value: store.get(id) })),
        watch: vi.fn(async function* () {}),
      },
      canvas: {
        list: async () => ({ ok: true, value: directory }),
        listForLibrary: async () => ({ ok: true, value: { ...directory, unreadableIds: [] } }),
      },
      assetActions: {
        mediaUses: async () => ({ ok: true, value: [{ mediaId, canvasId, nodeId, canvasTitle: 'Episode 1', nodeTitle: 'Portrait' }] }),
        listMedia: async () => ({ ok: true, value: { items: [{
          id: mediaId, revision: 0, title: 'Hero portrait', mime: 'image/png', kind: 'image', source: 'generated',
          model: 'Model A', prompt: 'Rain on the window', sourceCanvasId: canvasId,
          width: 100, height: 200, durationMs: null, createdAt: 1, projectIds: [], canvasIds: [canvasId],
        }] } }),
      },
    })

    function RootHost({ renderSlot }: PropsRenderSlots<'main' | 'shell.overlay'>) {
      return (
        <div>
          {renderSlot('main', {}, { entryKey: ASSETS_PANEL_ID })}
          {renderSlot('shell.overlay', {})}
        </div>
      )
    }

    await runtime.root.declare({
      main: { kind: 'keyed', scope: 'root' },
      'sidebar.panellist': { kind: 'list', scope: 'root' },
      'shell.overlay': { kind: 'list', scope: 'root' },
    }, RootHost)

    await runtime.mount(uiMedia)
    await runtime.mount(uiAssets)

    const view = runtime.renderRoot()
    fireEvent.click(await view.findByText('Alice'))
    expect(navigated).toEqual([{ canvasId, assetId: alice.id }])
    fireEvent.click(await view.findByRole('button', { name: 'Hero portrait' }))
    const details = within(await view.findByRole('dialog', { name: 'Asset details' }))
    expect(details.getByText('Model A')).toBeTruthy()
    expect(details.getByText('Rain on the window')).toBeTruthy()
    expect(details.getByRole('img').getAttribute('src')).toBe('/hua/media/' + mediaId)
    const jump = details.getByRole('button', { name: 'View on canvas' })
    await waitFor(() => { expect(jump.hasAttribute('disabled')).toBe(false) })
    fireEvent.click(jump)
    expect(navigated.at(-1)).toEqual({ canvasId, nodeId })
  })

  it('preserves concurrent asset rename when submitting a stale variant form', async () => {
    const t = createTranslator('en')
    const canvasId = newCanvasId()
    const scope: AssetScope = { kind: 'canvas', id: canvasId }
    const canvases: CanvasMeta[] = [{ id: canvasId, title: 'Episode 1', createdAt: 1, updatedAt: 1 }]
    const { store, actions } = createFullFakeActions(canvases)
    const alice = store.upsert(scope, { type: 'character', name: 'Alice' }, { author: 'person' })

    const queryClient = createStoryAssetsQueryClient()
    onTestFinished(() => { queryClient.clear() })

    const view = render(
      <StoryAssetsBoard
        actions={actions}
        initialSelectedAssetId={alice.id}
        queryClient={queryClient}
        t={t}
      />,
    )

    const detailPanel = await waitFor(() => view.getByTestId('hua-asset-detail-panel'))
    await waitFor(() => {
      expect(within(detailPanel).getByTestId('hua-variant-add-btn')).toBeTruthy()
    })

    // Open variant form while panel still shows the old snapshot name "Alice".
    fireEvent.click(within(detailPanel).getByTestId('hua-variant-add-btn'))
    const form = within(detailPanel).getByTestId('hua-variant-form')

    // Another window / Agent renames the asset on Host before the variant form is submitted.
    const agentOrigin = TaskInitiatorSchema.parse({ author: 'agent', sessionId: 'sess-1', callId: 'call-1' })
    store.upsert(scope, { id: alice.id, type: 'character', name: 'Alice Renamed' }, agentOrigin)

    fireEvent.change(within(form).getByLabelText(en.variantTitle), { target: { value: 'Episode 3 Suit' } })
    fireEvent.click(within(form).getByRole('button', { name: en.variantCreate }))

    await waitFor(() => {
      expect(within(detailPanel).getByText('Episode 3 Suit')).toBeTruthy()
    })
    expect(store.get(alice.id).name).toBe('Alice Renamed')
    expect(within(detailPanel).getByRole('heading', { name: 'Alice Renamed' })).toBeTruthy()
  })

  it('virtualizes large image galleries instead of mounting every card in the DOM', async () => {
    const t = createTranslator('en')
    const canvasId = newCanvasId()
    const scope: AssetScope = { kind: 'canvas', id: canvasId }
    const canvases: CanvasMeta[] = [{ id: canvasId, title: 'Episode 1', createdAt: 1, updatedAt: 1 }]
    const { store, actions, openedMedia } = createFullFakeActions(canvases)
    const alice = store.upsert(scope, { type: 'character', name: 'Alice' }, { author: 'person' })

    const totalImages = 60
    const boundImages = Array.from({ length: totalImages }, (_, idx) =>
      store.addImage(alice.defaultVariantId, newMediaObjectId(), {
        caption: `Look ${idx + 1}`,
        isPrimary: idx === 0,
      }),
    )

    const queryClient = createStoryAssetsQueryClient()
    onTestFinished(() => { queryClient.clear() })

    const view = render(
      <StoryAssetsBoard
        actions={actions}
        initialSelectedAssetId={alice.id}
        queryClient={queryClient}
        t={t}
      />,
    )

    const gallery = await waitFor(() => view.getByTestId('hua-asset-gallery-grid'))
    const mountedCards = within(gallery).getAllByRole('listitem')
    expect(mountedCards.length).toBeGreaterThan(0)
    expect(mountedCards.length).toBeLessThan(totalImages)

    // Clicking the first visible card opens the viewer with the full memoized 60-item gallery list.
    fireEvent.click(within(gallery).getByRole('button', { name: 'Look 1' }))
    expect(openedMedia).toHaveLength(1)
    expect(openedMedia[0]?.items).toHaveLength(totalImages)
    expect(openedMedia[0]?.items[0]?.mediaId).toBe(boundImages[0]?.mediaId)
  })

  it('shows conflict error and does not recreate a deleted variant when submitting a stale edit form', async () => {
    const t = createTranslator('en')
    const canvasId = newCanvasId()
    const scope: AssetScope = { kind: 'canvas', id: canvasId }
    const canvases: CanvasMeta[] = [{ id: canvasId, title: 'Episode 1', createdAt: 1, updatedAt: 1 }]
    const { store, actions } = createFullFakeActions(canvases)
    const alice = store.upsert(scope, { type: 'character', name: 'Alice' }, { author: 'person' })
    store.upsert(scope, {
      id: alice.id,
      type: 'character',
      name: 'Alice',
      variants: [{ stateKey: 'ep', title: 'Episode 1', inheritsFromVariantId: alice.defaultVariantId }],
    }, { author: 'person' })

    const queryClient = createStoryAssetsQueryClient()
    onTestFinished(() => { queryClient.clear() })

    const view = render(
      <StoryAssetsBoard
        actions={actions}
        initialSelectedAssetId={alice.id}
        queryClient={queryClient}
        t={t}
      />,
    )

    const detailPanel = await waitFor(() => view.getByTestId('hua-asset-detail-panel'))
    await waitFor(() => {
      expect(within(detailPanel).getByTestId('hua-variant-edit-ep')).toBeTruthy()
    })

    // Open edit form for the inheriting "ep" variant.
    fireEvent.click(within(detailPanel).getByTestId('hua-variant-edit-ep'))
    const form = within(detailPanel).getByTestId('hua-variant-form')

    // Delete "ep" from the list while the edit form stays open.
    fireEvent.click(within(detailPanel).getByTestId('hua-variant-delete-ep'))
    await waitFor(() => {
      expect(within(detailPanel).queryByTestId('hua-variant-item-ep')).toBeNull()
    })

    // Submit the stale edit form -> must surface conflict and must not recreate "ep".
    fireEvent.change(within(form).getByLabelText(en.variantTitle), { target: { value: 'Stale Rename' } })
    fireEvent.click(within(form).getByRole('button', { name: en.variantSave }))

    await waitFor(() => {
      expect(within(form).getByTestId('hua-variant-form-error').textContent).toBe(en.variantEditConflict)
    })
    expect(store.get(alice.id).variants.some(item => item.stateKey === 'ep')).toBe(false)
  })

  it('re-measures virtual gallery rows after narrow-viewport resize so rows do not overlap and remove buttons remain clickable', async () => {
    const observers: Array<{
      readonly callback: ResizeObserverCallback
      readonly elements: Set<Element>
    }> = []

    class MockResizeObserver {
      readonly elements = new Set<Element>()
      readonly record: { readonly callback: ResizeObserverCallback; readonly elements: Set<Element> }
      constructor(callback: ResizeObserverCallback) {
        this.record = { callback, elements: this.elements }
        observers.push(this.record)
      }
      observe(target: Element) { this.elements.add(target) }
      unobserve(target: Element) { this.elements.delete(target) }
      disconnect() { this.elements.clear() }
    }

    vi.stubGlobal('ResizeObserver', MockResizeObserver)
    onTestFinished(() => {
      vi.unstubAllGlobals()
    })

    let currentViewportWidth = 360
    let currentRowHeight = 236
    const originalRectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    const defaultRect = {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      width: 0,
      height: 0,
      right: 0,
      bottom: 0,
      toJSON: () => ({}),
    }
    originalRectSpy.mockImplementation(function (this: HTMLElement): DOMRect {
      if (this.getAttribute('data-testid') === 'hua-asset-gallery-grid') {
        return {
          x: 0, y: 0, top: 0, left: 0,
          width: currentViewportWidth,
          height: 360,
          right: currentViewportWidth,
          bottom: 360,
          toJSON: () => ({}),
        }
      }
      if (this.hasAttribute('data-index')) {
        return {
          x: 0, y: 0, top: 0, left: 0,
          width: currentViewportWidth,
          height: currentRowHeight,
          right: currentViewportWidth,
          bottom: currentRowHeight,
          toJSON: () => ({}),
        }
      }
      return defaultRect
    })
    onTestFinished(() => {
      originalRectSpy.mockRestore()
    })

    const t = createTranslator('en')
    const canvasId = newCanvasId()
    const scope: AssetScope = { kind: 'canvas', id: canvasId }
    const canvases: CanvasMeta[] = [{ id: canvasId, title: 'Episode 1', createdAt: 1, updatedAt: 1 }]
    const { store, actions } = createFullFakeActions(canvases)
    const alice = store.upsert(scope, { type: 'character', name: 'Alice' }, { author: 'person' })
    const images = Array.from({ length: 4 }, (_, idx) =>
      store.addImage(alice.defaultVariantId, newMediaObjectId(), { isPrimary: idx === 0 }),
    )

    const queryClient = createStoryAssetsQueryClient()
    onTestFinished(() => { queryClient.clear() })

    const view = render(
      <StoryAssetsBoard
        actions={actions}
        initialSelectedAssetId={alice.id}
        queryClient={queryClient}
        t={t}
      />,
    )

    const gallery = await waitFor(() => view.getByTestId('hua-asset-gallery-grid'))
    const getRow = (index: number) => gallery.querySelector<HTMLDivElement>(`[data-index="${index}"]`)!
    const parseTranslateY = (el: HTMLElement) => {
      const match = /translateY\((-?\d+(?:\.\d+)?)px\)/.exec(el.style.transform)
      return match ? Number(match[1]) : Number.NaN
    }

    await waitFor(() => {
      expect(getRow(0)).toBeTruthy()
      expect(getRow(1)).toBeTruthy()
      expect(parseTranslateY(getRow(1))).toBeGreaterThanOrEqual(236)
    })

    const createRowResizeEntry = (target: Element, width: number, height: number): ResizeObserverEntry => ({
      target,
      borderBoxSize: [{ blockSize: height, inlineSize: width }],
      contentBoxSize: [{ blockSize: height, inlineSize: width }],
      devicePixelContentBoxSize: [{ blockSize: height, inlineSize: width }],
      contentRect: target.getBoundingClientRect(),
    })

    const notifyRowObservers = (width: number, height: number) => {
      const rows = [getRow(0), getRow(1)]
      for (const observer of observers) {
        const rowEntries = rows
          .filter(row => observer.elements.has(row))
          .map(target => createRowResizeEntry(target, width, height))
        if (rowEntries.length > 0) {
          observer.callback(rowEntries, {} as ResizeObserver)
        }
      }
    }

    const notifyContainerObservers = () => {
      for (const observer of observers) {
        if (observer.elements.has(gallery)) {
          observer.callback([], {} as ResizeObserver)
        }
      }
    }

    // Narrow window (<=920px): detail panel expands to full width and 4:3 cards grow to 396.25px per row.
    // Fire row ResizeObservers BEFORE container ResizeObserver (Chromium's order) and confirm
    // container resize does not wipe measured row heights back to the 236px estimate.
    currentViewportWidth = 860
    currentRowHeight = 396.25
    notifyRowObservers(currentViewportWidth, currentRowHeight)
    notifyContainerObservers()

    await waitFor(() => {
      expect(parseTranslateY(getRow(1))).toBeGreaterThanOrEqual(397)
    })

    // Widen back (>920px) with container ResizeObserver firing BEFORE row ResizeObservers.
    currentViewportWidth = 360
    currentRowHeight = 236
    notifyContainerObservers()
    notifyRowObservers(currentViewportWidth, currentRowHeight)

    await waitFor(() => {
      expect(parseTranslateY(getRow(1))).toBe(236)
    })

    // Narrow again (<=920px) with row ResizeObservers first and verify row 0's 2nd image can be removed.
    currentViewportWidth = 860
    currentRowHeight = 396.25
    notifyRowObservers(currentViewportWidth, currentRowHeight)
    notifyContainerObservers()

    await waitFor(() => {
      expect(parseTranslateY(getRow(1))).toBeGreaterThanOrEqual(397)
    })

    // Row 0's 2nd image remove button remains unoccluded and removes the image.
    const secondImage = images[1]!
    fireEvent.click(within(gallery).getByTestId(`hua-gallery-remove-${secondImage.refKey}`))
    await waitFor(() => {
      expect(store.get(alice.id).images.some(item => item.id === secondImage.id)).toBe(false)
    })
  })
})
