// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { newMediaObjectId } from '@hua/ids'
import { afterEach, expect, it, vi } from 'vitest'
import { useMediaImport } from '../src/client/media-import.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

async function upload(sizes: [number, number][], defaultSize?: { w: number; h: number }) {
  const fetch = vi.fn()
  const files = sizes.map(([width, height], index) => {
    fetch.mockResolvedValueOnce(Response.json({
      mediaObjectId: newMediaObjectId(), kind: 'image', mimeType: 'image/png', width, height,
    }))
    return new File(['image'], `${index}.png`, { type: 'image/png' })
  })
  vi.stubGlobal('fetch', fetch)
  const positions: { x: number; y: number }[] = []
  const { result } = renderHook(() => useMediaImport('canvas', false, () => ({ x: 195, y: 195 }),
    async (media, position) => {
      expect(media.uploaded).toBe(true)
      positions.push(position)
      return true
    }, vi.fn(), defaultSize))
  await act(() => result.current.ingest(files))
  expect(result.current.state).toBe('idle')
  return positions
}

it('centers the first square upload and clears the ports and captions when wrapping after three cards', async () => {
  expect(await upload([[800, 800], [800, 800], [800, 800], [800, 800]])).toEqual([
    { x: 0, y: 0 }, { x: 630, y: 0 }, { x: 1260, y: 0 }, { x: 0, y: 454 },
  ])
})

it('uses the registered width and the tallest upload in each mixed row', async () => {
  expect(await upload([
    [800, 400], [400, 800], [800, 400],
    [400, 400], [800, 400], [800, 400],
    [400, 800],
  ], { w: 400, h: 300 })).toEqual([
    { x: -5, y: 95 }, { x: 635, y: 95 }, { x: 1275, y: 95 },
    { x: -5, y: 959 }, { x: 635, y: 959 }, { x: 1275, y: 959 },
    { x: -5, y: 1423 },
  ])
})
