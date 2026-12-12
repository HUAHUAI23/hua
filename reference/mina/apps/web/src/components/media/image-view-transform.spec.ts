import { expect, test } from 'bun:test'
import { constrainImageTransform, fitImageTransform, zoomImageAt } from './image-view-transform'

const viewport = { width: 1000, height: 800 }
const image = { width: 1600, height: 900 }

test('zoom preserves the cursor position on the image', () => {
  const next = zoomImageAt(fitImageTransform, 2, { x: 100, y: 50 }, viewport, image)
  expect(next).toEqual({ scale: 2, x: -100, y: -50 })
  expect((100 - next.x) / next.scale).toBe(100)
  expect((50 - next.y) / next.scale).toBe(50)
})

test('panning uses the contained image dimensions rather than its letterbox', () => {
  expect(constrainImageTransform({ scale: 2, x: 9999, y: -9999 }, viewport, image)).toEqual({ scale: 2, x: 500, y: -162.5 })
  expect(constrainImageTransform({ scale: 1.25, x: 500, y: 500 }, viewport, image)).toEqual({ scale: 1.25, x: 125, y: 0 })
  expect(constrainImageTransform({ scale: 2, x: 9999, y: 9999 }, viewport, { width: 400, height: 1600 })).toEqual({ scale: 2, x: 0, y: 400 })
})

test('zoom limits reset pan at fit and keep unavailable images stable', () => {
  expect(zoomImageAt({ scale: 2, x: 200, y: 100 }, 0.1, { x: 50, y: 50 }, viewport, image)).toEqual(fitImageTransform)
  expect(zoomImageAt(fitImageTransform, 100, { x: 0, y: 0 }, viewport, image).scale).toBe(8)
  expect(zoomImageAt(fitImageTransform, 2, { x: 0, y: 0 }, viewport, { width: 0, height: 0 })).toEqual(fitImageTransform)
})
