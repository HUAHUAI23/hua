// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import type { CanvasNode } from '@hua/contracts'
import { newCanvasId, newMediaObjectId, newNodeId } from '@hua/ids'
import { afterEach, expect, it, vi } from 'vitest'
import { ImageCollageDialog, useCollage } from '../src/client/image-collage.tsx'
import type { CanvasTranslate } from '../src/client/node-registry.ts'
import type { CanvasCollageInput, CanvasCollageResult } from '../src/types.ts'

afterEach(cleanup)

const t: CanvasTranslate = (key: string) => key
const settings = { layout: 'vertical', gap: 16, background: 'transparent', showNames: false } as const
const canvasId = newCanvasId()

function fixture() {
  const sources = [1, 2].map(() => ({ title: 'same.png', nodeId: newNodeId(), mediaId: newMediaObjectId() }))
  const target = { sources, skipped: 1, settings }
  const compose = vi.fn<(request: CanvasCollageInput) => Promise<CanvasCollageResult>>()
  const close = vi.fn()
  const mount = () => render(<ImageCollageDialog canvasId={canvasId} target={target} t={t}
    compose={compose} close={close} urlFor={id => id} />)
  return { compose, sources, close, mount }
}

it('shows the configured count or size limit without loading full images or allowing submission', async () => {
  const { compose, mount } = fixture()
  compose.mockResolvedValueOnce({ status: 'count', maxImages: 2 })
    .mockResolvedValueOnce({ status: 'size', maxEdge: 8192, maxPixels: 500, width: 100, height: 200 })
  mount()
  const submit = screen.getByRole('button', { name: 'collageCreate' })
  expect(await screen.findByText('collageCountLimit')).toBeTruthy()
  expect(screen.queryByRole('img')).toBeNull()
  expect(submit.hasAttribute('disabled')).toBe(true)
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '' } })
  expect(screen.getByText('collageInvalidGap')).toBeTruthy()
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '0' } })
  expect(await screen.findByText('collageSizeLimit')).toBeTruthy()
  expect(screen.getByTestId('collage-size').textContent).toBe('100 × 200 px')
  fireEvent.click(submit)
  expect(compose).toHaveBeenCalledTimes(2)
  expect(compose.mock.calls.every(([input]) => input.preview)).toBe(true)
})

it('ignores stale measurements and submits the captured versions once even on a double click', async () => {
  const { compose, mount, close, sources } = fixture()
  const old = Promise.withResolvers<CanvasCollageResult>()
  const saving = Promise.withResolvers<CanvasCollageResult>()
  compose.mockReturnValueOnce(old.promise).mockResolvedValueOnce({
    status: 'preview', plan: { width: 40, height: 20, tiles: [], captionHeight: 0 },
  }).mockReturnValueOnce(saving.promise)
  mount()
  await waitFor(() => { expect(compose).toHaveBeenCalledOnce() })
  fireEvent.click(screen.getByRole('button', { name: 'collageRow' }))
  await screen.findByText('40 × 20 px')
  await act(async () => { old.resolve({ status: 'count', maxImages: 2 }); await old.promise })
  const button = screen.getByRole('button', { name: 'collageCreate' })
  fireEvent.click(button)
  fireEvent.click(button)
  expect(compose).toHaveBeenCalledTimes(3)
  expect(compose.mock.calls[2]?.[0]).toEqual({
    canvasId, ...settings, layout: 'horizontal', nodeIds: sources.map(item => item.nodeId),
    sourceMediaIds: sources.map(item => item.mediaId),
  })
  await act(async () => {
    saving.resolve({ status: 'created', width: 40, height: 20, mediaId: newMediaObjectId(), nodeId: newNodeId(), seq: 1 })
    await saving.promise
  })
  expect(close).toHaveBeenCalledOnce()
})

it('watches source versions after selecting a saved collage and reuses the original order and settings', async () => {
  const nodes: CanvasNode[] = ['same.v2.JPEG', 'same.v2.webp', '拼图.png'].map(name => ({
    id: newNodeId(), frame: { position: { x: 0, y: 0 } }, createdBy: 'person',
    data: { nodeType: 'local_upload', title: 'same', media: { name, kind: 'image', mimeType: 'image/png', mediaObjectId: newMediaObjectId() } },
  }))
  const selected = nodes.slice(2).map(item => item.id)
  const nodeIds = nodes.slice(0, 2).reverse().map(item => item.id)
  const get = (id: string) => nodes.find(node => node.id === id)
  const lookup = vi.fn().mockResolvedValue({
    ...settings, nodeIds, sourceMediaIds: nodeIds.map(id => {
      const data = get(id)?.data
      return data?.nodeType === 'local_upload' && data.media?.mediaObjectId
    }),
  })
  const listeners = new Set<() => void>()
  const subscribe = (_id: string, listener: () => void) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }
  const { result } = renderHook(() => useCollage(canvasId, selected, get, subscribe, lookup, true))
  await waitFor(() => { expect(result.current.changed).toBe(false) })
  const mediaId = newMediaObjectId()
  act(() => {
    const data = nodes[0]?.data
    if (data?.nodeType === 'local_upload' && data.media) data.media = { ...data.media, mediaObjectId: mediaId }
    for (const listener of listeners) listener()
  })
  expect(result.current.changed).toBe(true)
  act(result.current.open)
  expect(result.current.target?.settings).toEqual(settings)
  expect(result.current.target?.sources.map(item => item.nodeId)).toEqual(nodeIds)
  expect(result.current.target?.sources.map(item => item.title)).toEqual(['same.v2', 'same.v2'])
  expect(result.current.target?.sources[1]?.mediaId).toBe(mediaId)
})
