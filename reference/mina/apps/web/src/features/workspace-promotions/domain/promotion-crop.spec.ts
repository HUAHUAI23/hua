import { describe, expect, test } from 'bun:test'

import { clampCrop, initialCrop, panCrop, zoomCrop, zoomOf } from './promotion-crop'

const expectNear = (actual: number, expected: number, tolerance = 0.000001) => {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tolerance)
}

describe('workspace promotion crop', () => {
  const image = { width: 1600, height: 900 }

  test('starts centered at the 4:3 campaign frame and stays inside the source', () => {
    const crop = initialCrop(image)
    expectNear(crop.width / crop.height, 4 / 3)
    expect(crop.x).toBeGreaterThan(0)
    expect(crop.x + crop.width).toBeLessThanOrEqual(image.width)
    expect(crop.y + crop.height).toBeLessThanOrEqual(image.height)
  })

  test('zoom and pan preserve the frame ratio and bounds', () => {
    const zoomed = zoomCrop(image, initialCrop(image), 2)
    const moved = panCrop(image, zoomed, 80, -30, 400)
    expectNear(zoomOf(image, zoomed), 2)
    expectNear(moved.width / moved.height, 4 / 3)
    expect(clampCrop(image, moved)).toEqual(moved)
  })
})
