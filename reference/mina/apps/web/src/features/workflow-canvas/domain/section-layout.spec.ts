import { describe, expect, test } from 'bun:test'

import { layoutSectionRows, SECTION_GAP_Y, SECTION_ROW_MAX_WIDTH } from './section-layout'

describe('layoutSectionRows', () => {
  test('wraps once a row would outgrow the section width', () => {
    const positions = layoutSectionRows(Array.from({ length: 6 }, () => ({ height: 292, width: 390 })))
    const rows = new Set(positions.map((position) => position.y))
    expect(rows.size).toBeGreaterThan(1)
    // Every row restarts at the same left padding.
    const left = Math.min(...positions.map((position) => position.x))
    for (const y of rows) {
      expect(positions.some((position) => position.y === y && position.x === left)).toBe(true)
    }
    const width = Math.max(...positions.map((position) => position.x)) - left
    expect(width).toBeLessThan(SECTION_ROW_MAX_WIDTH)
  })

  test('a row is as tall as its tallest item, and ragged widths still fit', () => {
    const positions = layoutSectionRows([
      { height: 388, width: 876 },
      { height: 292, width: 390 },
      { height: 388, width: 876 },
    ])
    expect(positions[0]?.y).toBe(positions[1]?.y)
    // The third would overflow the row, so it drops below the tallest.
    expect(positions[2]?.y).toBe(388 + SECTION_GAP_Y + (positions[0]?.y ?? 0))
    expect(positions[2]?.x).toBe(positions[0]?.x)
  })

  test('an item with no measured size falls back to a media node frame', () => {
    expect(layoutSectionRows([{}, {}])).toHaveLength(2)
  })
})
