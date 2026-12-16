import { expect, it, vi, afterEach } from 'vitest'
import { imageService, models } from './images.client.ts'
import { newCanvasId, newGenTaskId, newMediaObjectId } from '@hua/ids'
import { PreviewHost } from '../src/client/preview-host.ts'

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

it('deduplicates runs and keeps the last successful output after failure', async () => {
  vi.useFakeTimers()
  const canvasId = newCanvasId()
  const images = imageService()
  const taskId = newGenTaskId()
  const media = newMediaObjectId()
  images.run.mockResolvedValueOnce({ id: taskId, status: 'submitting', mediaIds: [] })
  images.read.mockResolvedValueOnce({ id: taskId, status: 'downloading', mediaIds: [] })
    .mockResolvedValueOnce({ id: taskId, status: 'succeeded', mediaIds: [media] })
  const host = new PreviewHost(canvasId, vi.fn(), models, images)
  const id = host.add('image_generation', 'Image')
  const value = host.nodes[0]?.data.value
  if (value?.nodeType !== 'image_generation') throw new Error('Missing node')
  host.save(id, { ...value, prompt: 'Sea', params: { quality: 'bad' } })
  await host.run(id, 'invalid')
  expect(host.nodes[0]?.data.status).toBeUndefined()
  expect(images.run).not.toHaveBeenCalled()
  host.save(id, { ...value, prompt: 'Sea' })
  const first = host.run(id, 'one')
  await host.run(id, 'busy')
  await vi.runAllTimersAsync()
  await first
  const success = host.nodes[0]?.data.value
  expect(host.nodes[0]?.data.status).toBe('succeeded')
  expect(images.run).toHaveBeenCalledWith({ canvasId, nodeId: id, model: value.model, prompt: 'Sea', key: 'one' })
  expect(images.read).toHaveBeenCalledWith({ canvasId, nodeId: id, taskId })
  expect(success).toMatchObject({ mediaView: { versions: [{ taskId, mediaIds: [media] }] } })
  expect(host.url(media)).toBe('/hua/media/' + media)
  await host.run(id, 'one')
  expect(host.nodes[0]?.data.value).toBe(success)
  expect(images.run).toHaveBeenCalledTimes(1)
  images.run.mockResolvedValueOnce({ id: newGenTaskId(), status: 'failed', mediaIds: [] })
  const second = host.run(id, 'two')
  await vi.runAllTimersAsync()
  await second
  expect(host.nodes[0]?.data.status).toBe('failed')
  expect(host.nodes[0]?.data.value).toBe(success)
  host.dispose()
  expect(host.urls.size).toBe(0)
})

it('rejects unsupported uploads and releases cancelled imports without changing text', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ close: vi.fn() }))
  const host = new PreviewHost(newCanvasId(), vi.fn(), models, imageService())
  host.add('text', 'Text')
  const text = host.nodes[0]
  const id = host.add('local_upload', 'Upload')
  const controller = new AbortController()
  await expect(host.upload(id, new File([], 'bad'), controller.signal)).rejects.toThrow('format')
  const file = new File(['image'], 'test.png', { type: 'image/png' })
  const pending = host.upload(id, file, controller.signal)
  controller.abort()
  const rejected = expect(pending).rejects.toThrow()
  await vi.runAllTimersAsync()
  await rejected
  expect(host.urls.size).toBe(0)
  const retry = host.upload(id, file, new AbortController().signal)
  await vi.runAllTimersAsync()
  await retry
  expect(host.urls.size).toBe(1)
  const original = host.nodes[1]?.data.value
  if (original?.nodeType !== 'local_upload' || !original.media) throw new Error('Missing upload')
  const oldId = original.media.mediaObjectId
  await expect(host.upload(id, file, controller.signal)).rejects.toThrow()
  expect(host.url(oldId)).toBeDefined()
  const replacement = host.upload(id, file, new AbortController().signal)
  await vi.runAllTimersAsync()
  await replacement
  expect(host.urls.has(oldId)).toBe(false)
  expect(host.urls.size).toBe(1)
  host.save(id, { nodeType: 'local_upload', title: original.title })
  expect(host.urls.size).toBe(0)
  expect(host.nodes[0]).toBe(text)
  host.dispose()
})

it('stops polling when the preview closes without changing the persistent task', async () => {
  vi.useFakeTimers()
  const images = imageService()
  images.run.mockResolvedValueOnce({ id: newGenTaskId(), status: 'running', mediaIds: [] })
  const publish = vi.fn()
  const host = new PreviewHost(newCanvasId(), publish, models, images)
  const id = host.add('image_generation', 'Image')
  const value = host.nodes[0]?.data.value
  if (value?.nodeType !== 'image_generation') throw new Error('Missing node')
  host.save(id, { ...value, prompt: 'Sea' })
  const pending = host.run(id, 'one')
  await vi.advanceTimersByTimeAsync(0)
  expect(host.nodes[0]?.data.status).toBe('running')
  host.dispose()
  publish.mockClear()
  await vi.runAllTimersAsync()
  await pending
  expect(images.read).not.toHaveBeenCalled()
  expect(publish).not.toHaveBeenCalled()
})
