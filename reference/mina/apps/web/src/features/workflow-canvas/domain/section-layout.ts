import { MEDIA_GENERATION_NODE_FRAME } from './canvas-node-types'

export const SECTION_PADDING_X = 32
export const SECTION_HEADER_Y = 64
export const SECTION_GAP_X = 240
export const SECTION_GAP_Y = 240

/**
 * How wide a section is allowed to grow before its items wrap onto the
 * next row. A stage isolates its section and fits the viewport to it, so
 * one long column means fitting at a zoom where nothing is readable —
 * at which point the group is only its own left and right borders.
 */
export const SECTION_ROW_MAX_WIDTH = 2600

export interface SectionItemSize {
  height?: number | undefined
  width?: number | undefined
}

/**
 * Row-wrapped placement for a section's direct children, in the order
 * given. Rows are ragged on purpose: items keep their own widths rather
 * than being forced into columns, so a three-node shot group and a lone
 * asset sit on the same row without either being padded out.
 */
export const layoutSectionRows = (
  items: readonly SectionItemSize[],
  origin: { x: number; y: number } = { x: SECTION_PADDING_X, y: SECTION_HEADER_Y },
): Array<{ x: number; y: number }> => {
  const positions: Array<{ x: number; y: number }> = []
  let cursorX = origin.x
  let cursorY = origin.y
  let rowHeight = 0
  for (const item of items) {
    const width = item.width ?? MEDIA_GENERATION_NODE_FRAME.width
    const height = item.height ?? MEDIA_GENERATION_NODE_FRAME.height
    if (cursorX > origin.x && cursorX + width > origin.x + SECTION_ROW_MAX_WIDTH) {
      cursorX = origin.x
      cursorY += rowHeight + SECTION_GAP_Y
      rowHeight = 0
    }
    positions.push({ x: cursorX, y: cursorY })
    cursorX += width + SECTION_GAP_X
    rowHeight = Math.max(rowHeight, height)
  }
  return positions
}
