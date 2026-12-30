/** Asset metadata, reference images, looks and canvas uses. */
import { IconChevronLeftOutlineRegular, IconEllipsisOutlineRegular, Menu } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { assetNames } from '@hua/story-assets/types'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode, type SubmitEvent } from 'react'
import { useMutation } from '@tanstack/react-query'
import { useVirtualizer } from '@tanstack/react-virtual'
import { assetUses } from './asset-uses.ts'
import type { CanvasAssetLinks } from '@hua/ui-layout/client'
import { AudioPlayer, CloseButton, Select, ToolbarButton } from '@hua/ui-kit/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { uuidv7, type CanvasId, type MediaObjectId } from '@hua/ids'
import type {
  AssetDetail,
  AssetImage,
  AssetImageId,
  ImageResultPolicy,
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
  useUpsertStoryAssetMutation,
  useStoryAssetDetailQuery,
  useUpdateAssetImageMutation,
  type StoryAssetsActions,
} from './queries.ts'
import {
  ASSET_MEDIA_ROUTE_PREFIX,
  assetMediaThumbUrl,
  mapAssetErrorKey,
  orderAssetVariants,
  resolveVariantImages,
} from './ref-preview.ts'
import { AssetImageUpload } from './AssetImageUpload.tsx'
import css from './assets.module.css'

type Translate = PropsLocale<'huaAssets'>['t']

/** Props for {@link AssetDetailPanel}. */
export interface AssetDetailPanelProps {
  /** Selected asset summary (provides immediate header info before detail loads). */
  readonly asset: AssetView
  /** Active canvas ID used when locating or creating an image-generation node, if available. */
  readonly activeCanvasId: CanvasId | null
  readonly links?: CanvasAssetLinks | undefined
  readonly assets: readonly AssetView[]
  readonly closeDrawer: (() => void) | undefined
  readonly onDeleteAsset: (asset: AssetView) => void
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

function ImageStatus({ image, t }: { image: AssetImage; t: Translate }) {
  const reasons = image.outdatedReasons
  if (!reasons?.length) return null
  return <p className={css.fieldHint}>{t(reasons.length > 1 ? 'outdatedBoth'
    : reasons.includes('style') ? 'outdatedStyle' : 'outdatedDescription')}</p>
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
    title: image.caption?.trim() || `${detail.name} · ${variantTitle}`,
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
  assets,
  links,
  closeDrawer,
  onDeleteAsset,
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
  const updateImageMutation = useUpdateAssetImageMutation(actions)
  const removeImageMutation = useRemoveAssetImageMutation(actions)
  const openNodeMutation = useOpenAssetImageNodeMutation(actions)

  const [selectedVariantId, setSelectedVariantId] = useState<VariantId>(asset.defaultVariantId)
  const [variantForm, setVariantForm] = useState<VariantFormMode | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [editing, setEditing] = useState<'name' | 'description'>()
  const saveAsset = useUpsertStoryAssetMutation(actions)
  const [titleInput, setTitleInput] = useState('')
  const [parentVariantId, setParentVariantId] = useState<VariantId | ''>(asset.defaultVariantId)
  const [copyFeedback, setCopyFeedback] = useState<CopyFeedback | null>(null)
  const [failedThumbIds, setFailedThumbIds] = useState<ReadonlySet<AssetImageId>>(() => new Set())
  const [canvasNotice, setCanvasNotice] = useState<CanvasJumpNotice | null>(null)

  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const titleFieldId = useId()
  const parentFieldId = useId()

  useEffect(() => {
    setSelectedVariantId(asset.defaultVariantId)
    setVariantForm(null)
    setFailedThumbIds(new Set())
    setCanvasNotice(null)
  }, [asset.id, asset.defaultVariantId])

  useEffect(() => () => {
    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current)
  }, [])

