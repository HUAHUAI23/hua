import { describe, expect, test } from 'bun:test'

import { useCanvasUiStore } from '../store/canvas-ui-store'
import {
  enterCanvasSectionFocus,
  exitCanvasSectionFocus,
  focusCanvasNode,
  nodeFocusCenter,
  registerCanvasViewportInstance,
} from './canvas-viewport-focus'

describe('nodeFocusCenter', () => {
  test('uses measured dimensions when React Flow has laid the node out', () => {
    expect(nodeFocusCenter({
      height: 200,
      measured: { height: 300, width: 400 },
      position: { x: 100, y: 50 },
      width: 200,
    })).toEqual({ x: 300, y: 200 })
  })

  test('falls back to persisted dimensions before first render', () => {
    expect(nodeFocusCenter({
      height: 292,
      position: { x: 0, y: 0 },
      width: 390,
    })).toEqual({ x: 195, y: 146 })
  })

  test('treats a node with no known size as a point', () => {
    expect(nodeFocusCenter({ position: { x: 12, y: 34 } })).toEqual({ x: 12, y: 34 })
  })
})

describe('section isolation', () => {
  test('a host-pinned isolation is marked so the canvas hides its way out', () => {
    enterCanvasSectionFocus('section_assets', { pinned: true })
    expect(useCanvasUiStore.getState().focusedSectionNodeId).toBe('section_assets')
    expect(useCanvasUiStore.getState().sectionFocusPinned).toBe(true)

    // Entering another section from a plain canvas gesture unpins it again.
    enterCanvasSectionFocus('section_shots')
    expect(useCanvasUiStore.getState().focusedSectionNodeId).toBe('section_shots')
    expect(useCanvasUiStore.getState().sectionFocusPinned).toBe(false)

    exitCanvasSectionFocus()
    expect(useCanvasUiStore.getState().focusedSectionNodeId).toBeUndefined()
    expect(useCanvasUiStore.getState().sectionFocusPinned).toBe(false)
  })
})

describe('focusCanvasNode', () => {
  test('centres on where React Flow laid the node out, not on its offset inside its group', () => {
    const centred: Array<{ x: number; y: number }> = []
    registerCanvasViewportInstance({
      getInternalNode: (id: string) => id === 'shot_node' ? {
        id,
        // Inside a flow group inside the episode section: the stored position is
        // relative to the group, the absolute one is two containers away.
        internals: { positionAbsolute: { x: 4000, y: 2400 } },
        measured: { height: 200, width: 400 },
        position: { x: 40, y: 24 },
      } : undefined,
      getZoom: () => 0.6,
      setCenter: (x: number, y: number) => { centred.push({ x, y }) },
    } as never)

    expect(focusCanvasNode('shot_node')).toBe(true)
    expect(centred).toEqual([{ x: 4200, y: 2500 }])

    registerCanvasViewportInstance(undefined)
  })
})
