import { expect, it } from 'vitest'
import { placeNode } from '@hua/canvas-yjs/types'

const view = { x: -100, y: -100, width: 1110, height: 500 }
const request = { x: -50, y: 10, width: 390, height: 300 }
const card = { position: { x: 0, y: 0 }, width: 390, height: 300 }

it('uses the nearest visible gap with space for both connection points', () => {
  expect(placeNode(request, view, [])).toEqual({ x: -50, y: 10 })
  expect(placeNode(request, view, [card])).toEqual({ x: 502, y: 10 })
  expect(placeNode({ ...request, x: -2000 }, view, [])).toEqual({ x: view.x, y: 10 })
  expect(placeNode(request, view, [{ ...card, hidden: true }])).toEqual({ x: -50, y: 10 })
  expect(placeNode({ ...request, x: 408 }, view, [card])).toEqual({ x: 502, y: 10 })
})

it('clears stacked cards and finds a free position beyond a full viewport', () => {
  const nodes = [card, { ...card, position: { x: 0, y: -350 } }]
  expect(placeNode(request, { ...view, width: 450 }, nodes)).toEqual({ x: -50, y: 348 })
})
