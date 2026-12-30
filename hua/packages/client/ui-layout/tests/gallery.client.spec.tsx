// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { newCanvasId, newMediaObjectId } from '@hua/ids'
import { afterEach, expect, it, vi } from 'vitest'
import { CanvasGallery } from '../src/client/Gallery.tsx'
import { zh, type CanvasLocaleKey } from '../src/client/locales.ts'

afterEach(cleanup)

function setup(empty = false) {
  const first = { id: newCanvasId(), title: 'Ocean', createdAt: 0, updatedAt: 1 }
  const last = { ...first, id: newCanvasId(), title: 'Rain', updatedAt: 2 }
  const image = newMediaObjectId()
  const previewCanvas = vi.fn(async (id: string) => ({
    covers: id === first.id ? [image, newMediaObjectId()] : [], count: 1,
  }))
  const actions = { watchKeyHint: vi.fn((notify: (visible: boolean) => void) => { notify(true); return vi.fn() }), previewCanvas, manageCanvas: vi.fn(async () => last) }
  const props = {
    items: empty ? [] : [first, last], actions, create: vi.fn(), open: vi.fn(), reload: vi.fn(),
    t: (key: CanvasLocaleKey) => zh[key], ready: true, creating: false,
  }
  const view = render(<CanvasGallery {...props} />)
  return { first, last, image, actions, props, view }
}

it('sorts by update, previews the latest cover or a board, searches names and opens the entire card', async () => {
  const { first, image, props, view } = setup()
  expect(await screen.findAllByText('1 个节点')).toHaveLength(2)
  expect(Array.from(view.container.querySelectorAll('li strong'), element => element.textContent)).toEqual([zh.newCanvas, 'Rain', 'Ocean'])
  expect(screen.getByText('最近更新 · 2')).toBeTruthy()
  expect(view.container.querySelector('li svg rect')).toBeTruthy()
  expect(view.container.querySelector('li img')?.getAttribute('src')).toContain(image)
  expect(view.container.querySelectorAll('li img')).toHaveLength(1)
  fireEvent.error(view.container.querySelector('li img')!)
  expect(view.container.querySelector('li img')?.getAttribute('src')).not.toContain(image)
  fireEvent.error(view.container.querySelector('li img')!)
  expect(screen.getByTitle('Ocean').querySelector('svg')).toBeTruthy()
  fireEvent.change(screen.getByLabelText(zh.search), { target: { value: 'OCE' } })
  expect(screen.getByText('最近更新 · 1')).toBeTruthy()
  expect(screen.queryByText('Rain')).toBeNull()
  fireEvent.click(screen.getByText('1 个节点'))
  expect(props.open).toHaveBeenCalledWith(first)
})

it('keeps both blank canvas actions available when search finds no matches', async () => {
  const { props } = setup()
  await screen.findAllByText('1 个节点')
  fireEvent.change(screen.getByLabelText(zh.search), { target: { value: 'Snow' } })
  expect(screen.getByText(zh.noMatches)).toBeTruthy()
  for (const region of [screen.getByRole('banner'), screen.getByRole('list')]) {
    fireEvent.click(within(region).getByRole('button', { name: zh.newCanvas }))
  }
  expect(props.create.mock.calls).toEqual([[], []])
})

it('asks before deleting the displayed entry and refreshes only on success', async () => {
  const { last, actions, props } = setup()
  await screen.findAllByText('1 个节点')
  fireEvent.click(screen.getByLabelText('更多 · Rain'))
  fireEvent.click(await screen.findByRole('menuitem', { name: zh.delete }))
  expect(actions.manageCanvas).not.toHaveBeenCalled()
  expect(props.open).not.toHaveBeenCalled()
  fireEvent.click(await screen.findByRole('button', { name: zh.delete }))
  await waitFor(() => { expect(props.reload).toHaveBeenCalledOnce() })
  expect(actions.manageCanvas).toHaveBeenCalledWith({ action: 'delete', canvasId: last.id, title: last.title })
})

it('offers a blank canvas and three examples when the directory is empty', () => {
  const { props } = setup(true)
  expect(screen.getAllByRole('button', { name: zh.newCanvas })).toHaveLength(1)
  expect(screen.queryByText('最近更新 · 0')).toBeNull()
  expect(screen.getByRole('list').nextElementSibling?.textContent).toBe(zh.empty)
  act(() => { props.actions.watchKeyHint.mock.calls[0]![0](false) })
  expect(screen.queryByText(zh.empty)).toBeNull()
  expect(screen.getAllByText(zh.example)).toHaveLength(3)
  fireEvent.click(screen.getByText(zh.shots))
  expect(props.create).toHaveBeenCalledWith({ title: zh.shots, text: zh.shotsText })
})
