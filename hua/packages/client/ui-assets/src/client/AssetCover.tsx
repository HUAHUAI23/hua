/** Story asset cards keep their thumbnail and the detail view on the same query. */
import { AssetImageUpload } from './AssetImageUpload.tsx'
import { assetUses } from './asset-uses.ts'
import type { CanvasAssetLinks } from '@hua/ui-layout/client'
import { useEffect, useState } from 'react'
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
export function AssetCover({ actions, asset, links, canvasId, open, reference, t }: PropsLocale<'huaAssets'> & {
  actions: StoryAssetsActions
  asset: AssetView
  links: CanvasAssetLinks | undefined
  canvasId: CanvasId | null
  open: (id: AssetId) => void
  reference: (asset: AssetView) => void
}) {
  const generate = useOpenAssetImageNodeMutation(actions)
  const { data, isError, refetch } = useStoryAssetDetailQuery(actions, asset.id)
  const [hover, setHover] = useState(false)
  const uses = assetUses(links, data)
  useEffect(() => {
    if (!hover || !links) return
    links.highlight(assetUses(links, data).map(node => node.id))
    return () => { links.highlight([]) }
  }, [hover, links, data])
  const [broken, setBroken] = useState<string>()
  const cover = data && (resolveVariantImages(data, data.defaultVariantId).own[0]
    ?? data.images.find(image => image.isPrimary) ?? data.images[0])
  const available = cover && broken !== cover.mediaId
  const target = links?.target
  return <li className={css.coverCard} onMouseEnter={() => { setHover(true) }} onMouseLeave={() => { setHover(false) }}
    data-used={uses.length > 0 || undefined} data-testid={'hua-asset-card-' + asset.refKey}>
    <button type="button" className={css.coverOpen} onClick={() => { setHover(false); open(asset.id) }} draggable={!!available}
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
        {uses.length > 0 && <span className={css.inUse}>{t('inUse')}</span>}
      </span>
      <span className={css.coverCaption}>
        <strong title={asset.name}>{asset.name}</strong>
        <span>{t(assetTypeLocaleKey(asset.type))}</span>
      </span>
    </button>
    {data && <AssetImageUpload detail={data} variantId={data.defaultVariantId} actions={actions} compact t={t} />}
    {isError ? <button type="button" className={css.reference} onClick={() => { void refetch() }}>{t('retry')}</button>
      : data && !available && canvasId && <button type="button" className={css.reference}
        disabled={!actions.openImageNode || generate.isPending}
        onClick={() => { generate.mutate({
          canvasId, assetId: asset.id,
          resultPolicy: data.imageNodes?.find(node => node.nodeId === links?.imageProducer(data.defaultVariantId, data.images))?.resultPolicy ?? 'primary',
        }) }}>
          {t(links?.imageProducer(data.defaultVariantId, data.images) ? 'viewImageNode' : 'generateReference')}
        </button>}
    {generate.isError && <span role="alert">{t('openImageNodeError')}</span>}
    {available && (target
      ? <button type="button" className={css.reference}
        onClick={() => { links.attach(target, cover.mediaId, asset.name) }}>{t('useReference')}</button>
      : <button type="button" className={css.reference} onClick={() => { reference(asset) }}>{t('referenceAsset')}</button>)}
  </li>
}
