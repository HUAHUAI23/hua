/** Asset detail panel: variant management (add/edit/delete/inheritance/copy @var_*), image gallery (thumbnails/upload/primary/remove), media viewer trigger, and canvas image-node jump. */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type ReactNode, type SubmitEvent } from 'react'
import { useMutation } from '@tanstack/react-query'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { CanvasId, MediaObjectId } from '@hua/ids'
import type {
  AssetDetail,
  AssetImage,
  AssetImageId,
  AssetVariant,
  AssetView,
  VariantId,
  VariantInput,
} from '@hua/story-assets/types'
import type { MediaViewerItem, MediaViewerOpenRequest } from '@hua/ui-media/client'
import {
  useDeleteVariantMutation,
  useOpenAssetImageNodeMutation,
  useRemoveAssetImageMutation,
  useSaveVariantMutation,
  useStoryAssetDetailQuery,
  useUpdateAssetImageMutation,
  useUploadAssetImageMutation,
  type StoryAssetsActions,
} from './queries.ts'
import {
  ASSET_MEDIA_ROUTE_PREFIX,
  assetMediaThumbUrl,
  assetTypeLocaleKey,
  isAllowedAssetImageMime,
  isAllowedAssetImageSize,
  mapAssetErrorKey,
  orderAssetVariants,
  previewVariantRefKey,
  resolveVariantImages,
} from './ref-preview.ts'
import { MAX_ASSET_IMAGE_UPLOAD_BYTES } from '../types.ts'
import css from './assets.module.css'

type Translate = PropsLocale<'huaAssets'>['t']

/** Props for {@link AssetDetailPanel}. */
export interface AssetDetailPanelProps {
  /** Selected asset summary (provides immediate header info before detail loads). */
  readonly asset: AssetView
  /** Active canvas ID used when locating or creating an image-generation node, if available. */
  readonly activeCanvasId: CanvasId | null
  readonly label?: string
  /** Reserved ref keys in the active scope for accurate `@var_*` previews. */
  readonly takenRefKeys: ReadonlySet<string>
  /** Remote actions injected by the plugin or test harness. */
  readonly actions: StoryAssetsActions
  /** Localized message lookup. */
  readonly t: Translate
  /** Open the asset metadata edit modal. */
  readonly onEditAsset: (asset: AssetView) => void
  /** Close the detail panel. */
  readonly onClose: () => void
}

type VariantFormMode =
  | { readonly kind: 'create' }
  | { readonly kind: 'edit'; readonly variant: AssetVariant }

interface CopyFeedback {
  readonly key: string
  readonly status: 'copied' | 'failed'
}

interface CanvasJumpNotice {
  readonly status: 'created' | 'located' | 'no-canvas' | 'error'
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    const clipboard: Partial<Clipboard> | undefined = typeof navigator !== 'undefined' ? navigator.clipboard : undefined
    if (clipboard && typeof clipboard.writeText === 'function') {
      await clipboard.writeText(text)
      return true
    }
    return false
  } catch {
    return false
  }
}

const GALLERY_COLUMNS = 2
const OWN_GALLERY_ROW_HEIGHT = 236
const INHERITED_GALLERY_ROW_HEIGHT = 196
const GALLERY_INITIAL_RECT = { width: 360, height: 360 }

interface VirtualizedGalleryGridProps<T> {
  readonly items: readonly T[]
  readonly estimatedRowHeight: number
  readonly testId?: string
  readonly renderItem: (item: T, index: number) => ReactNode
}

