import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { newCanvasId, newNodeId } from '@hua/ids'
import { CanvasAddedCard } from '../src/client/CanvasAddedCard.tsx'
import { CanvasReadCard } from '../src/client/CanvasReadCard.tsx'
import { CanvasUpdatedCard } from '../src/client/CanvasUpdatedCard.tsx'

it('renders a canvas-add card from the recorded result metadata', () => {
  const markup = renderToStaticMarkup(createElement(CanvasAddedCard, {
    phase: 'result',
    block: {
      meta: {
        presentationMeta: {
          schema: 'hua.canvas.nodes-added.v1', version: 1,
          canvasId: newCanvasId(),
          seq: 9,
          nodes: [
            { id: newNodeId(), type: 'text', title: 'Scene', summary: 'Morning light' },
            { id: newNodeId(), type: 'video_generation', title: 'Clip', summary: 'Rainy harbor' },
          ],
        },
      },
      content: [{ type: 'text', text: 'Added two nodes.' }],
    },
    t: (key: string) => key,
  } as never))

  expect(markup).toContain('card.added')
  expect(markup).toContain('card.nodeCount')
  expect(markup).toContain('Scene')
  expect(markup).toContain('Morning light')
  expect(markup).toContain('card.video')
  expect(markup).toContain('Rainy harbor')
})

it('uses recorded text if older tool results have no presentation metadata', () => {
  const markup = renderToStaticMarkup(createElement(CanvasAddedCard, {
    phase: 'result',
    block: { meta: null, content: [{ type: 'text', text: 'Previously added node.' }] },
    t: (key: string) => key,
  } as never))

  expect(markup).toContain('Previously added node.')
})

it('never labels a failed call as added', () => {
  const markup = renderToStaticMarkup(createElement(CanvasAddedCard, {
    phase: 'result',
    block: { isError: true, content: [] },
    t: (key: string) => key,
  } as never))
  expect(markup).toContain('card.failed')
  expect(markup).not.toContain('card.added')
})

it('renders a canvas-read card from recorded metadata', () => {
  const markup = renderToStaticMarkup(createElement(CanvasReadCard, {
    phase: 'result',
    block: {
      meta: {
        presentationMeta: {
          schema: 'hua.canvas.read.v1', version: 1,
          canvasId: newCanvasId(), seq: 4, depth: 'summary', offset: 0, limit: 100,
          totalNodes: 2, returnedNodes: 1,
          nodes: [{ id: newNodeId(), type: 'text', title: 'Scene' }], nextOffset: 1,
        },
      },
      content: [{ type: 'text', text: 'Read one node.' }],
    },
    t: (key: string) => key,
  } as never))

  expect(markup).toContain('card.read')
  expect(markup).toContain('card.shownCount')
  expect(markup).toContain('Scene')
  expect(markup).toContain('card.more')
})

it('renders a canvas-update card from recorded metadata', () => {
  const markup = renderToStaticMarkup(createElement(CanvasUpdatedCard, {
    phase: 'result',
    block: {
      meta: {
        presentationMeta: {
          schema: 'hua.canvas.node-updated.v1', version: 1,
          canvasId: newCanvasId(), seq: 5, nodeId: newNodeId(), fields: ['text', 'frame'],
        },
      },
      content: [{ type: 'text', text: 'Updated node.' }],
    },
    t: (key: string) => key,
  } as never))

  expect(markup).toContain('card.updated')
  expect(markup).toContain('text, frame')
})
