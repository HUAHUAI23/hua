// @vitest-environment jsdom
/** Canvas generation defaults are local to the selected canvas and independent of package activation. */
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ModelKeySchema } from '@hua/contracts'
import { newCanvasId } from '@hua/ids'
import { CanvasSettings, generationChoice, useCanvasDefaults } from '../src/client/canvas-settings.tsx'
import type { GenerationModelOption } from '../src/types.ts'

const video: GenerationModelOption = {
  kind: 'video', key: ModelKeySchema.parse('video/provider/first'), displayName: 'First',
  ui: { defaults: { durationSeconds: 5 }, fields: [{ section: 'basic', label: 'Duration', kind: 'integer', key: 'durationSeconds', min: 2, max: 8 }] },
}
const other = { ...video, key: ModelKeySchema.parse('video/provider/other') }
const pinned = { model: other.key, params: { durationSeconds: 7 } }

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
})

it('keeps settings open and dismissible when the prompt slot has no registration', () => {
  const onClose = vi.fn()
  const { result } = renderHook(useCanvasDefaults, { initialProps: newCanvasId() })
  render(<CanvasSettings preferences={result.current} models={[]} t={key => key} onClose={onClose}
    renderSlot={(_key, _owner, options) => <>{options?.fallback}</>} />)
  fireEvent.click(screen.getByRole('button', { name: 'promptPackages' }))
  expect(screen.getByRole('dialog', { name: 'canvasSettings' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'kitClose' }))
  expect(onClose).toHaveBeenCalledTimes(1)
})

it('offers one route to model settings for missing connections and closes the canvas dialog first', () => {
  const steps: string[] = []
  const { result } = renderHook(useCanvasDefaults, { initialProps: newCanvasId() })
  const props = { preferences: result.current, onClose: () => { steps.push('close') }, openModels: () => { steps.push('open') } }
  const view = render(<CanvasSettings {...props} models={[{ ...video, hasConnection: false }]} t={key => key} />)
  fireEvent.click(screen.getByRole('button', { name: 'configureModels' }))
  expect(steps).toEqual(['close', 'open'])
  view.rerender(<CanvasSettings {...props} models={[video]} t={key => key} />)
  expect(screen.getByRole('status').textContent).toContain('defaultImage')
  view.rerender(<CanvasSettings {...props} models={[video, { ...other, kind: 'image' }]} t={key => key} />)
  expect(screen.queryByRole('button', { name: 'configureModels' })).toBeNull()
})

it('restores independent choices on canvas switches and removes only the reset kind', () => {
  const id = newCanvasId()
  const { result, rerender } = renderHook(useCanvasDefaults, { initialProps: id })
  act(() => { result.current.update('video', pinned) })
  act(() => { result.current.update('image', { model: 'image/provider/one', params: {} }) })
  rerender(newCanvasId())
  expect(result.current.defaults).toEqual({})
  rerender(id)
  expect(result.current.defaults.video).toEqual(pinned)
  act(() => { result.current.update('video') })
  expect(result.current.defaults.image?.model).toBe('image/provider/one')
  expect(result.current.defaults.video).toBeUndefined()
})

it('falls back without mixing parameters and resumes the saved model when reconnected', () => {
  expect(generationChoice('video', [video, { ...other, hasConnection: false }], pinned))
    .toMatchObject({ model: video, params: undefined, missing: true })
  expect(generationChoice('video', [video, other], pinned)).toMatchObject({ model: other, params: pinned.params, missing: false })
  expect(generationChoice('image', [video, other]).model).toBeUndefined()
})

it('keeps the last saved model when storage rejects a change', () => {
  const { result } = renderHook(useCanvasDefaults, { initialProps: newCanvasId() })
  act(() => { result.current.update('video', pinned) })
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full') })
  act(() => { result.current.update('video') })
  expect(result.current.error).toBe(true)
  expect(result.current.defaults.video).toEqual(pinned)
})
