// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { newCanvasId } from '@hua/ids'
import { Preview } from '../src/client/preview.tsx'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function stubModalDialog() {
  const prototype = window.HTMLDialogElement.prototype
  const showModal = Object.getOwnPropertyDescriptor(prototype, 'showModal')
  const close = Object.getOwnPropertyDescriptor(prototype, 'close')
  Object.defineProperty(prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.open = true } })
  Object.defineProperty(prototype, 'close', { configurable: true, value(this: HTMLDialogElement) { this.open = false } })
  return () => {
    if (showModal) Object.defineProperty(prototype, 'showModal', showModal)
    else Reflect.deleteProperty(prototype, 'showModal')
    if (close) Object.defineProperty(prototype, 'close', close)
    else Reflect.deleteProperty(prototype, 'close')
  }
}

it('shows generated state and model settings, and closes uploaded media preview with Escape', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('createImageBitmap', async () => ({ close() {} }))
  const translate = (key: string): string => key
  const result = render(<Preview canvasId={newCanvasId()} close={vi.fn()} t={translate} />)
  await screen.findByText('mock')
  const inspector = result.container.querySelector('aside')
  if (!inspector) throw new Error('Inspector missing')
  const controls = within(inspector)
  const prompt = controls.getByRole('textbox', { name: 'prompt' })
  const run = controls.getByRole('button', { name: 'run' }) as HTMLButtonElement
  expect(run.disabled).toBe(true)
  fireEvent.change(prompt, { target: { value: 'Blue mountain coast' } })
  const advanced = controls.getByText('advanced')
  fireEvent.click(advanced)
  const seed = controls.getByLabelText('seed') as HTMLInputElement
  fireEvent.change(seed, { target: { value: '1000000' } })
  expect(seed.getAttribute('aria-invalid')).toBe('true')
  expect(run.disabled).toBe(true)
  fireEvent.change(seed, { target: { value: '42' } })
  expect(seed.getAttribute('aria-invalid')).toBe('false')
  const settings = controls.getByRole('combobox', { name: 'model' })
  fireEvent.change(settings, { target: { value: 'Quick' } })
  expect((settings as HTMLSelectElement).value).toBe('Quick')
  fireEvent.click(run)
  await screen.findByText('succeeded')
  expect(controls.getByRole('status').textContent).toBe('succeeded')

  const addButtons = screen.getAllByRole('button', { name: 'add' })
  const addButton = addButtons[addButtons.length - 1]
  if (!addButton) throw new Error('add button missing')
  fireEvent.click(addButton)
  await screen.findByLabelText('body')
  fireEvent.change(screen.getByLabelText('body'), { target: { value: 'Notes stay editable' } })
  expect(screen.getAllByText('Notes stay editable').length).toBe(2)

  const uploadButtons = screen.getAllByRole('button', { name: 'upload' })
  const uploadButton = uploadButtons[uploadButtons.length - 1]
  if (!uploadButton) throw new Error('upload button missing')
  fireEvent.click(uploadButton)
  await screen.findByLabelText('upload')
  const file = new File(['png fixture'], 'preview.png', { type: 'image/png' })
  fireEvent.change(screen.getByLabelText('upload'), { target: { files: [file] } })
  await screen.findByText('preview.png')
  const uploadInspector = result.container.querySelector('aside')
  if (!uploadInspector) throw new Error('upload inspector missing')
  const previewButton = within(uploadInspector).getByRole('button', { name: 'upload' })
  const restoreDialog = stubModalDialog()
  try {
    fireEvent.click(previewButton)
    const dialog = await screen.findByRole('dialog', { name: 'upload' })
    const closeButton = within(dialog).getByRole('button', { name: 'close' })
    await waitFor(() => { expect(document.activeElement).toBe(closeButton) })
    const forwardTab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    dialog.dispatchEvent(forwardTab)
    expect(forwardTab.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(closeButton)
    const backwardTab = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
    dialog.dispatchEvent(backwardTab)
    expect(backwardTab.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(closeButton)
    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    expect(document.activeElement).toBe(previewButton)
  } finally {
    cleanup()
    restoreDialog()
  }
})

it('retains fake nodes and generated versions when the locale function changes', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('createImageBitmap', async () => ({ close() {} }))
  const canvasId = newCanvasId()
  const firstTranslate = (key: string) => key
  const nextTranslate = (key: string) => `next-${key}`
  const result = render(<Preview canvasId={canvasId} close={vi.fn()} t={firstTranslate} />)
  await screen.findByText('mock')
  fireEvent.change(screen.getByRole('textbox', { name: 'prompt' }), { target: { value: 'A quiet harbor' } })
  fireEvent.click(screen.getByRole('button', { name: 'run' }))
  await screen.findByText('succeeded')

  fireEvent.click(screen.getByRole('button', { name: 'add' }))
  const text = await screen.findByLabelText('body')
  fireEvent.change(text, { target: { value: 'Keep this note and generated version' } })

  result.rerender(<Preview canvasId={canvasId} close={vi.fn()} t={nextTranslate} />)
  await screen.findByText('next-mock')
  expect(screen.getByLabelText('next-body').value).toBe('Keep this note and generated version')
  expect(screen.getByText('next-succeeded')).toBeTruthy()
  expect(screen.getByText((_, element) => element?.textContent === 'Studio · 1 next-versions')).toBeTruthy()
})
