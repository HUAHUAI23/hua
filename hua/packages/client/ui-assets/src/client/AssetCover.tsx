/** Story asset cards keep their thumbnail and the detail view on the same query. */
import { useState } from 'react'
import type { AssetId, AssetView } from '@hua/story-assets/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { IconLayersOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useStoryAssetDetailQuery, type StoryAssetsActions } from './queries.ts'
import { assetMediaThumbUrl, assetTypeLocaleKey, resolveVariantImages } from './ref-preview.ts'
import css from './assets.module.css'

/**
 * Prefer the default state's main image, then a populated alternate state.
 * @param props - Asset summary, detail query and drawer commands.
 * @returns A card with separate detail and composer actions.
 */
export function AssetCover({ actions, asset, open, reference, t }: PropsLocale<'huaAssets'> & {
  actions: StoryAssetsActions
  asset: AssetView
  open: (id: AssetId) => void
  reference: (asset: AssetView) => void
}) {
  const { data } = useStoryAssetDetailQuery(actions, asset.id)
  const [broken, setBroken] = useState<string>()
  const cover = data && (resolveVariantImages(data, data.defaultVariantId).own[0]
    ?? data.images.find(image => image.isPrimary) ?? data.images[0])
  return <li className={css.coverCard} data-testid={'hua-asset-card-' + asset.refKey}>
    <button type="button" className={css.coverOpen} onClick={() => { open(asset.id) }} draggable={!!cover}
      onDragStart={event => {
        if (!cover) return
        event.dataTransfer.effectAllowed = 'copy'
        event.dataTransfer.setData('application/x-hua-story-image', JSON.stringify({ mediaObjectId: cover.mediaId, name: asset.name }))
      }}>
      <span className={css.coverImage}>
        {cover && broken !== cover.mediaId
          ? <img src={assetMediaThumbUrl(cover.mediaId)} loading="lazy" alt="" draggable={false}
              onError={() => { setBroken(cover.mediaId) }} />
          : <IconLayersOutlineRegular size={24} />}
      </span>
      <span className={css.coverCaption}>
        <strong title={asset.name}>{asset.name}</strong>
        <span>{t(assetTypeLocaleKey(asset.type))}</span>
      </span>
    </button>
    <button type="button" className={css.reference} onClick={() => { reference(asset) }}>{t('referenceAsset')}</button>
  </li>
}