  const detail = detailQuery.data
  const uses = assetUses(links, detail)
  const { labels } = useMemo(() => assetNames(assets.map(item => item.id === detail?.id ? detail : item)), [assets, detail])
  const displayRef = labels.get(asset.refKey) ?? asset.name
  const lookTitle = useCallback((variant: AssetVariant) =>
    variant.stateKey === 'base' ? t('variantDefaultBadge') : variant.title, [t])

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

  const candidates = useMemo(() => detail?.candidates?.filter(item => item.variantId === activeVariant?.id) ?? [],
    [detail, activeVariant])
  const candidateViewerItems = useMemo(() => detail && activeVariant
    ? buildViewerItems(detail, lookTitle(activeVariant), candidates) : [], [detail, activeVariant, lookTitle, candidates])

  const ownViewerItems = useMemo<readonly MediaViewerItem[]>(
    () => (detail && activeVariant && imageResolution
      ? buildViewerItems(detail, lookTitle(activeVariant), imageResolution.own)
      : []),
    [activeVariant, detail, imageResolution, lookTitle],
  )

  const inheritedViewerItems = useMemo<readonly MediaViewerItem[]>(
    () => (detail && imageResolution
      ? imageResolution.inherited.map(({ image, fromVariant }) => ({
          mediaId: image.mediaId,
          kind: 'image' as const,
          title: image.caption?.trim() || `${detail.name} · ${lookTitle(fromVariant)}`,
        }))
      : []),
    [detail, imageResolution, lookTitle],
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
    setTitleInput('')
    setParentVariantId(activeVariant?.id ?? asset.defaultVariantId)
  }, [activeVariant?.id, asset.defaultVariantId, saveVariantMutation])

  const openEditVariant = useCallback((variant: AssetVariant): void => {
    saveVariantMutation.reset()
    setVariantForm({ kind: 'edit', variant })
    setTitleInput(variant.title)
    setParentVariantId(variant.inheritsFromVariantId ?? '')
  }, [saveVariantMutation])

  const closeVariantForm = useCallback((): void => {
    setVariantForm(null)
  }, [])

  const normalizedTitle = titleInput.normalize('NFKC').trim()
  const duplicateTitle = orderedVariants.some(item =>
    (variantForm?.kind !== 'edit' || item.id !== variantForm.variant.id)
    && item.title.normalize('NFKC').trim().toLowerCase() === normalizedTitle.toLowerCase())
  const canSubmitVariant = variantForm !== null && normalizedTitle.length > 0 && !duplicateTitle
    && !saveVariantMutation.isPending

  const handleVariantSubmit = useCallback((event: SubmitEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (!detail || !variantForm || !canSubmitVariant) return
    const variantInput: VariantInput = variantForm.kind === 'create'
      ? {
          stateKey: uuidv7(),
          title: normalizedTitle,
          ...(parentVariantId ? { inheritsFromVariantId: parentVariantId } : {}),
        }
      : {
          stateKey: variantForm.variant.stateKey,
          title: normalizedTitle,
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
  }, [canSubmitVariant, detail, normalizedTitle, parentVariantId, saveVariantMutation, variantForm])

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

  const producer = detail && activeVariant && links?.imageProducer(activeVariant.id, detail.imageNodes)
  const [draftPolicy, setDraftPolicy] = useState<{ variantId: VariantId; value: ImageResultPolicy }>()
  const savedPolicy = detail?.imageNodes?.find(item => item.nodeId === producer && item.variantId === activeVariant?.id)?.resultPolicy
  const policy = savedPolicy ?? (draftPolicy && draftPolicy.variantId === activeVariant?.id ? draftPolicy.value : 'primary')

  const handleGenerateOrLocateOnCanvas = useCallback((resultPolicy: ImageResultPolicy): void => {
    if (!detail) return
    if (!activeCanvasId) {
      setCanvasNotice({ status: 'no-canvas' })
      return
    }
    setCanvasNotice(null)
    openNodeMutation.mutate({
      canvasId: activeCanvasId,
      resultPolicy,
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

  const changePolicy = useCallback((value: ImageResultPolicy) => {
    if (!activeVariant) return
    if (producer) handleGenerateOrLocateOnCanvas(value)
    else setDraftPolicy({ variantId: activeVariant.id, value })
  }, [activeVariant, handleGenerateOrLocateOnCanvas, producer])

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
          aria-label={image.caption?.trim() || `${t('galleryOpenViewer')} ${index + 1}`}
          className={css.galleryThumbButton}
          onClick={() => {
            handleOpenViewer(image.candidateReason ? candidateViewerItems : ownViewerItems, index)
          }}
          type="button"
        >
          {!thumbFailed ? (
            <img
              alt={image.caption?.trim() || `${detail.name} ${lookTitle(activeVariant)}`}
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

        {image.caption && <p className={css.galleryCaption} title={image.caption}>{image.caption}</p>}

        {image.candidateReason === 'selection_changed' && <p className={css.fieldHint}>{t('selectionChanged')}</p>}
        <ImageStatus image={image} t={t} />
        <div className={image.candidateReason || image.outdatedReasons?.length ? css.variantItemActions : css.galleryCardActions}>
          {!image.isPrimary ? (
            <button
              className={css.cardActionButton}
              disabled={updateImageMutation.isPending || removeImageMutation.isPending || !actions.updateImage}
              onClick={() => { handleSetPrimary(image) }}
              type="button"
            >
              {t(image.candidateReason ? 'adoptCandidate' : 'gallerySetPrimary')}
            </button>
          ) : null}
          <button
            className={css.dangerGhostButton}
            data-testid={`hua-gallery-remove-${image.refKey}`}
            disabled={removeImageMutation.isPending || updateImageMutation.isPending || !actions.removeImage}
            onClick={() => { handleRemoveImage(image) }}
            type="button"
          >
            {t(image.candidateReason ? 'dismissCandidate' : 'galleryRemove')}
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
    lookTitle,
    candidateViewerItems,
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
            aria-label={image.caption?.trim() || `${t('galleryOpenViewer')} ${index + 1}`}
            className={css.galleryThumbButton}
            onClick={() => {
              handleOpenViewer(inheritedViewerItems, index)
            }}
            type="button"
          >
            {!thumbFailed ? (
              <img
                alt={image.caption?.trim() || `${detail.name} ${lookTitle(fromVariant)}`}
                className={css.galleryThumbImage}
                loading="lazy"
                onError={() => { markThumbFailed(image.id) }}
                src={thumbUrl}
              />
            ) : (
              <span className={css.galleryThumbFallback}>{t('galleryThumbError')}</span>
            )}
            <span className={css.inheritedPill}>
              {t('galleryInheritedBadge', { title: lookTitle(fromVariant) })}
            </span>
          </button>
          <ImageStatus image={image} t={t} />
        </div>
      )
    },
    [detail, failedThumbIds, handleOpenViewer, inheritedViewerItems, markThumbFailed, lookTitle, t],
  )

  const displayAsset = detail ?? asset
  const closeMenu = useCallback(() => { setMenuOpen(false) }, [])
  const toggleMenu = useCallback(() => { setMenuOpen(open => !open) }, [])
  const selectAction = useCallback((id: string) => {
    setMenuOpen(false)
    if (id === 'edit') onEditAsset(displayAsset)
    if (id === 'copy') void handleCopyRef(displayRef)
    if (id === 'delete') onDeleteAsset(displayAsset)
  }, [displayAsset, displayRef, handleCopyRef, onDeleteAsset, onEditAsset])

  function editField(field: 'name' | 'description') {
    saveAsset.reset()
    setEditing(field)
  }
  function fieldEditor(field: 'name' | 'description') {
    const input = {
      name: field, defaultValue: displayAsset[field] ?? '', autoFocus: true,
      'aria-label': t(field === 'name' ? 'fieldName' : 'fieldDescription'),
      className: css.textInput, disabled: saveAsset.isPending,
    }
    return <form className={css.field} onKeyDown={event => {
      if (event.key === 'Escape') {
        event.preventDefault()
        if (!saveAsset.isPending) setEditing(undefined)
      }
    }} onSubmit={event => {
      event.preventDefault()
      const raw = new FormData(event.currentTarget).get(field)
      if (typeof raw !== 'string') return
      const value = raw.trim()
      if (saveAsset.isPending || (field === 'name' && !value)) return
      saveAsset.mutate({ scope: displayAsset.scope, input: {
        id: asset.id, type: asset.type, name: field === 'name' ? value : displayAsset.name,
        ...(field === 'description' && { description: value || null }),
      } }, { onSuccess: () => { setEditing(undefined) } })
    }}>
      {field === 'name' ? <input {...input} required pattern=".*\S.*" /> : <textarea {...input} rows={3} />}
      {saveAsset.error && <span role="alert" className={css.errorText}>{t(mapAssetErrorKey(saveAsset.error))}</span>}
      <div className={css.dialogFooter}>
        <button className={css.secondaryButton} type="button" disabled={saveAsset.isPending}
          onClick={() => { setEditing(undefined) }}>{t('cancel')}</button>
        <button className={css.primaryButton} type="submit" disabled={saveAsset.isPending}>{t('save')}</button>
      </div>
    </form>
  }

  return (
    <aside
      aria-label={t('detailHeading')}
      className={css.detailPanel}
      data-testid="hua-asset-detail-panel"
    >
      <div className={css.detailHeader}>
        <div className={css.detailHeaderTop}>
          {closeDrawer && <ToolbarButton className={css.detailIcon} label={t('drawerBack')} onClick={onClose}>
            <IconChevronLeftOutlineRegular size={16} />
          </ToolbarButton>}
          {editing === 'name' ? fieldEditor('name') :
            <h2 className={css.detailHeading}>
              <button type="button" className={css.detailName} title={displayAsset.name} disabled={!!editing}
                onClick={() => { editField('name') }}>{displayAsset.name}</button>
            </h2>}
          <Menu portal autoFocus open={menuOpen} onClose={closeMenu}
            anchor={<ToolbarButton className={css.detailIcon} label={t('more')} aria-haspopup="menu" aria-expanded={menuOpen}
              onClick={toggleMenu}><IconEllipsisOutlineRegular size={16} /></ToolbarButton>}
            items={[
              { id: 'edit', label: t('edit'), disabled: !!editing },
              { id: 'copy', label: t('copyRef') },
              { id: 'delete', label: t('delete'), disabled: !!editing },
            ]}
            onSelect={selectAction} />
          <CloseButton label={t(closeDrawer ? 'drawerClose' : 'closeDetail')} onClick={closeDrawer ?? onClose} />
        </div>
        {copyFeedback?.key === displayRef && <span role="status" className={css.fieldHint}>
          {t(copyFeedback.status === 'copied' ? 'copiedRef' : 'copyFailed')}
        </span>}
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
            {/* Image gallery section */}
            {activeVariant && imageResolution ? (
              <section className={css.detailSection} data-testid="hua-asset-gallery-section">
                <div className={css.sectionHeader}>
                  <div className={css.sectionTitleGroup}>
                    <h3 className={css.sectionTitle}>{t('galleryTitle')}</h3>
                    <span className={css.fieldHint}>{t('galleryUploadHint')}</span>
                  </div>
                  <AssetImageUpload key={detail.id} actions={actions} detail={detail} variantId={activeVariant.id} t={t} />
                </div>

                {removeImageMutation.error || updateImageMutation.error ? (
                  <p className={css.errorText} role="alert">
                    {t(mapAssetErrorKey(removeImageMutation.error ?? updateImageMutation.error))}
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

                {candidates.length > 0 && (
                  <div className={css.inheritedGallery}>
                    <h4 className={css.inheritedTitle}>{t('candidates')}</h4>
                    <VirtualizedGalleryGrid
                      estimatedRowHeight={OWN_GALLERY_ROW_HEIGHT}
                      items={candidates}
                      key={`candidates-${activeVariant.id}`}
                      renderItem={renderOwnGalleryItem}
                      testId="hua-asset-candidates"
                    />
                  </div>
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
            <div className={css.canvasActionBar}>
              <div className={css.field}>
                <span className={css.fieldHint}>{t('resultPolicy')}</span>
                <Select<ImageResultPolicy>
                  aria-label={t('resultPolicy')}
                  disabled={!activeVariant || !actions.openImageNode || openNodeMutation.isPending}
                  value={policy}
                  options={[
                    { value: 'primary', label: t('primaryResult') },
                    { value: 'additional', label: t('additionalResult') },
                    { value: 'candidate', label: t('candidateResult') },
                  ]}
                  onChange={changePolicy}
                />
              </div>
              <button
                className={css.primaryButton}
                data-testid="hua-asset-generate-canvas-btn"
                disabled={!actions.openImageNode || openNodeMutation.isPending}
                onClick={() => { handleGenerateOrLocateOnCanvas(policy) }}
                type="button"
              >
                {openNodeMutation.isPending ? t('generatingOnCanvas') : t(producer ? 'viewImageNode' : 'generateReference')}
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
            <section className={css.detailSection}>
              <h3 className={css.sectionTitle}>{t('fieldDescription')}</h3>
              {editing === 'description' ? fieldEditor('description') :
                <button type="button" className={css.detailDescription} disabled={!!editing}
                  onClick={() => { editField('description') }}>{displayAsset.description || t('noDescription')}</button>}
            </section>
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
                    {duplicateTitle && <p className={css.errorText} role="alert">{t('variantCreateConflict')}</p>}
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
                          {lookTitle(candidate)}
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
                  const ref = isDefault ? displayRef : labels.get(variant.refKey) ?? `${displayRef} · ${variant.title}`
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
                        onClick={() => { setSelectedVariantId(variant.id); setCanvasNotice(null) }}
                        type="button"
                      >
                        <div className={css.variantItemHeader}>
                          <span className={css.variantItemTitle}>{lookTitle(variant)}</span>
                          <span className={css.variantCountBadge}>
                            {t('variantImageCount', { count })}
                          </span>
                        </div>
                        {parentVariant ? (
                          <span className={css.variantInheritsText}>
                            {t('variantInheritsLabel', { title: lookTitle(parentVariant) })}
                          </span>
                        ) : null}
                      </button>

                      <div className={css.lookActions}>
                        <button
                          aria-label={t('variantCopyRef', { refKey: ref })}
                          className={css.copyButton}
                          data-testid={`hua-variant-copy-${variant.stateKey}`}
                          onClick={() => { void handleCopyRef(ref) }}
                          type="button"
                        >
                          {copyFeedback?.key === ref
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
                          {lookTitle(step)}
                        </span>
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}
            </section>

            {links && <section className={css.detailSection} data-testid="hua-asset-uses">
              <h3 className={css.sectionTitle}>{t('usedByShots')}</h3>
              {uses.length === 0 && <p className={css.fieldHint}>{t('unused')}</p>}
              {uses.map((node, index) => <button key={node.id} type="button" className={css.shot}
                onClick={() => { actions.navigateCanvas?.({ canvasId: links.canvasId, nodeId: node.id }) }}>
                {index + 1}. {node.title}
              </button>)}
            </section>}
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
                  <AudioPlayer t={t} title={`${asset.name} · ${index + 1}`} src={ASSET_MEDIA_ROUTE_PREFIX + '/' + mediaId} />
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
          </>
        )}
      </div>
    </aside>
  )
}
