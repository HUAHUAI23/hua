// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { newMediaObjectId } from '@hua/ids'
import * as uiMedia from '../src/client/index.ts'
import {
  clampIndex,
  clampZoom,
  en,
  formatBytes,
  formatTime,
  ImageViewer,
  mediaOriginalUrl,
  MediaThumbnail,
  mediaThumbUrl,
  MediaViewer,
  resolveOriginalUrl,
  resolveThumbUrl,
  VideoPlayer,
  zh,
  type MediaViewerItem,
} from '../src/client/index.ts'

afterEach(cleanup)

function createTranslator(language: 'en' | 'zh' = 'en') {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const locale = new LocaleRuntime(ctx)
  ctx.effect(() => locale.register('huaMedia', { en, zh }), 'test: media viewer dictionaries')
  locale.setLocale(language)
  return locale.bind('huaMedia')
}

function OverlayRoot({ renderSlot }: PropsRenderSlots<'shell.overlay'>) {
  return <div data-testid="overlay-root">{renderSlot('shell.overlay', {})}</div>
}

describe('media-url helpers', () => {
  it('builds same-origin original and thumbnail routes and formats metadata', () => {
    const id = newMediaObjectId()
    expect(mediaOriginalUrl(id)).toBe(`/hua/media/${id}`)
    expect(mediaThumbUrl(id)).toBe(`/hua/media/${id}?v=thumb&rev=1`)
    expect(resolveOriginalUrl({ mediaId: id, kind: 'image' })).toBe(`/hua/media/${id}`)
    expect(resolveThumbUrl({ mediaId: id, kind: 'image' })).toBe(`/hua/media/${id}?v=thumb&rev=1`)
    expect(resolveOriginalUrl({ kind: 'image', src: 'blob:local-1' })).toBe('blob:local-1')
    expect(resolveThumbUrl({ kind: 'video', posterSrc: '/poster.webp' })).toBe('/poster.webp')
    expect(resolveOriginalUrl({ kind: 'image' })).toBe('')
    expect(resolveThumbUrl({ kind: 'image' })).toBe('')
    expect(clampIndex(5, 2)).toBe(1)
    expect(clampIndex(-2, 2)).toBe(0)
    expect(clampIndex(undefined, 2)).toBe(0)
    expect(clampIndex(1, 0)).toBe(0)
    expect(clampZoom(10)).toBe(5)
    expect(clampZoom(0.01)).toBe(0.25)
    expect(clampZoom(Number.NaN)).toBe(1)
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(2048)).toBe('2.0 KB')
    expect(formatBytes(2.5 * 1024 * 1024)).toBe('2.5 MB')
    expect(formatBytes(-1)).toBeUndefined()
    expect(formatTime(0)).toBe('0:00')
    expect(formatTime(95)).toBe('1:35')
    expect(formatTime(3665)).toBe('1:01:05')
  })
})

describe('ImageViewer', () => {
  it('loads original image on demand, supports zoom/pan/reset and displays metadata', () => {
    const t = createTranslator('en')
    const id = newMediaObjectId()
    const item: MediaViewerItem = {
      mediaId: id,
      kind: 'image',
      title: 'Forest sunrise',
      mime: 'image/png',
      bytes: 2_516_582,
    }
    const view = render(<ImageViewer item={item} t={t} />)

    expect(view.getByText(en.loadingImage)).toBeTruthy()
    const img = view.getByAltText('Forest sunrise') as HTMLImageElement
    expect(img.getAttribute('src')).toBe(`/hua/media/${id}`)

    Object.defineProperty(img, 'naturalWidth', { configurable: true, value: 1920 })
    Object.defineProperty(img, 'naturalHeight', { configurable: true, value: 1080 })
    fireEvent.load(img)

    expect(view.queryByText(en.loadingImage)).toBeNull()
    expect(view.getByTestId('hua-media-meta').textContent).toContain('1920 × 1080')
    expect(view.getByTestId('hua-media-meta').textContent).toContain('image/png')
    expect(view.getByTestId('hua-media-meta').textContent).toContain('2.4 MB')
    expect(view.getByTestId('hua-media-zoom').textContent).toBe('100%')

    fireEvent.click(view.getByRole('button', { name: en.zoomIn }))
    expect(view.getByTestId('hua-media-zoom').textContent).toBe('125%')

    const viewport = view.getByTestId('hua-media-image-viewport')
    fireEvent.wheel(viewport, { deltaY: -100 })
    expect(view.getByTestId('hua-media-zoom').textContent).toBe('150%')

    fireEvent.pointerDown(viewport, { button: 0, pointerId: 1, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(viewport, { pointerId: 1, clientX: 140, clientY: 125 })
    fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 140, clientY: 125 })
    expect(img.style.transform).toBe('translate3d(40px, 25px, 0) scale(1.5)')

    const resetButton = view.getByRole('button', { name: en.zoomReset })
    expect(resetButton.hasAttribute('disabled')).toBe(false)
    fireEvent.click(resetButton)
    expect(view.getByTestId('hua-media-zoom').textContent).toBe('100%')
    expect(img.style.transform).toBe('translate3d(0px, 0px, 0) scale(1)')
    expect(resetButton.hasAttribute('disabled')).toBe(true)
  })

  it('shows error state on image failure and retries cleanly', () => {
    const t = createTranslator('en')
    const id = newMediaObjectId()
    const view = render(<ImageViewer item={{ mediaId: id, kind: 'image', title: 'Shot 1' }} t={t} />)

    fireEvent.error(view.getByAltText('Shot 1'))
    expect(view.getByRole('alert').textContent).toContain(en.loadError)

    fireEvent.click(view.getByRole('button', { name: en.retry }))
    const retried = view.getByAltText('Shot 1')
    expect(retried.getAttribute('src')).toBe(`/hua/media/${id}?retry=1`)

    fireEvent.load(retried)
    expect(view.queryByRole('alert')).toBeNull()
    expect(view.queryByText(en.loadingImage)).toBeNull()
  })

  it('shows error state without retry when image URL is missing', () => {
    const t = createTranslator('zh')
    const view = render(<ImageViewer item={{ kind: 'image' }} t={t} />)
    expect(view.getByRole('alert').textContent).toContain(zh.loadError)
    expect(view.queryByRole('button', { name: zh.retry })).toBeNull()
  })
})

