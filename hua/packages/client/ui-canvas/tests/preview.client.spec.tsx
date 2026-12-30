// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { ModelKeySchema } from '@hua/contracts'
import { newCanvasId, newGenTaskId, newMediaObjectId, newNodeId } from '@hua/ids'
import * as uiMedia from '@hua/ui-media/client'
import type { MediaOverlayStore } from '@hua/ui-media/client'
import { defaultMediaUrlFor } from '../src/client/node-registry.ts'
import { VideoGenerationCard } from '../src/client/video-node.tsx'
import { imageService } from './images.client.ts'
import type { Images } from '../src/client/preview-host.ts'
import { Preview } from '../src/client/preview.tsx'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

async function waitForPreviewSuccess() {
  // React Flow can render the node one commit after the inspector.
  await screen.findByText('succeeded', { selector: 'aside [role="status"]' })
  await screen.findByText('succeeded', { selector: 'article [role="status"]' })
}

function stubModalDialog() {
  const prototype = window.HTMLDialogElement.prototype
  const showModal = Object.getOwnPropertyDescriptor(prototype, 'showModal')
  const close = Object.getOwnPropertyDescriptor(prototype, 'close')
  Object.defineProperty(prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.open = true } })
  Object.defineProperty(prototype, 'close', { configurable: true, value(this: HTMLDialogElement) { this.open = false } })
  return () => {
    if (showModal) Object.defineProperty(prototype, 'showModal', showModal)
    else Reflect.deleteProperty(prototype, 'showModal')
    if (close) Object.defineProperty(prototype, 'close', close)
    else Reflect.deleteProperty(prototype, 'close')
  }
}

it('shows generated state and model settings, and closes uploaded media preview with Escape', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('createImageBitmap', async () => ({ close() {} }))
  const translate = (key: string): string => key
  const images = imageService()
  const result = render(<Preview images={images} canvasId={newCanvasId()} close={vi.fn()} t={translate} />)
  await screen.findByText('temporary')
  const inspector = result.container.querySelector('aside')
  if (!inspector) throw new Error('Inspector missing')
  const controls = within(inspector)
  const prompt = controls.getByRole('textbox', { name: 'prompt' })
  const run = controls.getByRole('button', { name: 'run' }) as HTMLButtonElement
  expect(run.disabled).toBe(true)
  fireEvent.click(controls.getByRole('button', { name: 'expandPrompt' }))
  const editor = within(screen.getByRole('dialog'))
  fireEvent.change(editor.getByRole('textbox'), { target: { value: 'Blue mountain coast' } })
  fireEvent.click(editor.getAllByRole('button', { name: 'close' }).at(-1)!)
  expect(prompt).toHaveProperty('value', 'Blue mountain coast')
  const quality = controls.getByRole('combobox', { name: 'quality' })
  expect((quality as HTMLSelectElement).value).toBe('medium')
  fireEvent.change(quality, { target: { value: 'high' } })
  fireEvent.click(run)
  await waitForPreviewSuccess()
  expect(images.run).toHaveBeenCalledWith(expect.objectContaining({ quality: 'high' }))
  expect(controls.getByRole('status').textContent).toBe('succeeded')

  const addButtons = screen.getAllByRole('button', { name: 'add' })
  const addButton = addButtons[addButtons.length - 1]
  if (!addButton) throw new Error('add button missing')
  fireEvent.click(addButton)
  await screen.findByLabelText('body')
  fireEvent.change(screen.getByLabelText('body'), { target: { value: 'Notes stay editable' } })
  await screen.findByText('Notes stay editable', { selector: 'article p' })
  expect(screen.getByLabelText<HTMLTextAreaElement>('body').value).toBe('Notes stay editable')

  const uploadButtons = screen.getAllByRole('button', { name: 'upload' })
  const uploadButton = uploadButtons[uploadButtons.length - 1]
  if (!uploadButton) throw new Error('upload button missing')
  fireEvent.click(uploadButton)
  await screen.findByLabelText('upload')
  const file = new File(['png fixture'], 'preview.png', { type: 'image/png' })
  fireEvent.change(screen.getByLabelText('upload'), { target: { files: [file] } })
  await screen.findByText('preview.png')
  const uploadInspector = result.container.querySelector('aside')
  if (!uploadInspector) throw new Error('upload inspector missing')
  const previewButton = within(uploadInspector).getByRole('button', { name: 'upload' })
  const restoreDialog = stubModalDialog()
  try {
    fireEvent.click(previewButton)
    const dialog = await screen.findByRole('dialog', { name: 'upload' })
    const closeButton = within(dialog).getByRole('button', { name: 'close' })
    await waitFor(() => { expect(document.activeElement).toBe(closeButton) })
    const forwardTab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    dialog.dispatchEvent(forwardTab)
    expect(forwardTab.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(closeButton)
    const backwardTab = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
    dialog.dispatchEvent(backwardTab)
    expect(backwardTab.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(closeButton)
    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    expect(document.activeElement).toBe(previewButton)
  } finally {
    cleanup()
    restoreDialog()
  }
})

it('retains drafts and generated versions when the locale function changes', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('createImageBitmap', async () => ({ close() {} }))
  const canvasId = newCanvasId()
  const firstTranslate = (key: string) => key
  const nextTranslate = (key: string) => `next-${key}`
  const images = imageService()
  const result = render(<Preview images={images} canvasId={canvasId} close={vi.fn()} t={firstTranslate} />)
  await screen.findByText('temporary')
  fireEvent.change(screen.getByRole('textbox', { name: 'prompt' }), { target: { value: 'A quiet harbor' } })
  fireEvent.click(screen.getByRole('button', { name: 'run' }))
  await waitForPreviewSuccess()

  fireEvent.click(screen.getByRole('button', { name: 'add' }))
  const text = await screen.findByLabelText('body')
  fireEvent.change(text, { target: { value: 'Keep this note and generated version' } })

  result.rerender(<Preview images={images} canvasId={canvasId} close={vi.fn()} t={nextTranslate} />)
  await screen.findByText('next-temporary')
  expect(screen.getByLabelText<HTMLTextAreaElement>('next-body').value).toBe('Keep this note and generated version')
  await screen.findByText('next-succeeded', { selector: 'article [role="status"]' })
  expect(screen.getByText((_, element) => element?.textContent === 'GPT image 1 · next-versions 1')).toBeTruthy()
})

