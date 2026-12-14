import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { newCanvasId, newNodeId } from '@hua/ids'
import { CanvasAddedCard } from '../src/client/CanvasAddedCard.tsx'

it('renders a canvas-add card from the recorded result metadata', () => {
  const markup = renderToStaticMarkup(createElement(CanvasAddedCard, {
    phase: 'result',
    block: {
      meta: {
        presentationMeta: {
          schema: 'hua.canvas.nodes-added.v1', version: 1,
          canvasId: newCanvasId(),
          seq: 9,
          nodes: [{ id: newNodeId(), type: 'text', title: 'Scene', summary: 'Morning light' }],
        },
      },
      content: [{ type: 'text', text: 'Added one text node.' }],
    },
    t: (key: string) => key,
  } as never))

  expect(markup).toContain('card.added')
  expect(markup).toContain('card.nodeCount')
  expect(markup).toContain('Scene')
  expect(markup).toContain('Morning light')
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