describe('VideoPlayer', () => {
  it('renders Range-backed <video> with play/pause, seek progress, mute/volume, and retry', () => {
    const t = createTranslator('en')
    const id = newMediaObjectId()
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve())
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    const loadSpy = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
    onTestFinished(() => {
      playSpy.mockRestore()
      pauseSpy.mockRestore()
      loadSpy.mockRestore()
    })

    const view = render(
      <VideoPlayer
        item={{
          mediaId: id,
          kind: 'video',
          title: 'Scene 2 clip',
          mime: 'video/mp4',
          bytes: 5_242_880,
          posterSrc: `/hua/media/${id}?v=thumb&rev=1`,
        }}
        t={t}
      />,
    )

    expect(view.getByText(en.loadingVideo)).toBeTruthy()
    const video = view.getByLabelText('Scene 2 clip') as HTMLVideoElement
    expect(video.getAttribute('src')).toBe(`/hua/media/${id}`)
    expect(video.getAttribute('preload')).toBe('metadata')
    expect(video.getAttribute('poster')).toBe(`/hua/media/${id}?v=thumb&rev=1`)

    Object.defineProperty(video, 'duration', { configurable: true, value: 90 })
    Object.defineProperty(video, 'videoWidth', { configurable: true, value: 1280 })
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: 720 })
    fireEvent.loadedMetadata(video)

    expect(view.queryByText(en.loadingVideo)).toBeNull()
    expect(view.getByTestId('hua-media-meta').textContent).toContain('1280 × 720')
    expect(view.getByTestId('hua-media-meta').textContent).toContain('video/mp4')
    expect(view.getByTestId('hua-media-time').textContent).toBe('0:00 / 1:30')

    // Play / pause
    Object.defineProperty(video, 'paused', { configurable: true, value: true })
    fireEvent.click(view.getByRole('button', { name: en.play }))
    expect(playSpy).toHaveBeenCalledTimes(1)
    expect(view.getByRole('button', { name: en.pause })).toBeTruthy()

    Object.defineProperty(video, 'paused', { configurable: true, value: false })
    fireEvent.click(view.getByRole('button', { name: en.pause }))
    expect(pauseSpy).toHaveBeenCalledTimes(1)
    expect(view.getByRole('button', { name: en.play })).toBeTruthy()

    // Range seek
    const seek = view.getByRole('slider', { name: en.seek }) as HTMLInputElement
    fireEvent.change(seek, { target: { value: '45' } })
    expect(video.currentTime).toBe(45)
    expect(view.getByTestId('hua-media-time').textContent).toBe('0:45 / 1:30')

    // Mute and volume
    fireEvent.click(view.getByRole('button', { name: en.mute }))
    expect(video.muted).toBe(true)
    expect(view.getByRole('button', { name: en.unmute })).toBeTruthy()

    const volume = view.getByRole('slider', { name: en.volume }) as HTMLInputElement
    fireEvent.change(volume, { target: { value: '0.6' } })
    expect(video.volume).toBe(0.6)
    expect(video.muted).toBe(false)

    // Buffering and error retry
    fireEvent.waiting(video)
    expect(view.getByText(en.bufferingVideo)).toBeTruthy()

    fireEvent.error(video)
    expect(view.getByRole('alert').textContent).toContain(en.videoError)

    fireEvent.click(view.getByRole('button', { name: en.retry }))
    const retriedVideo = view.getByLabelText('Scene 2 clip') as HTMLVideoElement
    expect(retriedVideo.getAttribute('src')).toBe(`/hua/media/${id}?retry=1`)
    fireEvent.loadedMetadata(retriedVideo)
    expect(view.queryByRole('alert')).toBeNull()
  })
})

