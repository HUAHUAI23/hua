/** Story asset cards keep their thumbnail and the detail view on the same query. */
import { useState } from 'react'
import type { AssetId, AssetView } from '@hua/story-assets/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { CanvasId } from '@hua/ids'
import { useOpenAssetImageNodeMutation, useStoryAssetDetailQuery, type StoryAssetsActions } from './queries.ts'
import { assetMediaThumbUrl, assetTypeLocaleKey, resolveVariantImages } from './ref-preview.ts'
import css from './assets.module.css'

/**
 * Prefer the default state's main image, then a populated alternate state.
 * @param props - Asset summary, detail query and drawer commands.
 * @returns A card with separate detail and composer actions.
 */
export function AssetCover({ actions, asset, canvasId, open, reference, t }: PropsLocale<'huaAssets'> & {
  actions: StoryAssetsActions
  asset: AssetView
  canvasId: CanvasId | null
  open: (id: AssetId) => void
  reference: (asset: AssetView) => void
}) {
  const generate = useOpenAssetImageNodeMutation(actions)
  const { data, isError, refetch } = useStoryAssetDetailQuery(actions, asset.id)
  const [broken, setBroken] = useState<string>()
  const cover = data && (resolveVariantImages(data, data.defaultVariantId).own[0]
    ?? data.images.find(image => image.isPrimary) ?? data.images[0])
  const available = cover && broken !== cover.mediaId
  return <li className={css.coverCard} data-testid={'hua-asset-card-' + asset.refKey}>
    <button type="button" className={css.coverOpen} onClick={() => { open(asset.id) }} draggable={!!available}
      onDragStart={event => {
        if (!available) return
        event.dataTransfer.effectAllowed = 'copy'
        event.dataTransfer.setData('application/x-hua-story-image', JSON.stringify({ mediaObjectId: cover.mediaId, name: asset.name }))
      }}>
      <span className={css.coverImage}>
        {available
          ? <img src={assetMediaThumbUrl(cover.mediaId)} loading="lazy" alt="" draggable={false}
              onError={() => { setBroken(cover.mediaId) }} />
          : <span aria-hidden="true" className={css.initial}>{Array.from(asset.name)[0]}</span>}
      </span>
      <span className={css.coverCaption}>
        <strong title={asset.name}>{asset.name}</strong>
        <span>{t(assetTypeLocaleKey(asset.type))}</span>
      </span>
    </button>
    {isError ? <button type="button" className={css.reference} onClick={() => { void refetch() }}>{t('retry')}</button>
      : data && !cover && canvasId && <button type="button" className={css.reference}
        disabled={!actions.openImageNode || generate.isPending}
        onClick={() => { generate.mutate({ canvasId, assetId: asset.id }) }}>{t('generateReference')}</button>}
    {generate.isError && <span role="alert">{t('openImageNodeError')}</span>}
    <button type="button" className={css.reference} onClick={() => { reference(asset) }}>{t('referenceAsset')}</button>
  </li>
}