it('loads thumbnails before click and opens original image/video in global @hua/ui-media viewer from real canvas nodes', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('en')
  ctx.provide('locale', locale)
  let overlayStore: MediaOverlayStore | undefined
  ctx.provide('slots', {
    inject: (_name: string, register: () => unknown) => register(),
    register: (options: { inject?: () => { store?: MediaOverlayStore } }) => {
      overlayStore = options.inject?.().store
      return () => {}
    },
  })
  uiMedia.apply(ctx)
  expect(overlayStore).toBeTruthy()

  const overlayView = render(
    <uiMedia.MediaViewerOverlay
      store={overlayStore!}
      t={locale.bind('huaMedia')}
    />,
  )
  expect(overlayView.queryByTestId('hua-media-viewer')).toBeNull()

  const openMedia = (request: uiMedia.MediaViewerOpenRequest) => {
    const media = ctx.get('huaMedia')
    if (media) {
      media.open(request)
      return true
    }
    return false
  }

  // 1. Real canvas image_generation node in Preview
  const imageId = newMediaObjectId()
  const taskId = newGenTaskId()
  const images = imageService()
  images.run.mockResolvedValueOnce({ id: taskId, status: 'succeeded', mediaIds: [imageId] })
  const translate = (key: string) => key
  const previewView = render(
    <Preview images={images} canvasId={newCanvasId()} close={vi.fn()} t={translate} onOpenMedia={openMedia} />,
  )
  await screen.findByText('temporary')
  const inspector = previewView.container.querySelector('aside')!
  fireEvent.change(within(inspector).getByRole('textbox', { name: 'prompt' }), { target: { value: 'Sunrise valley' } })
  fireEvent.click(within(inspector).getByRole('button', { name: 'run' }))
  await waitForPreviewSuccess()

  const nodeThumbBtn = previewView.getByLabelText('image', { selector: 'article button[aria-haspopup="dialog"]' })
  expect(previewView.container.querySelectorAll('img')).toHaveLength(2)
  for (const region of [inspector, nodeThumbBtn]) {
    expect(within(region).getByAltText('image').getAttribute('src')).toBe(`/hua/media/${imageId}?v=thumb&rev=1`)
  }
  expect(overlayView.queryByTestId('hua-media-viewer')).toBeNull()

  // Click canvas preview node thumbnail -> opens global viewer with original URL, no local dialog
  await act(async () => { fireEvent.click(nodeThumbBtn) })
  expect(previewView.container.querySelector('dialog')).toBeNull()
  const imageViewer = overlayView.getByTestId('hua-media-viewer')
  expect(imageViewer.getAttribute('data-source')).toBe('canvas')
  expect(within(imageViewer).getByAltText('image').getAttribute('src')).toBe(`/hua/media/${imageId}`)

  await act(async () => { fireEvent.keyDown(window, { key: 'Escape' }) })
  expect(overlayView.queryByTestId('hua-media-viewer')).toBeNull()
  previewView.unmount()

  // 2. Real canvas video_generation node (VideoGenerationCard)
  const videoId = newMediaObjectId()
  const videoNodeId = newNodeId()
  const videoView = render(
    <VideoGenerationCard
      id={videoNodeId}
      node={{
        id: videoNodeId,
        createdBy: 'person',
        frame: { position: { x: 0, y: 0 }, size: { width: 300, height: 268 } },
        data: {
          nodeType: 'video_generation',
          title: 'Harbor clip',
          prompt: 'Boats in morning mist',
          params: { duration: 6 },
          mediaSlots: {},
          mediaView: { versions: [{ taskId: newGenTaskId(), mediaIds: [videoId] }] },
        },
      }}
      selected={false}
      urlFor={defaultMediaUrlFor}
      t={translate}
      onOpenMedia={openMedia}
    />,
  )

  // Before click: only poster image is rendered, no <video> or original URL
  expect(videoView.container.querySelector('video')).toBeNull()
  const posterImg = videoView.getByAltText('Harbor clip')
  expect(posterImg.getAttribute('src')).toBe(`/hua/media/${videoId}?v=poster`)

  // Click video node poster -> opens global viewer with original video stream URL
  await act(async () => {
    fireEvent.click(videoView.getByRole('button', { name: 'Harbor clip' }))
  })
  const videoViewer = overlayView.getByTestId('hua-media-viewer')
  expect(videoViewer.getAttribute('data-source')).toBe('canvas')
  expect(within(videoViewer).getByLabelText('Harbor clip').getAttribute('src')).toBe(`/hua/media/${videoId}`)

  await act(async () => { fireEvent.keyDown(window, { key: 'Escape' }) })
  expect(overlayView.queryByTestId('hua-media-viewer')).toBeNull()

  vi.useFakeTimers()
  try {
    for (const delay of [1000, 3000, 10000, 0]) {
      fireEvent.error(videoView.getByAltText('Harbor clip'))
      act(() => { vi.advanceTimersByTime(delay) })
    }
    expect(videoView.container.querySelector('video')?.getAttribute('src')).toBe(`/hua/media/${videoId}`)
  } finally {
    vi.useRealTimers()
  }
  const fallbackOpenButton = videoView.getByRole('button', { name: 'Harbor clip' })
  await act(async () => {
    fireEvent.click(fallbackOpenButton)
  })
  const fallbackViewer = overlayView.getByTestId('hua-media-viewer')
  expect(fallbackViewer.getAttribute('data-source')).toBe('canvas')
  const fallbackVideo = within(fallbackViewer).getByLabelText('Harbor clip')
  expect(fallbackVideo.getAttribute('src')).toBe(`/hua/media/${videoId}`)
  expect(fallbackVideo.getAttribute('poster')).toBeNull()

  await act(async () => { fireEvent.keyDown(window, { key: 'Escape' }) })
  expect(overlayView.queryByTestId('hua-media-viewer')).toBeNull()
})

