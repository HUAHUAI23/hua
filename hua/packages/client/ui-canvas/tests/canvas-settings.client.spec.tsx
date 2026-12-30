// @vitest-environment jsdom
/** Canvas generation defaults are local to the selected canvas and independent of package activation. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ModelKeySchema } from '@hua/contracts'
import { CanvasSettings, generationChoice } from '../src/client/canvas-settings.tsx'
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
})

it('explains why registration is disabled and lets a user disable a saved mode after losing access', () => {
  const setRealPersonMode = vi.fn()
  const preferences = { defaults: {}, error: false, saving: false, update: vi.fn(), setRealPersonMode }
  const props = { preferences, t: (key: string) => key, onClose: vi.fn() }
  const view = render(<CanvasSettings {...props} models={[video]} />)
  const toggle = screen.getByRole('switch')
  expect(toggle.hasAttribute('disabled')).toBe(true)
  expect(screen.getByText('reviewMissing')).toBeTruthy()
  expect(screen.getByText('reviewHint')).toBeTruthy()
  view.rerender(<CanvasSettings {...props} models={[{ ...video, hasConnection: true, reviewStatus: 'unsupported' }]} />)
  expect(screen.getByText('reviewNotSupported')).toBeTruthy()
  view.rerender(<CanvasSettings {...props} models={[{ ...video, reviewStatus: 'ready' }]} />)
  fireEvent.click(toggle)
  expect(setRealPersonMode).toHaveBeenLastCalledWith(true)
  view.rerender(<CanvasSettings {...props} models={[video]} preferences={{ ...preferences, realPersonMode: true }} />)
  fireEvent.click(toggle)
  expect(setRealPersonMode).toHaveBeenLastCalledWith(false)
})

it('keeps settings open and dismissible when the prompt slot has no registration', () => {
  const onClose = vi.fn()
  const preferences = { defaults: {}, error: false, saving: false, update: vi.fn() }
  render(<CanvasSettings preferences={preferences} models={[]} t={key => key} onClose={onClose}
    renderSlot={(_key, _owner, options) => <>{options?.fallback}</>} />)
  fireEvent.click(screen.getByRole('button', { name: 'promptPackages' }))
  expect(screen.getByRole('dialog', { name: 'canvasSettings' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'kitClose' }))
  expect(onClose).toHaveBeenCalledTimes(1)
})

it('offers one route to model settings for missing connections and closes the canvas dialog first', () => {
  const steps: string[] = []
  const preferences = { defaults: {}, error: false, saving: false, update: vi.fn() }
  const props = { preferences: preferences, onClose: () => { steps.push('close') }, openModels: () => { steps.push('open') } }
  const view = render(<CanvasSettings {...props} models={[{ ...video, hasConnection: false }]} t={key => key} />)
  fireEvent.click(screen.getByRole('button', { name: 'configureModels' }))
  expect(steps).toEqual(['close', 'open'])
  view.rerender(<CanvasSettings {...props} models={[video]} t={key => key} />)
  expect(screen.getByRole('status').textContent).toContain('defaultImage')
  view.rerender(<CanvasSettings {...props} models={[video, { ...other, kind: 'image' }]} t={key => key} />)
  expect(screen.queryByRole('button', { name: 'configureModels' })).toBeNull()
})

it('shows the supported reference duration and only submits the edited choice to the Host', () => {
  const preferences = { defaults: { video: pinned }, error: false, saving: false, update: vi.fn() }
  const props = { models: [video, other], onClose: vi.fn(), t: (key: string) => key === 'referenceDurationRange' ? '{range}' : key }
  const view = render(<CanvasSettings {...props} preferences={preferences} />)
  expect(screen.getByText('2–8')).toBeTruthy()
  const duration = screen.getByLabelText('referenceDuration')
  fireEvent.change(duration, { target: { value: '6' } })
  expect(preferences.update).toHaveBeenCalledWith('video', { model: other.key, params: { durationSeconds: 6 } })
  view.rerender(<CanvasSettings {...props} preferences={{ ...preferences, error: true }} />)
  expect(screen.getByRole('alert').textContent).toBe('defaultsError')
  expect(duration).toHaveProperty('value', '7')
})

it('updates the supported seconds and the selected value together when resolution changes', () => {
  const model = { ...video, ui: { defaults: { resolution: '720p', durationSeconds: 6 }, fields: [
    { key: 'resolution', section: 'basic', label: 'resolution', kind: 'select',
      options: ['720p', '1080p'].map(value => ({ value, label: value })) },
    { ...video.ui.fields[0]!, min: 4, step: 2, durationLimits: [{ resolution: '1080p', values: [8] }] },
  ] } } as const
  const preferences = { defaults: { video: { model: model.key, params: model.ui.defaults } }, error: false, saving: false, update: vi.fn() }
  const props = { models: [model], onClose: vi.fn(), t: (key: string) => key === 'referenceDurationRange' ? 'seconds {range}' : key }
  const view = render(<CanvasSettings {...props} preferences={preferences} />)
  expect(screen.getByText('seconds 4 / 6 / 8')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('resolution'), { target: { value: '1080p' } })
  const next = { model: model.key, params: { resolution: '1080p', durationSeconds: 8 } }
  expect(preferences.update).toHaveBeenCalledWith('video', next)
  view.rerender(<CanvasSettings {...props} preferences={{ ...preferences, defaults: { video: next } }} />)
  expect(screen.getByText('seconds 8')).toBeTruthy()
  expect(screen.getByLabelText('referenceDuration').querySelectorAll('option')).toHaveLength(1)
})

it('avoids silently switching models and resumes the saved model when reconnected', () => {
  expect(generationChoice('video', [video, { ...other, hasConnection: false }], pinned))
    .toMatchObject({ model: undefined, params: undefined, missing: true })
  expect(generationChoice('video', [video, other], pinned)).toMatchObject({ model: other, params: pinned.params, missing: false })
  expect(generationChoice('image', [video, other]).model).toBeUndefined()
})
