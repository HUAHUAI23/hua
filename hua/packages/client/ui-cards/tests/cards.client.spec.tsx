// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { newCanvasId, newNodeId } from '@hua/ids'
import { Card } from '../src/client/index.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

function fixture() {
  const canvasId = newCanvasId()
  const id = newNodeId()
  const meta = {
    schema: 'hua.canvas.nodes-added.v1', version: 1, canvasId, seq: 1,
    nodes: [{ id, title: 'Scene', type: 'text', summary: 'Sunrise' }],
  }
  const actions = {
    canUndo: vi.fn(async () => ({ ok: true, value: 'available' })),
    undo: vi.fn(async () => ({ ok: true, value: 'undone' })),
    locate: vi.fn(async () => false),
    subscribe: vi.fn((_id: string, _refresh: () => void) => vi.fn()),
  }
  const props = {
    actions, callId: 'call', toolName: 'canvas_add_nodes', phase: 'result',
    block: { meta }, fallback: <span>Generic result</span>, t: (key: keyof typeof en) => en[key],
  }
  return { actions, canvasId, id, props }
}

it('returns the supplied Harness row without querying or writing for unknown metadata', () => {
  const { actions, props } = fixture()
  props.block.meta.version = 2
  const view = render(<Card {...props as ComponentProps<typeof Card>} />)
  expect(view.getByText('Generic result')).toBeTruthy()
  expect(actions.canUndo).not.toHaveBeenCalled()
  expect(actions.undo).not.toHaveBeenCalled()
})

it('queries without writing on replay and submits only the recorded call on explicit undo', async () => {
  const { actions, canvasId, props } = fixture()
  const view = render(<Card {...props as ComponentProps<typeof Card>} />)
  const button = await view.findByRole('button', { name: 'Undo' })
  expect(actions.canUndo).toHaveBeenCalledWith(canvasId, 'call')
  expect(actions.undo).not.toHaveBeenCalled()
  fireEvent.click(button)
  await view.findByText(en.alreadyUndone)
  expect(actions.undo).toHaveBeenCalledWith(canvasId, 'call')
  expect(button.hasAttribute('disabled')).toBe(true)
})

it('refreshes after a change and shows unavailable destinations without losing the card', async () => {
  const { actions, canvasId, id, props } = fixture()
  const view = render(<Card {...props as ComponentProps<typeof Card>} />)
  const button = await view.findByRole('button', { name: 'Undo' })
  actions.canUndo.mockResolvedValueOnce({ ok: true, value: 'superseded' })
  await act(async () => { actions.subscribe.mock.calls[0]![1]() })
  expect(button.hasAttribute('disabled')).toBe(true)
  expect(view.getByText(en.superseded)).toBeTruthy()
  fireEvent.click(view.getByRole('button', { name: 'Locate' }))
  await view.findByText(en.unavailable)
  expect(actions.locate).toHaveBeenCalledWith(canvasId, id)
  expect(view.getByText('Scene')).toBeTruthy()
  actions.locate.mockResolvedValueOnce(true)
  await act(async () => { fireEvent.click(view.getByRole('button', { name: 'Locate' })) })
  expect(view.queryByText(en.unavailable)).toBeNull()
})
