import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import { en, zh, type MediaLocaleKey } from './locales.ts'
import { clampIndex, type MediaViewerOpenRequest, type MediaViewerService } from './media-url.ts'
import { MediaViewerOverlay, type MediaOverlayStore, type MediaViewerState } from './MediaViewer.tsx'

export { ImageViewer, type ImageViewerProps } from './ImageViewer.tsx'
export { VideoPlayer, type VideoPlayerProps } from './VideoPlayer.tsx'
export {
  MediaViewer,
  MediaViewerOverlay,
  type MediaOverlayStore,
  type MediaViewerOverlayProps,
  type MediaViewerProps,
  type MediaViewerState,
} from './MediaViewer.tsx'
export { MediaThumbnail, type MediaThumbnailProps } from './MediaThumbnail.tsx'
export { en, zh, type MediaLocaleKey } from './locales.ts'
export {
  clampIndex,
  clampZoom,
  DEFAULT_THUMB_REV,
  formatBytes,
  formatTime,
  MAX_ZOOM,
  MEDIA_ROUTE_PREFIX,
  mediaOriginalUrl,
  mediaThumbUrl,
  MIN_ZOOM,
  resolveOriginalUrl,
  resolveThumbUrl,
  ZOOM_STEP,
  type MediaViewerItem,
  type MediaViewerOpenRequest,
  type MediaViewerService,
  type MediaViewerSource,
} from './media-url.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    huaMedia: MediaViewerService
  }
  interface Events {
    /**
     * Open the frame-wide media viewer overlay from a canvas thumbnail or conversation card.
     * @mode emit
     * @param request - Items to display, starting index, and originating surface.
     */
    'hua/media/open'(request: MediaViewerOpenRequest): void
    /**
     * Close the frame-wide media viewer overlay if open.
     * @mode emit
     */
    'hua/media/close'(): void
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    huaMedia: MediaLocaleKey
  }
}

/** Required Cordis services for the `@hua/ui-media` client plugin. */
export const inject = ['slots', 'locale']

/**
 * Register the `huaMedia` locale dictionary, `ctx.huaMedia` service, and `shell.overlay` viewer slot.
 * @param ctx - Cordis client context.
 */
export function apply(ctx: Context): void {
  let current: MediaViewerState | null = null
  const listeners = new Set<(state: MediaViewerState | null) => void>()

  const notify = (next: MediaViewerState | null) => {
    current = next
    for (const listener of listeners) listener(next)
  }

  const open = (request: MediaViewerOpenRequest) => {
    const items = [...request.items]
    notify({
      items,
      index: clampIndex(request.index, items.length),
      ...(request.source !== undefined && { source: request.source }),
    })
  }

  const close = () => {
    if (current !== null) notify(null)
  }

  const store: MediaOverlayStore = {
    getState: () => current,
    subscribe: listener => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    setIndex: index => {
      if (!current) return
      notify({ ...current, index: clampIndex(index, current.items.length) })
    },
    close,
  }

  const service: MediaViewerService = {
    open,
    close,
    isOpen: () => current !== null,
  }

  ctx.provide('huaMedia', service)
  ctx.effect(() => ctx.locale.register('huaMedia', { en, zh }), 'hua-ui-media: locales')
  ctx.on('hua/media/open', open)
  ctx.on('hua/media/close', close)
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'hua.media.viewer',
    order: 60,
    locale: 'huaMedia',
    inject: () => ({ store }),
  }, MediaViewerOverlay))
}
