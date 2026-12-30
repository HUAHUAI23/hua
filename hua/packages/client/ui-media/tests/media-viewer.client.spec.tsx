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

  it('fits portrait pixels, anchors the wheel and follows resizing only in fit mode', () => {
    let resize: (height: number) => void = () => { throw new Error('Missing viewport') }
    vi.stubGlobal('ResizeObserver', class {
      constructor(update: (entries: { contentRect: { width: number; height: number } }[]) => void) {
        resize = height => { update([{ contentRect: { width: 1200, height } }]) }
      }
      observe() {}
      disconnect() {}
    })
    onTestFinished(() => { vi.unstubAllGlobals() })
    const view = render(<ImageViewer item={{ mediaId: newMediaObjectId(), kind: 'image' }} t={createTranslator('en')} />)
    const img = view.getByRole('img')
    Object.defineProperties(img, { naturalWidth: { value: 1776 }, naturalHeight: { value: 2368 } })
    fireEvent.load(img)
    act(() => { resize(592) })
    const label = view.getByTestId('hua-media-zoom')
    expect(label.textContent).toBe('25%')
    const viewport = view.getByTestId('hua-media-image-viewport')
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 1200, 600))
    fireEvent.wheel(viewport, { deltaY: -1, clientX: 710, clientY: 300 })
    expect(img.style.transform).toBe('translate3d(-100px, 20px, 0) scale(0.5)')
    fireEvent.click(view.getByRole('button', { name: en.actualSize }))
    act(() => { resize(296) })
    expect(label.textContent).toBe('100%')
    fireEvent.click(view.getByRole('button', { name: en.zoomReset }))
    expect(img.style.transform).toBe('translate3d(0px, 0px, 0) scale(0.125)')
  })

  it('shows error state on image failure and retries with the same route-valid original URL', () => {
    const t = createTranslator('en')
    const id = newMediaObjectId()
    const view = render(<ImageViewer item={{ mediaId: id, kind: 'image', title: 'Shot 1' }} t={t} />)

    const initial = view.getByAltText('Shot 1')
    expect(initial.getAttribute('src')).toBe(`/hua/media/${id}`)

    fireEvent.error(initial)
    expect(view.getByRole('alert').textContent).toContain(en.loadError)

    fireEvent.click(view.getByRole('button', { name: en.retry }))
    const retried = view.getByAltText('Shot 1')
    expect(retried).not.toBe(initial)
    const retriedSrc = retried.getAttribute('src')!
    expect(retriedSrc).toBe(`/hua/media/${id}`)
    expect(new URL(retriedSrc, 'http://127.0.0.1').searchParams.size).toBe(0)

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
    expect(retriedVideo).not.toBe(video)
    const retriedVideoSrc = retriedVideo.getAttribute('src')!
    expect(retriedVideoSrc).toBe(`/hua/media/${id}`)
    expect(new URL(retriedVideoSrc, 'http://127.0.0.1').searchParams.size).toBe(0)
    fireEvent.loadedMetadata(retriedVideo)
    expect(view.queryByRole('alert')).toBeNull()
    expect(view.queryByText(en.loadingVideo)).toBeNull()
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

    const initialThumb = thumb.getByAltText('分镜图')
    fireEvent.error(initialThumb)
    expect(thumb.getByText(zh.thumbError)).toBeTruthy()
    fireEvent.click(thumb.getByRole('button', { name: zh.retry }))
    expect(onOpen).not.toHaveBeenCalled()
    const retriedThumb = thumb.getByAltText('分镜图')
    expect(retriedThumb).not.toBe(initialThumb)
    const retriedThumbSrc = retriedThumb.getAttribute('src')!
    expect(retriedThumbSrc).toBe(`/hua/media/${id}?v=thumb&rev=1`)
    const thumbParams = new URL(retriedThumbSrc, 'http://127.0.0.1').searchParams
    expect(thumbParams.get('v')).toBe('thumb')
    expect(thumbParams.get('rev')).toBe('1')
    expect(thumbParams.size).toBe(2)
    fireEvent.load(retriedThumb)
    expect(thumb.queryByText(zh.thumbError)).toBeNull()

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

  it('keeps ArrowLeft/ArrowRight on focused video sliders while allowing navigation from other viewer areas', () => {
    const t = createTranslator('en')
    const imageId = newMediaObjectId()
    const videoId = newMediaObjectId()
    const onIndexChange = vi.fn()
    const onClose = vi.fn()
    const items: MediaViewerItem[] = [
      { mediaId: imageId, kind: 'image', title: 'Frame 1' },
      { mediaId: videoId, kind: 'video', title: 'Clip 2', durationMs: 60_000 },
      { mediaId: newMediaObjectId(), kind: 'image', title: 'Frame 3' },
    ]
    const view = render(
      <MediaViewer
        items={items}
        index={1}
        source="canvas"
        t={t}
        onIndexChange={onIndexChange}
        onClose={onClose}
      />,
    )

    const video = view.getByLabelText('Clip 2') as HTMLVideoElement
    Object.defineProperty(video, 'duration', { configurable: true, value: 60 })
    fireEvent.loadedMetadata(video)

    const seek = view.getByRole('slider', { name: en.seek }) as HTMLInputElement
    seek.focus()
    const seekLeft = new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })
    seek.dispatchEvent(seekLeft)
    expect(seekLeft.defaultPrevented).toBe(false)
    expect(onIndexChange).not.toHaveBeenCalled()

    const seekRight = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })
    seek.dispatchEvent(seekRight)
    expect(seekRight.defaultPrevented).toBe(false)
    expect(onIndexChange).not.toHaveBeenCalled()

    const volume = view.getByRole('slider', { name: en.volume }) as HTMLInputElement
    volume.focus()
    const volumeLeft = new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })
    volume.dispatchEvent(volumeLeft)
    expect(volumeLeft.defaultPrevented).toBe(false)
    expect(onIndexChange).not.toHaveBeenCalled()

    // Focus moved to non-slider viewer control: ArrowLeft/ArrowRight switch media
    const closeButton = view.getByRole('button', { name: en.close })
    closeButton.focus()
    const viewerLeft = new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })
    closeButton.dispatchEvent(viewerLeft)
    expect(viewerLeft.defaultPrevented).toBe(true)
    expect(onIndexChange).toHaveBeenCalledWith(0)

    const viewerRight = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })
    closeButton.dispatchEvent(viewerRight)
    expect(viewerRight.defaultPrevented).toBe(true)
    expect(onIndexChange).toHaveBeenCalledWith(2)

    // Escape still closes even when a slider has focus
    seek.focus()
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    seek.dispatchEvent(esc)
    expect(esc.defaultPrevented).toBe(true)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('shows the Crop button only for ready canvas images with onCrop and closes the viewer before opening crop', () => {
    const t = createTranslator('zh')
    const imageId = newMediaObjectId()
    const events: string[] = []
    const onClose = vi.fn(() => { events.push('close') })
    const onAnnotate = vi.fn(() => { events.push('annotate') })
    const onCrop = vi.fn(() => { events.push('crop') })

    const view = render(
      <MediaViewer
        items={[
          { mediaId: imageId, kind: 'image', title: '镜头 1', onCrop, onAnnotate },
          { mediaId: newMediaObjectId(), kind: 'image', title: '对话卡片图' },
        ]}
        index={0}
        source="canvas"
        t={t}
        onIndexChange={() => {}}
        onClose={onClose}
      />,
    )

    const cropBtn = view.getByTestId('hua-media-crop') as HTMLButtonElement
    expect(cropBtn.textContent).toBe('裁切')
    expect(cropBtn.disabled).toBe(true)
    const annotate = view.getByRole('button', { name: '标注' }) as HTMLButtonElement
    expect(annotate.disabled).toBe(true)

    const img = view.getByAltText('镜头 1') as HTMLImageElement
    Object.defineProperty(img, 'naturalWidth', { configurable: true, value: 800 })
    Object.defineProperty(img, 'naturalHeight', { configurable: true, value: 600 })
    fireEvent.load(img)
    expect(cropBtn.disabled).toBe(false)

    fireEvent.click(cropBtn)
    expect(events).toEqual(['close', 'crop'])
    fireEvent.click(annotate)
    expect(events.slice(2)).toEqual(['close', 'annotate'])

    // Items without onCrop (such as conversation card previews) omit the Crop button.
    view.rerender(
      <MediaViewer
        items={[
          { mediaId: imageId, kind: 'image', title: '镜头 1', onCrop, onAnnotate },
          { mediaId: newMediaObjectId(), kind: 'image', title: '对话卡片图' },
        ]}
        index={1}
        source="card"
        t={t}
        onIndexChange={() => {}}
        onClose={onClose}
      />,
    )
    expect(view.queryByTestId('hua-media-crop')).toBeNull()
    expect(view.queryByTestId('hua-media-annotate')).toBeNull()
  })
})