describe('MediaViewer, MediaThumbnail, and shell.overlay plugin', () => {
  it('opens viewer from canvas thumbnail and conversation card clicks, switches with Left/Right, and closes on Esc', async () => {
    const runtime = await SlotTestRuntime.create()
    onTestFinished(() => runtime.dispose())
    const { ctx } = runtime
    const locale = new LocaleRuntime(ctx)
    locale.setLocale('en')
    ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)
    await runtime.root.declare({ 'shell.overlay': { kind: 'list', scope: 'root' } }, OverlayRoot)
    await runtime.mount(uiMedia)

    const imageId = newMediaObjectId()
    const videoId = newMediaObjectId()
    const items: MediaViewerItem[] = [
      { mediaId: imageId, kind: 'image', title: 'Storyboard frame 1', mime: 'image/webp' },
      { mediaId: videoId, kind: 'video', title: 'Storyboard clip 2', mime: 'video/mp4', durationMs: 12_000 },
    ]

    const overlayView = runtime.renderRoot()
    expect(overlayView.queryByTestId('hua-media-viewer')).toBeNull()
    expect(ctx.huaMedia.isOpen()).toBe(false)

    // Canvas thumbnail click opens viewer via hua/media/open
    const t = locale.bind('huaMedia')
    const canvasThumb = render(
      <MediaThumbnail
        item={items[0]!}
        items={items}
        index={0}
        source="canvas"
        t={t}
        onOpen={request => { ctx.emit('hua/media/open', request) }}
      />,
    )
    const thumbImg = canvasThumb.getByAltText('Storyboard frame 1')
    expect(thumbImg.getAttribute('src')).toBe(`/hua/media/${imageId}?v=thumb&rev=1`)

    await act(async () => {
      fireEvent.click(canvasThumb.getByRole('button', { name: 'Storyboard frame 1' }))
    })

    expect(ctx.huaMedia.isOpen()).toBe(true)
    const viewer = overlayView.getByTestId('hua-media-viewer')
    expect(viewer.getAttribute('data-source')).toBe('canvas')
    expect(within(viewer).getByTestId('hua-media-counter').textContent).toBe('1 / 2')
    expect(within(viewer).getByAltText('Storyboard frame 1').getAttribute('src')).toBe(`/hua/media/${imageId}`)

    // ArrowRight switches to video item
    await act(async () => {
      fireEvent.keyDown(window, { key: 'ArrowRight' })
    })
    expect(within(viewer).getByTestId('hua-media-counter').textContent).toBe('2 / 2')
    expect(within(viewer).getByLabelText('Storyboard clip 2').getAttribute('src')).toBe(`/hua/media/${videoId}`)

    // ArrowLeft returns to image item
    await act(async () => {
      fireEvent.keyDown(window, { key: 'ArrowLeft' })
    })
    expect(within(viewer).getByTestId('hua-media-counter').textContent).toBe('1 / 2')

    // Escape closes viewer
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Escape' })
    })
    expect(ctx.huaMedia.isOpen()).toBe(false)
    expect(overlayView.queryByTestId('hua-media-viewer')).toBeNull()

    // Conversation card thumbnail click opens viewer on the video item directly
    const cardThumb = render(
      <MediaThumbnail
        item={items[1]!}
        items={items}
        index={1}
        source="card"
        t={t}
        onOpen={request => { ctx.emit('hua/media/open', request) }}
      />,
    )
    expect(cardThumb.getByText(en.videoBadge)).toBeTruthy()
    await act(async () => {
      fireEvent.click(cardThumb.getByRole('button', { name: 'Storyboard clip 2' }))
    })
    expect(overlayView.getByTestId('hua-media-viewer').getAttribute('data-source')).toBe('card')
    expect(overlayView.getByTestId('hua-media-counter').textContent).toBe('2 / 2')

    // Close via hua/media/close event
    await act(async () => {
      ctx.emit('hua/media/close')
    })
    expect(overlayView.queryByTestId('hua-media-viewer')).toBeNull()
  })

  it('supports thumbnail error retry without opening the viewer and renders empty state in zh', () => {
    const t = createTranslator('zh')
    const id = newMediaObjectId()
    const onOpen = vi.fn()
    const thumb = render(
      <MediaThumbnail
        item={{ mediaId: id, kind: 'image', title: '分镜图' }}
        source="canvas"
        t={t}
        onOpen={onOpen}
      />,
    )

    fireEvent.error(thumb.getByAltText('分镜图'))
    expect(thumb.getByText(zh.thumbError)).toBeTruthy()
    fireEvent.click(thumb.getByRole('button', { name: zh.retry }))
    expect(onOpen).not.toHaveBeenCalled()
    expect(thumb.getByAltText('分镜图').getAttribute('src')).toBe(`/hua/media/${id}?v=thumb&rev=1&retry=1`)

    const onClose = vi.fn()
    const emptyViewer = render(
      <MediaViewer
        items={[]}
        index={0}
        t={t}
        onIndexChange={() => {}}
        onClose={onClose}
      />,
    )
    expect(emptyViewer.getByRole('status').textContent).toBe(zh.empty)
    fireEvent.click(emptyViewer.getByRole('button', { name: zh.close }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
