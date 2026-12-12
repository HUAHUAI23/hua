import { describe, expect, test } from 'bun:test'

import { clampCrop, imagePlacement, initialCrop, maxZoom, panCrop, zoomCrop, zoomOf } from './qr-crop'

const poster = { width: 1000, height: 1500 }

describe('cutting a code out of a poster', () => {
  test('starts on most of the width, centred, and always inside the image', () => {
    expect(initialCrop(poster)).toEqual({ size: 700, x: 150, y: 400 })
    // A wide image is limited by its height.
    expect(initialCrop({ width: 2000, height: 600 })).toEqual({ size: 600, x: 700, y: 0 })
  })

  test('never leaves the image and never cuts tighter than a scannable square', () => {
    expect(clampCrop(poster, { x: -50, y: 2000, size: 5000 })).toEqual({ size: 1000, x: 0, y: 500 })
    expect(clampCrop(poster, { x: 0, y: 0, size: 1 }).size).toBe(1000 / maxZoom(poster))
    expect(maxZoom({ width: 50, height: 80 })).toBe(1)
  })

  test('dragging moves the cut the other way, at the frame scale', () => {
    // A 700 px cut in a 350 px frame: one screen pixel is two image pixels.
    expect(panCrop(poster, { size: 700, x: 150, y: 400 }, 10, -20, 350)).toEqual({ size: 700, x: 130, y: 440 })
  })

  test('zooming keeps the centre where it was', () => {
    const crop = { size: 700, x: 150, y: 400 }
    const closer = zoomCrop(poster, crop, zoomOf(poster, crop) * 2)
    expect(closer).toEqual({ size: 350, x: 325, y: 575 })
    expect(Math.abs(zoomOf(poster, closer) - 1000 / 350) < 1e-9).toBe(true)
  })

  test('places the image so the cut fills the frame', () => {
    expect(imagePlacement(poster, { size: 500, x: 100, y: 200 }, 250, 10)).toEqual({ left: -40, top: -90, width: 500, height: 750 })
  })
})