function VirtualizedGalleryGrid<T>({
  items,
  estimatedRowHeight,
  testId,
  renderItem,
}: VirtualizedGalleryGridProps<T>) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const rowCount = Math.ceil(items.length / GALLERY_COLUMNS)

  const rowVirtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: rowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => estimatedRowHeight,
    overscan: 2,
    initialRect: GALLERY_INITIAL_RECT,
    measureElement: (element, entry) => {
      const boxHeight = entry?.borderBoxSize[0]?.blockSize
      if (typeof boxHeight === 'number' && boxHeight > 0) {
        return Math.ceil(boxHeight)
      }
      const rectHeight = element.getBoundingClientRect().height
      if (rectHeight > 0) {
        return Math.ceil(rectHeight)
      }
      return element.offsetHeight > 0 ? Math.ceil(element.offsetHeight) : estimatedRowHeight
    },
    observeElementRect: (instance, cb) => {
      const element = instance.scrollElement
      if (!element) {
        cb(GALLERY_INITIAL_RECT)
        return
      }
      let lastWidth: number | null = null
      const emit = () => {
        const rect = element.getBoundingClientRect()
        const roundedWidth = Math.round(rect.width)
        const widthChanged = lastWidth !== null && roundedWidth > 0 && roundedWidth !== lastWidth
        if (roundedWidth > 0) lastWidth = roundedWidth
        cb(rect.height > 0 ? { width: rect.width, height: rect.height } : GALLERY_INITIAL_RECT)
        if (widthChanged) {
          for (const row of element.querySelectorAll<HTMLDivElement>('[data-index]')) {
            instance.measureElement(row)
          }
        }
      }
      emit()
      if (typeof ResizeObserver === 'undefined') return
      const observer = new ResizeObserver(emit)
      observer.observe(element)
      return () => { observer.disconnect() }
    },
  })

  return (
    <div className={css.galleryScrollViewport} data-testid={testId} ref={scrollRef}>
      <div
        className={css.galleryVirtualTrack}
        role="list"
        style={{ height: `${rowVirtualizer.getTotalSize()}px` }}
      >
        {rowVirtualizer.getVirtualItems().map(virtualRow => {
          const startIndex = virtualRow.index * GALLERY_COLUMNS
          const rowItems = items.slice(startIndex, startIndex + GALLERY_COLUMNS)
          return (
            <div
              className={css.galleryVirtualRow}
              data-index={virtualRow.index}
              key={virtualRow.key}
              ref={rowVirtualizer.measureElement}
              style={{ transform: `translateY(${virtualRow.start}px)` }}
            >
              {rowItems.map((item, offset) => renderItem(item, startIndex + offset))}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function buildViewerItems(
  detail: AssetDetail,
  variantTitle: string,
  images: readonly AssetImage[],
): readonly MediaViewerItem[] {
  return images.map(image => ({
    mediaId: image.mediaId,
    kind: 'image',
    title: image.caption?.trim() || `${detail.name} · ${variantTitle} (@${image.refKey})`,
  }))
}

/**
 * Side panel displaying one story asset's variants, inheritance preview, image gallery,
 * `@hua/ui-media` viewer trigger, and one-click canvas image-node jump.
 * @param props - Selected asset, active canvas ID, actions, and callbacks.
 * @returns Accessible asset detail region.
 */
export function AssetDetailPanel({
  asset,
  activeCanvasId,
  label,
  takenRefKeys,
  actions,
  t,
  onEditAsset,
  onClose,
}: AssetDetailPanelProps) {
  const detailQuery = useStoryAssetDetailQuery(actions, asset.id)
  const videoMutation = useMutation({
    mutationFn: async (mediaId: MediaObjectId) => {
      if (!actions.removeVideo) throw new Error('HUA_ASSET_STORAGE_FAILED')
      await actions.removeVideo(asset.id, mediaId)
    },
    onSuccess: () => detailQuery.refetch(),
  })
  const voiceMutation = useMutation({
    mutationFn: async ({ mediaId, action }: { mediaId: MediaObjectId; action: 'primary' | 'remove' }) => {
      if (!actions.changeVoice) throw new Error('HUA_ASSET_STORAGE_FAILED')
      await actions.changeVoice(asset.id, mediaId, action)
    },
    onSuccess: () => detailQuery.refetch(),
  })
  const saveVariantMutation = useSaveVariantMutation(actions)
  const deleteVariantMutation = useDeleteVariantMutation(actions)
  const uploadMutation = useUploadAssetImageMutation(actions)
  const updateImageMutation = useUpdateAssetImageMutation(actions)
  const removeImageMutation = useRemoveAssetImageMutation(actions)
  const openNodeMutation = useOpenAssetImageNodeMutation(actions)

  const [selectedVariantId, setSelectedVariantId] = useState<VariantId>(asset.defaultVariantId)
  const [variantForm, setVariantForm] = useState<VariantFormMode | null>(null)
  const [stateKeyInput, setStateKeyInput] = useState('')
  const [titleInput, setTitleInput] = useState('')
  const [parentVariantId, setParentVariantId] = useState<VariantId | ''>(asset.defaultVariantId)
  const [copyFeedback, setCopyFeedback] = useState<CopyFeedback | null>(null)
  const [uploadValidationError, setUploadValidationError] = useState<string | null>(null)
  const [failedThumbIds, setFailedThumbIds] = useState<ReadonlySet<AssetImageId>>(() => new Set())
  const [canvasNotice, setCanvasNotice] = useState<CanvasJumpNotice | null>(null)

  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const stateKeyFieldId = useId()
  const titleFieldId = useId()
  const parentFieldId = useId()

  useEffect(() => {
    setSelectedVariantId(asset.defaultVariantId)
    setVariantForm(null)
    setUploadValidationError(null)
    setFailedThumbIds(new Set())
    setCanvasNotice(null)
  }, [asset.id, asset.defaultVariantId])

  useEffect(() => () => {
    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current)
  }, [])

  const detail = detailQuery.data

  const orderedVariants = useMemo(
    () => (detail ? orderAssetVariants(detail.variants, detail.defaultVariantId) : []),
    [detail],
  )

  const activeVariant = useMemo(() => {
    if (!detail || orderedVariants.length === 0) return null
    return orderedVariants.find(item => item.id === selectedVariantId)
      ?? orderedVariants.find(item => item.id === detail.defaultVariantId)
      ?? orderedVariants[0]
      ?? null
  }, [detail, orderedVariants, selectedVariantId])

  const imageCountsByVariant = useMemo(() => {
    const counts = new Map<VariantId, number>()
    if (!detail) return counts
    for (const image of detail.images) {
      counts.set(image.variantId, (counts.get(image.variantId) ?? 0) + 1)
    }
    return counts
  }, [detail])

  const childCountByVariant = useMemo(() => {
    const counts = new Map<VariantId, number>()
    if (!detail) return counts
    for (const variant of detail.variants) {
      if (variant.inheritsFromVariantId) {
        counts.set(variant.inheritsFromVariantId, (counts.get(variant.inheritsFromVariantId) ?? 0) + 1)
      }
    }
    return counts
  }, [detail])

  const variantById = useMemo(
    () => new Map(orderedVariants.map(item => [item.id, item])),
    [orderedVariants],
  )

  const imageResolution = useMemo(
    () => (detail && activeVariant ? resolveVariantImages(detail, activeVariant.id) : null),
    [activeVariant, detail],
  )

  const ownViewerItems = useMemo<readonly MediaViewerItem[]>(
    () => (detail && activeVariant && imageResolution
      ? buildViewerItems(detail, activeVariant.title, imageResolution.own)
      : []),
    [activeVariant, detail, imageResolution],
  )

  const inheritedViewerItems = useMemo<readonly MediaViewerItem[]>(
    () => (detail && imageResolution
      ? imageResolution.inherited.map(({ image, fromVariant }) => ({
          mediaId: image.mediaId,
          kind: 'image' as const,
          title: image.caption?.trim() || `${detail.name} · ${fromVariant.title} (@${image.refKey})`,
        }))
      : []),
    [detail, imageResolution],
  )

  const handleCopyRef = useCallback(async (bareRefKey: string): Promise<void> => {
    const ok = await copyTextToClipboard(`@${bareRefKey}`)
    setCopyFeedback({ key: bareRefKey, status: ok ? 'copied' : 'failed' })
    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => { setCopyFeedback(null) }, 2000)
  }, [])

  const openCreateVariant = useCallback((): void => {
    saveVariantMutation.reset()
    setVariantForm({ kind: 'create' })
    setStateKeyInput('')
    setTitleInput('')
    setParentVariantId(activeVariant?.id ?? asset.defaultVariantId)
  }, [activeVariant?.id, asset.defaultVariantId, saveVariantMutation])

  const openEditVariant = useCallback((variant: AssetVariant): void => {
    saveVariantMutation.reset()
    setVariantForm({ kind: 'edit', variant })
    setStateKeyInput(variant.stateKey)
    setTitleInput(variant.title)
    setParentVariantId(variant.inheritsFromVariantId ?? '')
  }, [saveVariantMutation])

  const closeVariantForm = useCallback((): void => {
    setVariantForm(null)
  }, [])

  const normalizedStateKey = stateKeyInput.normalize('NFKC').trim()
  const isBaseReserved = variantForm?.kind === 'create' && normalizedStateKey === 'base'
  const isDuplicateStateKey = useMemo(() => {
    if (variantForm?.kind !== 'create' || !normalizedStateKey || !detail) return false
    return detail.variants.some(item => item.stateKey === normalizedStateKey)
  }, [detail, normalizedStateKey, variantForm?.kind])

  const variantRefPreview = useMemo(() => {
    if (!detail || variantForm?.kind !== 'create') return null
    if (isBaseReserved || isDuplicateStateKey) return null
    return previewVariantRefKey(detail.refKey, stateKeyInput, takenRefKeys)
  }, [detail, isBaseReserved, isDuplicateStateKey, stateKeyInput, takenRefKeys, variantForm?.kind])

  const canSubmitVariant = variantForm !== null
    && normalizedStateKey.length > 0
    && titleInput.trim().length > 0
    && !isBaseReserved
    && !isDuplicateStateKey
    && !saveVariantMutation.isPending

  const handleVariantSubmit = useCallback((event: SubmitEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (!detail || !variantForm || !canSubmitVariant) return
    const variantInput: VariantInput = variantForm.kind === 'create'
      ? {
          stateKey: normalizedStateKey,
          title: titleInput.trim(),
          ...(parentVariantId ? { inheritsFromVariantId: parentVariantId } : {}),
        }
      : {
          stateKey: variantForm.variant.stateKey,
          title: titleInput.trim(),
        }
    saveVariantMutation.mutate({
      assetId: detail.id,
      mode: variantForm.kind,
      ...(variantForm.kind === 'edit' ? { variantId: variantForm.variant.id } : {}),
      variant: variantInput,
    }, {
      onSuccess: () => {
        setVariantForm(null)
      },
    })
  }, [canSubmitVariant, detail, normalizedStateKey, parentVariantId, saveVariantMutation, titleInput, variantForm])

  const handleDeleteVariant = useCallback((variant: AssetVariant): void => {
    if (!detail) return
    deleteVariantMutation.reset()
    deleteVariantMutation.mutate({
      scope: detail.scope,
      assetId: detail.id,
      variantId: variant.id,
    }, {
      onSuccess: () => {
        if (selectedVariantId === variant.id) {
          setSelectedVariantId(detail.defaultVariantId)
        }
      },
    })
  }, [deleteVariantMutation, detail, selectedVariantId])

  const handleFileChange = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file || !detail || !activeVariant) return
    setUploadValidationError(null)
    uploadMutation.reset()

    if (!isAllowedAssetImageMime(file.type)) {
      setUploadValidationError(t('galleryInvalidFile'))
      return
    }
    if (file.size > MAX_ASSET_IMAGE_UPLOAD_BYTES) {
      setUploadValidationError(t('galleryFileTooLarge'))
      return
    }
    if (!isAllowedAssetImageSize(file.size)) {
      setUploadValidationError(t('galleryInvalidFile'))
      return
    }
    if (!actions.uploadImage) {
      setUploadValidationError(t('galleryUploadUnavailable'))
      return
    }
    uploadMutation.mutate({
      scope: detail.scope,
      assetId: detail.id,
      request: {
        variantId: activeVariant.id,
        file,
        mimeType: file.type,
      },
    })
  }, [actions.uploadImage, activeVariant, detail, t, uploadMutation])

  const handleSetPrimary = useCallback((image: AssetImage): void => {
    if (!detail) return
    updateImageMutation.mutate({
      scope: detail.scope,
      assetId: detail.id,
      imageId: image.id,
      input: { isPrimary: true },
    })
  }, [detail, updateImageMutation])

  const handleRemoveImage = useCallback((image: AssetImage): void => {
    if (!detail) return
    removeImageMutation.mutate({
      scope: detail.scope,
      assetId: detail.id,
      imageId: image.id,
    })
  }, [detail, removeImageMutation])

  const handleOpenViewer = useCallback((items: readonly MediaViewerItem[], index: number): void => {
    if (!actions.openMedia || items.length === 0) return
    const request: MediaViewerOpenRequest = {
      items,
      index,
      source: 'gallery',
    }
    actions.openMedia(request)
  }, [actions])

  const handleGenerateOrLocateOnCanvas = useCallback((): void => {
    if (!detail) return
    if (!activeCanvasId) {
      setCanvasNotice({ status: 'no-canvas' })
      return
    }
    setCanvasNotice(null)
    openNodeMutation.mutate({
      canvasId: activeCanvasId,
      assetId: detail.id,
      ...(activeVariant ? { variantId: activeVariant.id } : {}),
    }, {
      onSuccess: (result) => {
        setCanvasNotice({ status: result.created ? 'created' : 'located' })
      },
      onError: () => {
        setCanvasNotice({ status: 'error' })
      },
    })
  }, [activeCanvasId, activeVariant, detail, openNodeMutation])

  const markThumbFailed = useCallback((imageId: AssetImageId): void => {
    setFailedThumbIds(prev => {
      if (prev.has(imageId)) return prev
      const next = new Set(prev)
      next.add(imageId)
      return next
    })
  }, [])

  const renderOwnGalleryItem = useCallback((image: AssetImage, index: number): ReactNode => {
    if (!detail || !activeVariant) return null
    const thumbUrl = assetMediaThumbUrl(image.mediaId)
    const thumbFailed = failedThumbIds.has(image.id)
    return (
      <div
        className={css.galleryCard}
        data-testid={`hua-gallery-image-${image.refKey}`}
        key={image.id}
        role="listitem"
      >
        <button
          aria-label={image.caption?.trim() || `${t('galleryOpenViewer')} (@${image.refKey})`}
          className={css.galleryThumbButton}
          onClick={() => {
            handleOpenViewer(ownViewerItems, index)
          }}
          type="button"
        >
          {!thumbFailed ? (
            <img
              alt={image.caption?.trim() || `${detail.name} ${activeVariant.title}`}
              className={css.galleryThumbImage}
              loading="lazy"
              onError={() => { markThumbFailed(image.id) }}
              src={thumbUrl}
            />
          ) : (
            <span className={css.galleryThumbFallback}>{t('galleryThumbError')}</span>
          )}
          {image.isPrimary ? (
            <span className={css.primaryPill}>{t('galleryPrimaryBadge')}</span>
          ) : null}
        </button>

        <div className={css.galleryCardMeta}>
          <code className={css.refBadge}>@{image.refKey}</code>
          {image.caption ? (
            <p className={css.galleryCaption} title={image.caption}>{image.caption}</p>
          ) : null}
        </div>

        <div className={css.galleryCardActions}>
          {!image.isPrimary ? (
            <button
              className={css.cardActionButton}
              disabled={updateImageMutation.isPending || !actions.updateImage}
              onClick={() => { handleSetPrimary(image) }}
              type="button"
            >
              {t('gallerySetPrimary')}
            </button>
          ) : null}
          <button
            className={css.dangerGhostButton}
            data-testid={`hua-gallery-remove-${image.refKey}`}
            disabled={removeImageMutation.isPending || !actions.removeImage}
            onClick={() => { handleRemoveImage(image) }}
            type="button"
          >
            {t('galleryRemove')}
          </button>
        </div>
      </div>
    )
  }, [
    actions.removeImage,
    actions.updateImage,
    activeVariant,
    detail,
    failedThumbIds,
    handleOpenViewer,
    handleRemoveImage,
    handleSetPrimary,
    markThumbFailed,
    ownViewerItems,
    removeImageMutation.isPending,
    t,
    updateImageMutation.isPending,
  ])

  const renderInheritedGalleryItem = useCallback(
    ({ image, fromVariant }: { readonly image: AssetImage; readonly fromVariant: AssetVariant }, index: number): ReactNode => {
      if (!detail) return null
      const thumbUrl = assetMediaThumbUrl(image.mediaId)
      const thumbFailed = failedThumbIds.has(image.id)
      return (
        <div
          className={css.galleryCard}
          data-testid={`hua-gallery-inherited-${image.refKey}`}
          key={image.id}
          role="listitem"
        >
          <button
            aria-label={image.caption?.trim() || `${t('galleryOpenViewer')} (@${image.refKey})`}
            className={css.galleryThumbButton}
            onClick={() => {
              handleOpenViewer(inheritedViewerItems, index)
            }}
            type="button"
          >
            {!thumbFailed ? (
              <img
                alt={image.caption?.trim() || `${detail.name} ${fromVariant.title}`}
                className={css.galleryThumbImage}
                loading="lazy"
                onError={() => { markThumbFailed(image.id) }}
                src={thumbUrl}
              />
            ) : (
              <span className={css.galleryThumbFallback}>{t('galleryThumbError')}</span>
            )}
            <span className={css.inheritedPill}>
              {t('galleryInheritedBadge', { title: fromVariant.title })}
            </span>
          </button>
          <div className={css.galleryCardMeta}>
            <code className={css.refBadge}>@{image.refKey}</code>
          </div>
        </div>
      )
    },
    [detail, failedThumbIds, handleOpenViewer, inheritedViewerItems, markThumbFailed, t],
  )

  const displayAsset = detail ?? asset
  const displayRef = label ?? displayAsset.name

  return (
    <aside
      aria-label={t('detailHeading')}
      className={css.detailPanel}
      data-testid="hua-asset-detail-panel"
    >
      <div className={css.detailHeader}>
        <div className={css.detailHeaderTop}>
          <div className={css.badgeRow}>
            <span className={css.typeBadge}>{t(assetTypeLocaleKey(displayAsset.type))}</span>
            {displayAsset.origin.author === 'agent' ? (
              <span className={css.originBadge}>{t('originAgent')}</span>
            ) : null}
          </div>
          <div className={css.detailHeaderButtons}>
            <button
              className={css.cardActionButton}
              onClick={() => { onEditAsset(displayAsset) }}
              type="button"
            >
              {t('edit')}
            </button>
            <button
              aria-label={t('closeDetail')}
              className={css.closeButton}
              onClick={onClose}
              type="button"
            >
              ×
            </button>
          </div>
        </div>

        <h2 className={css.detailName}>{displayAsset.name}</h2>

        <div className={css.detailRefRow}>
          <code className={css.refBadge}>@{displayRef}</code>
          <button
            className={css.copyButton}
            onClick={() => { void handleCopyRef(displayRef) }}
            type="button"
          >
            {copyFeedback?.key === displayRef
              ? t(copyFeedback.status === 'copied' ? 'copiedRef' : 'copyFailed')
              : t('copyRef')}
          </button>
        </div>

        {displayAsset.description ? (
          <p className={css.detailDescription}>{displayAsset.description}</p>
        ) : (
          <p className={css.cardDescriptionEmpty}>{t('noDescription')}</p>
        )}

        <div className={css.canvasActionBar}>
          <button
            className={css.primaryButton}
            data-testid="hua-asset-generate-canvas-btn"
            disabled={!detail || !actions.openImageNode || openNodeMutation.isPending}
            onClick={handleGenerateOrLocateOnCanvas}
            type="button"
          >
            {openNodeMutation.isPending ? t('generatingOnCanvas') : t('generateOnCanvas')}
          </button>
          {canvasNotice ? (
            <p
              className={canvasNotice.status === 'error' || canvasNotice.status === 'no-canvas'
                ? css.errorText
                : css.noticeText}
              data-testid="hua-asset-canvas-notice"
              role={canvasNotice.status === 'error' || canvasNotice.status === 'no-canvas' ? 'alert' : 'status'}
            >
              {t(
                canvasNotice.status === 'created'
                  ? 'openImageNodeCreated'
                  : canvasNotice.status === 'located'
                    ? 'openImageNodeLocated'
                    : canvasNotice.status === 'no-canvas'
                      ? 'openImageNodeNoCanvas'
                      : 'openImageNodeError',
              )}
            </p>
          ) : null}
        </div>
      </div>

      <div className={css.detailBody}>
        {detailQuery.isPending ? (
          <div className={css.detailStateBox} data-testid="hua-asset-detail-loading" role="status">
            <p className={css.stateDescription}>{t('loadingDetail')}</p>
          </div>
        ) : detailQuery.isError || !detail ? (
          <div className={css.detailErrorBox} data-testid="hua-asset-detail-error" role="alert">
            <p className={css.errorText}>{t('detailError')}</p>
            <button
              className={css.secondaryButton}
              onClick={() => { void detailQuery.refetch() }}
              type="button"
            >
              {t('retry')}
            </button>
          </div>
        ) : (
          <>
            {detail.videos.length > 0 && <section className={css.detailSection} data-testid="asset-videos">
              <h3 className={css.sectionTitle}>{t('videosTitle')}</h3>
              {detail.videos.map(clip => {
                const src = ASSET_MEDIA_ROUTE_PREFIX + '/' + clip.mediaId
                return <div key={clip.mediaId} className={css.recording}>
                  <video controls preload="metadata" src={src} poster={src + '?v=' + clip.poster} />
                  <div className={css.variantItemActions}>
                    <span className={css.typeBadge}>{clip.mime.slice(6).toUpperCase()}</span>
                    <span>{t('clipDuration', { seconds: (clip.durationMs / 1000).toFixed(2) })}</span>
                    <button type="button" className={css.secondaryButton} disabled={videoMutation.isPending}
                      onClick={() => { videoMutation.mutate(clip.mediaId) }}>{t('removeVideo')}</button>
                  </div>
                </div>
              })}
              {videoMutation.isError && <p role="alert" className={css.errorText}>{t('videoError')}</p>}
            </section>}
            {detail.voices.length > 0 && <section className={css.detailSection} data-testid="asset-voices">
              <h3 className={css.sectionTitle}>{t('voicesTitle')}</h3>
              {detail.voices.map((mediaId, index) => (
                <div key={mediaId} className={css.recording}>
                  <audio controls preload="none" src={ASSET_MEDIA_ROUTE_PREFIX + '/' + mediaId} />
                  <div className={css.variantItemActions}>
                    {index === 0 ? <span className={css.typeBadge}>{t('primaryVoice')}</span> :
                      <button type="button" className={css.secondaryButton} disabled={voiceMutation.isPending}
                        onClick={() => { voiceMutation.mutate({ mediaId, action: 'primary' }) }}>{t('makePrimaryVoice')}</button>}
                    <button type="button" className={css.secondaryButton} disabled={voiceMutation.isPending}
                      onClick={() => { voiceMutation.mutate({ mediaId, action: 'remove' }) }}>{t('removeVoice')}</button>
                  </div>
                </div>
              ))}
              {voiceMutation.isError && <p role="alert" className={css.errorText}>{t('voiceError')}</p>}
            </section>}
            {/* Variants section */}
            <section className={css.detailSection} data-testid="hua-asset-variants-section">
              <div className={css.sectionHeader}>
                <h3 className={css.sectionTitle}>{t('variantsTitle')}</h3>
                <button
                  className={css.secondaryButton}
                  data-testid="hua-variant-add-btn"
                  onClick={openCreateVariant}
                  type="button"
                >
                  {t('variantAdd')}
                </button>
              </div>

              {variantForm ? (
                <form
                  className={css.variantForm}
                  data-testid="hua-variant-form"
                  onSubmit={handleVariantSubmit}
                >
                  <div className={css.field}>
                    <label className={css.fieldLabel} htmlFor={stateKeyFieldId}>
                      {t('variantStateKey')}
                    </label>
                    <input
                      className={css.textInput}
                      disabled={variantForm.kind === 'edit' || saveVariantMutation.isPending}
                      id={stateKeyFieldId}
                      onChange={event => { setStateKeyInput(event.currentTarget.value) }}
                      placeholder={t('variantStateKeyPlaceholder')}
                      required
                      type="text"
                      value={stateKeyInput}
                    />
                    {variantForm.kind === 'edit' ? (
                      <p className={css.fieldHint}>{t('variantStateKeyLocked')}</p>
                    ) : isBaseReserved ? (
                      <p className={css.errorText} role="alert">{t('variantStateKeyBaseReserved')}</p>
                    ) : isDuplicateStateKey ? (
                      <p className={css.errorText} role="alert">
                        {t('variantDuplicateStateKey', { stateKey: normalizedStateKey })}
                      </p>
                    ) : null}
                  </div>

                  {variantForm.kind === 'create' ? (
                    <div className={css.field}>
                      <span className={css.fieldLabel}>{t('variantRefPreview')}</span>
                      <div className={css.refPreviewBox} data-testid="hua-variant-ref-preview">
                        {variantRefPreview ? (
                          <code className={css.refPreviewValue}>@{variantRefPreview}</code>
                        ) : (
                          <span className={css.refPreviewPlaceholder}>{t('variantRefPlaceholder')}</span>
                        )}
                      </div>
                    </div>
                  ) : null}

                  <div className={css.field}>
                    <label className={css.fieldLabel} htmlFor={titleFieldId}>
                      {t('variantTitle')}
                    </label>
                    <input
                      className={css.textInput}
                      disabled={saveVariantMutation.isPending}
                      id={titleFieldId}
                      onChange={event => { setTitleInput(event.currentTarget.value) }}
                      placeholder={t('variantTitlePlaceholder')}
                      required
                      type="text"
                      value={titleInput}
                    />
                  </div>

                  <div className={css.field}>
                    <label className={css.fieldLabel} htmlFor={parentFieldId}>
                      {t('variantInheritsFrom')}
                    </label>
                    <select
                      className={css.scopeSelect}
                      disabled={variantForm.kind === 'edit' || saveVariantMutation.isPending}
                      id={parentFieldId}
                      onChange={event => {
                        const value = event.currentTarget.value
                        setParentVariantId(value ? value as VariantId : '')
                      }}
                      value={parentVariantId}
                    >
                      <option value="">{t('variantInheritsNone')}</option>
                      {orderedVariants.map(candidate => (
                        <option key={candidate.id} value={candidate.id}>
                          {candidate.title} (@{candidate.refKey})
                        </option>
                      ))}
                    </select>
                    {variantForm.kind === 'edit' ? (
                      <p className={css.fieldHint}>{t('variantParentLocked')}</p>
                    ) : null}
                  </div>

                  {saveVariantMutation.error ? (
                    <p className={css.errorText} data-testid="hua-variant-form-error" role="alert">
                      {t(
                        mapAssetErrorKey(saveVariantMutation.error) === 'errorConflict'
                          ? (variantForm.kind === 'edit' ? 'variantEditConflict' : 'variantCreateConflict')
                          : mapAssetErrorKey(saveVariantMutation.error),
                      )}
                    </p>
                  ) : null}

                  <div className={css.dialogFooter}>
                    <button
                      className={css.secondaryButton}
                      disabled={saveVariantMutation.isPending}
                      onClick={closeVariantForm}
                      type="button"
                    >
                      {t('cancel')}
                    </button>
                    <button
                      className={css.primaryButton}
                      disabled={!canSubmitVariant}
                      type="submit"
                    >
                      {saveVariantMutation.isPending
                        ? t('saving')
                        : t(variantForm.kind === 'create' ? 'variantCreate' : 'variantSave')}
                    </button>
                  </div>
                </form>
              ) : null}

              {deleteVariantMutation.error ? (
                <p className={css.errorText} role="alert">
                  {t(mapAssetErrorKey(deleteVariantMutation.error))}
                </p>
              ) : null}

              <ul className={css.variantList} data-testid="hua-variant-list">
                {orderedVariants.map(variant => {
                  const isDefault = variant.id === detail.defaultVariantId || variant.stateKey === 'base'
                  const isSelected = activeVariant?.id === variant.id
                  const parentVariant = variant.inheritsFromVariantId
                    ? variantById.get(variant.inheritsFromVariantId)
                    : undefined
                  const hasChildren = (childCountByVariant.get(variant.id) ?? 0) > 0
                  const count = imageCountsByVariant.get(variant.id) ?? 0

                  return (
                    <li
                      className={css.variantItem}
                      data-selected={isSelected ? 'true' : 'false'}
                      data-testid={`hua-variant-item-${variant.stateKey}`}
                      key={variant.id}
                    >
                      <button
                        aria-pressed={isSelected}
                        className={css.variantSelectButton}
                        onClick={() => { setSelectedVariantId(variant.id) }}
                        type="button"
                      >
                        <div className={css.variantItemHeader}>
                          <span className={css.variantItemTitle}>{variant.title}</span>
                          {isDefault ? (
                            <span className={css.typeBadge}>{t('variantDefaultBadge')}</span>
                          ) : (
                            <span className={css.originBadge}>{variant.stateKey}</span>
                          )}
                          <span className={css.variantCountBadge}>
                            {t('variantImageCount', { count })}
                          </span>
                        </div>
                        {parentVariant ? (
                          <span className={css.variantInheritsText}>
                            {t('variantInheritsLabel', { title: parentVariant.title })}
                          </span>
                        ) : null}
                      </button>

                      <div className={css.variantItemActions}>
                        <code className={css.refBadge} title={`@${variant.refKey}`}>
                          @{variant.refKey}
                        </code>
                        <button
                          aria-label={t('variantCopyRef', { refKey: variant.refKey })}
                          className={css.copyButton}
                          data-testid={`hua-variant-copy-${variant.stateKey}`}
                          onClick={() => { void handleCopyRef(variant.refKey) }}
                          type="button"
                        >
                          {copyFeedback?.key === variant.refKey
                            ? t(copyFeedback.status === 'copied' ? 'copiedRef' : 'copyFailed')
                            : t('copyRef')}
                        </button>
                        {!isDefault ? (
                          <>
                            <button
                              className={css.cardActionButton}
                              data-testid={`hua-variant-edit-${variant.stateKey}`}
                              onClick={() => { openEditVariant(variant) }}
                              type="button"
                            >
                              {t('edit')}
                            </button>
                            <button
                              className={css.dangerGhostButton}
                              data-testid={`hua-variant-delete-${variant.stateKey}`}
                              disabled={hasChildren || deleteVariantMutation.isPending}
                              onClick={() => { handleDeleteVariant(variant) }}
                              title={hasChildren ? t('variantDeleteBlockedChildren') : undefined}
                              type="button"
                            >
                              {t('variantDelete')}
                            </button>
                          </>
                        ) : null}
                      </div>
                    </li>
                  )
                })}
              </ul>

              {imageResolution && imageResolution.chain.length > 1 ? (
                <div className={css.inheritanceBox} data-testid="hua-variant-inheritance-preview">
                  <span className={css.fieldLabel}>{t('variantInheritanceChain')}</span>
                  <div className={css.inheritanceChain}>
                    {imageResolution.chain.map((step, index) => (
                      <span className={css.inheritanceStep} key={step.id}>
                        {index > 0 ? <span aria-hidden="true" className={css.inheritanceArrow}>→</span> : null}
                        <span className={css.inheritancePill}>
                          {step.title} (<code>@{step.refKey}</code>)
                        </span>
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}
            </section>

            {/* Image gallery section */}
            {activeVariant && imageResolution ? (
              <section className={css.detailSection} data-testid="hua-asset-gallery-section">
                <div className={css.sectionHeader}>
                  <div className={css.sectionTitleGroup}>
                    <h3 className={css.sectionTitle}>{t('galleryTitle')}</h3>
                    <span className={css.fieldHint}>{t('galleryUploadHint')}</span>
                  </div>
                  <div className={css.uploadControls}>
                    <input
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      className={css.hiddenFileInput}
                      data-testid="hua-gallery-file-input"
                      onChange={handleFileChange}
                      ref={fileInputRef}
                      type="file"
                    />
                    <button
                      className={css.secondaryButton}
                      data-testid="hua-gallery-upload-btn"
                      disabled={uploadMutation.isPending || !actions.uploadImage}
                      onClick={() => { fileInputRef.current?.click() }}
                      type="button"
                    >
                      {uploadMutation.isPending ? t('galleryUploading') : t('galleryUpload')}
                    </button>
                  </div>
                </div>

                {uploadValidationError ? (
                  <p className={css.errorText} data-testid="hua-gallery-upload-error" role="alert">
                    {uploadValidationError}
                  </p>
                ) : uploadMutation.error ? (
                  <p className={css.errorText} data-testid="hua-gallery-upload-error" role="alert">
                    {t(mapAssetErrorKey(uploadMutation.error))}
                  </p>
                ) : null}

                {removeImageMutation.error ? (
                  <p className={css.errorText} role="alert">
                    {t(mapAssetErrorKey(removeImageMutation.error))}
                  </p>
                ) : null}

                {imageResolution.own.length > 0 ? (
                  <VirtualizedGalleryGrid
                    estimatedRowHeight={OWN_GALLERY_ROW_HEIGHT}
                    items={imageResolution.own}
                    key={`own-${activeVariant.id}`}
                    renderItem={renderOwnGalleryItem}
                    testId="hua-asset-gallery-grid"
                  />
                ) : (
                  <p className={css.fieldHint} data-testid="hua-asset-gallery-empty">
                    {imageResolution.inherited.length > 0
                      ? t('galleryInheritedEmptyHint')
                      : t('galleryEmpty')}
                  </p>
                )}

                {imageResolution.inherited.length > 0 ? (
                  <div className={css.inheritedGallery} data-testid="hua-asset-gallery-inherited">
                    <h4 className={css.inheritedTitle}>{t('galleryInheritedTitle')}</h4>
                    <VirtualizedGalleryGrid
                      estimatedRowHeight={INHERITED_GALLERY_ROW_HEIGHT}
                      items={imageResolution.inherited}
                      key={`inherited-${activeVariant.id}`}
                      renderItem={renderInheritedGalleryItem}
                    />
                  </div>
                ) : null}
              </section>
            ) : null}
          </>
        )}
      </div>
    </aside>
  )
}
