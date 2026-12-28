import { useAssetNames, type NameActions } from './asset-names.ts'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AssetType } from '@hua/story-assets/types'
import type { MediaViewerOpenRequest } from '@hua/ui-media/client'
import { useEffect, useRef, useState } from 'react'
import type { CardAssetSnapshot, CardAssetTarget } from '../types.ts'
import type { CanvasCardsLocaleKey } from './locales.ts'
import type { AssetChangedPresentation } from './router.ts'
import css from './cards.module.css'

/** Story-asset card actions injected by the client plugin. */
export interface AssetCardActions extends NameActions {
  getAsset(target: CardAssetTarget): Promise<CardAssetSnapshot | null>
  locateAsset(target: CardAssetTarget): Promise<boolean>
  onReset(refresh: () => void): () => void
  openMedia?(request: MediaViewerOpenRequest): boolean
}

interface AssetChangedCardProps {
  readonly sessionId?: CardAssetTarget['sessionId']
  readonly meta: AssetChangedPresentation
  readonly callId: string
  readonly t: PropsLocale<'huaCards'>['t']
  readonly actions: AssetCardActions
}

/** Locale keys shared by saved assets and proposed changes. */
export const ASSET_TYPE_KEYS: Readonly<Record<AssetType, CanvasCardsLocaleKey>> = {
  character: 'assetCharacter',
  scene: 'assetScene',
  prop: 'assetProp',
}

/**
 * Render a story-asset change card for hua.asset.changed.v1 with thumbnail summary and asset-board locate action.
 * @param props - validated presentation metadata, call ID, locale helper, and Host actions.
 * @returns Versioned story-asset card element.
 */
export function AssetChangedCard({ meta, callId, t, actions, sessionId }: AssetChangedCardProps) {
  const targetRef = meta.action === 'attach_image' ? meta.assetRef : meta.ref
  const requestedMediaId = meta.mediaId
  const [snapshot, setSnapshot] = useState<CardAssetSnapshot | null | undefined>(undefined)
  const [unavailable, setUnavailable] = useState(false)
  const [locating, setLocating] = useState(false)
  const [thumbFailed, setThumbFailed] = useState(false)
  const [thumbRetry, setThumbRetry] = useState(0)
  const generation = useRef(0)

  useEffect(() => {
    let active = true
    const refresh = () => {
      const current = ++generation.current
      void actions.getAsset({
        ...(sessionId && { sessionId }),
        ref: targetRef,
        ...(requestedMediaId === undefined ? {} : { mediaId: requestedMediaId }),
      }).then(result => {
        if (!active || generation.current !== current) return
        setSnapshot(result)
        setUnavailable(result === null)
        if (result?.media) setThumbFailed(false)
      }).catch(() => {
        // Keep recorded metadata visible when Host lookup is temporarily offline.
      })
    }
    const unsubscribe = actions.onReset(refresh)
    refresh()
    return () => {
      active = false
      generation.current++
      unsubscribe()
    }
  }, [actions, requestedMediaId, targetRef, sessionId])

  const locate = async () => {
    setLocating(true)
    setUnavailable(false)
    try {
      const ok = await actions.locateAsset({
        ...(sessionId && { sessionId }),
        ref: targetRef,
        ...(requestedMediaId === undefined ? {} : { mediaId: requestedMediaId }),
      })
      setUnavailable(!ok)
    } catch {
      setUnavailable(true)
    } finally {
      setLocating(false)
    }
  }

  const names = useAssetNames(actions, snapshot?.scope)
  const displayName = names.labels.get(targetRef.replace(/^@/, '')) ?? snapshot?.name ?? meta.name ?? ''
  const displayType = snapshot?.type ?? meta.type
  const displayRef = snapshot?.ref ?? targetRef
  const media = snapshot?.media
  const thumbSrc = media
    ? (thumbRetry > 0 ? `${media.thumbUrl}${media.thumbUrl.includes('?') ? '&' : '?'}retry=${thumbRetry}` : media.thumbUrl)
    : undefined

  return (
    <section
      className={css.card}
      data-call-id={callId}
      data-card-kind="asset-changed"
      data-asset-ref={displayRef}
    >
      <header>
        <strong>{t(meta.action === 'upsert' ? 'assetSaved' : 'assetImageAttached')}</strong>
        <small title={callId}>{t('agent')}</small>
      </header>
      <div className={css.entityRow}>
        <div className={css.entitySummary}>
          {media && !thumbFailed && thumbSrc ? (
            <button
              type="button"
              className={css.thumbButton}
              aria-label={t('openViewer')}
              onClick={() => {
                actions.openMedia?.({
                  items: [{
                    mediaId: media.id,
                    src: media.fullUrl,
                    thumbSrc: media.thumbUrl,
                    kind: 'image',
                    title: displayName,
                  }],
                  index: 0,
                  source: 'card',
                })
              }}
            >
              <img
                className={css.assetThumb}
                src={thumbSrc}
                alt={displayName}
                onError={() => { setThumbFailed(true) }}
              />
            </button>
          ) : media && thumbFailed ? (
            <div className={css.thumbFallback}>
              <span>{t('thumbUnavailable')}</span>
              <code className={css.mediaId}>{media.id}</code>
              <button
                type="button"
                onClick={() => {
                  setThumbFailed(false)
                  setThumbRetry(count => count + 1)
                }}
              >
                {t('retryThumb')}
              </button>
            </div>
          ) : null}
          <div className={css.entityInfo}>
            <span className={css.entityTitle}>{displayName}</span>
            <span className={css.entityMeta}>
              {displayType && <span>{t(ASSET_TYPE_KEYS[displayType])}</span>}
              {displayName && <code className={css.refBadge}>@{displayName}</code>}
              {meta.action === 'attach_image' && (
                <span>{t('assetImageSummary').replace('{ref}', meta.ref)}</span>
              )}
            </span>
          </div>
        </div>
        <button type="button" disabled={locating} onClick={() => { void locate() }}>
          {t(locating ? 'locating' : 'openAssetBoard')}
        </button>
      </div>
      {unavailable && <p role="status">{t('assetUnavailable')}</p>}
    </section>
  )
}