it('forwards dynamic image model parameters such as watermark and outputFormat in images.run', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  const translate = (key: string): string => key
  const taskId = newGenTaskId()
  const mediaId = newMediaObjectId()
  const run = vi.fn(async () => ({ id: taskId, status: 'succeeded' as const, mediaIds: [mediaId] }))
  const images: Images = {
    models: vi.fn<Images['models']>().mockResolvedValue([{
      key: ModelKeySchema.parse('image/volcengine/doubao-seedream-5-5-260328'),
      displayName: 'Seedream 5.5',
      fields: [{ key: 'size', options: ['2K', '3K'], initial: '2K' }],
      ui: {
        defaults: { size: '2K', watermark: false, outputFormat: 'png' },
        fields: [
          {
            key: 'size',
            label: 'Size',
            kind: 'select',
            section: 'basic',
            defaultValue: '2K',
            options: [
              { label: '2K', value: '2K' },
              { label: '3K', value: '3K' },
            ],
          },
          { key: 'watermark', label: 'Watermark', kind: 'boolean', section: 'advanced', defaultValue: false },
          {
            key: 'outputFormat',
            label: 'Output format',
            kind: 'select',
            section: 'advanced',
            defaultValue: 'png',
            options: [
              { label: 'PNG', value: 'png' },
              { label: 'JPEG', value: 'jpeg' },
            ],
          },
        ],
      },
    }]),
    run,
    read: vi.fn(async () => ({ id: taskId, status: 'succeeded' as const, mediaIds: [mediaId] })),
  }

  const result = render(<Preview images={images} canvasId={newCanvasId()} close={vi.fn()} t={translate} />)
  await screen.findByText('temporary')
  const inspector = result.container.querySelector('aside')
  if (!inspector) throw new Error('Inspector missing')
  const controls = within(inspector)

  fireEvent.change(controls.getByRole('textbox', { name: 'prompt' }), { target: { value: 'Ceramic vase in morning light' } })
  fireEvent.change(controls.getByRole('combobox', { name: 'size' }), { target: { value: '3K' } })
  fireEvent.click(controls.getByRole('checkbox', { name: 'Watermark' }))
  fireEvent.change(controls.getByRole('combobox', { name: 'Output format' }), { target: { value: 'jpeg' } })
  fireEvent.click(controls.getByRole('button', { name: 'run' }))

  await waitForPreviewSuccess()
  expect(run).toHaveBeenCalledWith(expect.objectContaining({
    size: '3K',
    params: {
      size: '3K',
      watermark: true,
      outputFormat: 'jpeg',
    },
  }))
})
