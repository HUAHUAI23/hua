import { VideoPoster } from '@hua/ui-kit/client'
import { useCallback, useState } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  resolveOriginalUrl, resolveThumbUrl,
  type MediaViewerItem,
  type MediaViewerOpenRequest,
  type MediaViewerSource,
} from './media-url.ts'
import css from './media.module.css'

/** Props for {@link MediaThumbnail}. */
export interface MediaThumbnailProps {
  /** Media item represented by this thumbnail. */
  readonly item: MediaViewerItem
  /** Optional sibling items opened together for Left/Right navigation. */
  readonly items?: readonly MediaViewerItem[]
  /** Index of this item within `items` (defaults to `0`). */
  readonly index?: number
  /** Originating surface (`canvas` thumbnail or `card` in conversation). */
  readonly source: MediaViewerSource
  /** Localized string lookup bound to `huaMedia`. */
  readonly t: PropsLocale<'huaMedia'>['t']
  /** Callback invoked when the user activates the thumbnail to open the full viewer. */
  readonly onOpen: (request: MediaViewerOpenRequest) => void
  /** Optional extra CSS class name. */
  readonly className?: string
}

/**
 * Clickable thumbnail for canvas nodes and conversation cards that loads `?v=thumb&rev=1` and opens the viewer on click.
 * @param props - Thumbnail item, navigation context, source, locale helper, and open handler.
 * @returns Rendered interactive thumbnail button.
 */
export function MediaThumbnail({
  item,
  items,
  index = 0,
  source,
  t,
  onOpen,
  className,
}: MediaThumbnailProps) {
  const thumbUrl = resolveThumbUrl(item)
  const videoThumb = item.kind === 'video' && thumbUrl
  const [failed, setFailed] = useState(!thumbUrl)
  const [attempt, setAttempt] = useState(0)

  const handleOpen = useCallback(() => {
    onOpen({
      items: items && items.length > 0 ? items : [item],
      index: items && items.length > 0 ? index : 0,
      source,
    })
  }, [index, item, items, onOpen, source])

  const alt = item.title?.trim() || t('untitled')

  return (
    <button
      type="button"
      className={className ? `${css.thumbnailButton} ${className}` : css.thumbnailButton}
      aria-label={item.title?.trim() || t('openMedia')}
      data-source={source}
      onClick={handleOpen}
    >
      {videoThumb && <VideoPoster className={css.thumbnailImage} src={videoThumb} original={resolveOriginalUrl(item)} alt={alt} />}
      {!videoThumb && (!failed && thumbUrl ? (
        <img
          key={attempt}
          className={css.thumbnailImage}
          src={thumbUrl}
          alt={alt}
          loading="lazy"
          onError={() => { setFailed(true) }}
        />
      ) : (
        <span className={css.thumbnailFallback} role="alert">
          <span>{t('thumbError')}</span>
          {thumbUrl && (
            <span
              role="button"
              tabIndex={0}
              className={css.button}
              onClick={event => {
                event.stopPropagation()
                setFailed(false)
                setAttempt(count => count + 1)
              }}
              onKeyDown={event => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  event.stopPropagation()
                  setFailed(false)
                  setAttempt(count => count + 1)
                }
              }}
            >
              {t('retry')}
            </span>
          )}
        </span>
      ))}
      {item.kind === 'video' && (
        <span className={css.thumbnailBadge}>{t('videoBadge')}</span>
      )}
    </button>
  )
}
