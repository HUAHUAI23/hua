// @vitest-environment jsdom
/** Library views preserve the caller's module identities. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LibraryCard, PromptModuleList, PromptPreview, kitZh, type KitTranslate } from '../src/client/index.ts'

const t: KitTranslate = key => kitZh[key]
const modules = ['A', 'B'].map(id => ({ id, name: id, content: id, isEnabled: true, stage: 'outline' }))
afterEach(cleanup)

it('keeps secondary actions independent from opening a library entry', () => {
  const open = vi.fn()
  render(<LibraryCard name="A" description="B" cover="C" label="打开" onOpen={open} actions={<button>复制</button>} />)
  fireEvent.click(screen.getByText('复制'))
  expect(open).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('A'))
  expect(open).toHaveBeenCalledOnce()
})

it('preserves method fields on reorder and edit, hides controls for read-only entries', () => {
  const onChange = vi.fn()
  const view = render(<PromptModuleList modules={modules} t={t} editor={{ onChange, create: () => modules[0]! }} />)
  fireEvent.click(screen.getAllByLabelText('下移')[0]!)
  expect(onChange).toHaveBeenCalledWith([modules[1], modules[0]])
  fireEvent.click(screen.getAllByRole('switch')[0]!)
  expect(onChange).toHaveBeenCalledWith([{ ...modules[0], isEnabled: false }, modules[1]])
  view.rerender(<PromptModuleList modules={modules} t={t} />)
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(screen.queryByRole('switch')).toBeNull()
})

it('renders the complete preview in place of the editable list', () => {
  const change = vi.fn()
  render(<PromptPreview t={t} count={2} preview onPreview={change} text="全文">列表</PromptPreview>)
  expect(screen.getByText('全文')).toBeTruthy()
  expect(screen.queryByText('列表')).toBeNull()
  fireEvent.click(screen.getByText('模块 · 2'))
  expect(change).toHaveBeenCalledWith(false)
})
