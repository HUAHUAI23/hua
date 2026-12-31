// @vitest-environment jsdom
import { assetNames } from '@hua/story-assets/types'
import { AssetNamesContext } from '../src/client/asset-names.ts'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ModelKeySchema, type CanvasNode, type NodeMediaSlots } from '@hua/contracts'
import { newEdgeId, newGenTaskId, newMediaObjectId, newNodeId, newSlotItemId } from '@hua/ids'
import type { CanvasFlowActions, CanvasFlowRunHandle, GenerationModelOption, ModelParamsUi } from '../src/types.ts'
import { GenerationComposer, localizeGenerationError } from '../src/client/generation-composer.tsx'
import { ModelControls } from '../src/client/model-toolbar.tsx'
import { ModelParamsForm } from '../src/client/model-params-form.tsx'
import {
  collectValidatedModelParams,
  imageModelToParamsUi,
  reconcileModelParams,
  resolveEffectiveParamFields,
  validateModelParams,
} from '../src/client/model-params.ts'
import { defaultMediaUrlFor } from '../src/client/node-registry.ts'
import { createDefaultNodeUiRegistry } from '../src/client/node-renderer.tsx'
import { createNodeRuntimeStore } from '../src/client/node-runtime.ts'
import { VideoGenerationCard, videoNodeDefinition } from '../src/client/video-node.tsx'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const translate = (key: string): string => key

it('preserves active parameter inputs across concurrent updates and commits against the latest other fields', () => {
  const ui: ModelParamsUi = {
    defaults: { count: 1, negativePrompt: '' },
    fields: [
      { key: 'count', label: 'Count', kind: 'integer', section: 'basic', min: 1, max: 16 },
      { key: 'negativePrompt', label: 'Negative prompt', kind: 'text', section: 'basic' },
    ],
  }
  const onChange = vi.fn()
  const controls = (count: number, negativePrompt: string) => <ModelControls ui={ui} values={{ count, negativePrompt }}
    t={translate} onChange={onChange} />
  const view = render(controls(1, ''))
  const field = screen.getByRole<HTMLInputElement>('textbox')
  fireEvent.focus(field)
  fireEvent.change(field, { target: { value: 'Fog' } })
  view.rerender(controls(2, 'Rain'))
  expect(field.value).toBe('Fog')
  fireEvent.change(field, { target: { value: 'Fog and rain' } })
  expect(onChange).toHaveBeenLastCalledWith({ count: 2, negativePrompt: 'Fog and rain' })
  fireEvent.blur(field)
  const count = screen.getByRole<HTMLInputElement>('spinbutton', { hidden: true })
  fireEvent.focus(count)
  fireEvent.change(count, { target: { value: '3' } })
  view.rerender(controls(4, 'Haze'))
  expect(screen.getByRole('spinbutton', { hidden: true })).toBe(count)
  expect(count.value).toBe('3')
  fireEvent.blur(count)
  expect(onChange).toHaveBeenLastCalledWith({ count: 3, negativePrompt: 'Haze' })
})

const seedance20Model: GenerationModelOption = {
  key: ModelKeySchema.parse('video/volcengine/doubao-seedance-2-0-260128'),
  kind: 'video',
  displayName: 'Seedance 2.0',
  hasConnection: true,
  ui: {
    defaults: {
      durationSeconds: 5,
      ratio: '16:9',
      resolution: '720p',
      generateAudio: true,
      returnLastFrame: false,
      webSearch: false,
    },
    fields: [
      { key: 'durationSeconds', label: 'Duration', kind: 'integer', section: 'basic', defaultValue: 5, min: 4, max: 15, step: 1 },
      {
        key: 'ratio',
        label: 'Ratio',
        kind: 'select',
        section: 'basic',
        defaultValue: '16:9',
        options: [
          { label: '16:9', value: '16:9' },
          { label: '9:16', value: '9:16' },
          { label: '1:1', value: '1:1' },
        ],
      },
      {
        key: 'resolution',
        label: 'Resolution',
        kind: 'select',
        section: 'basic',
        defaultValue: '720p',
        options: [
          { label: '480p', value: '480p' },
          { label: '720p', value: '720p' },
          { label: '1080p', value: '1080p' },
        ],
      },
      { key: 'generateAudio', label: 'Generate audio', kind: 'boolean', section: 'advanced', defaultValue: true },
      { key: 'returnLastFrame', label: 'Return last frame', kind: 'boolean', section: 'advanced', defaultValue: false },
      { key: 'webSearch', label: 'Web search', kind: 'boolean', section: 'advanced', defaultValue: false },
    ],
  },
}

const seedance15ProModel: GenerationModelOption = {
  key: ModelKeySchema.parse('video/volcengine/doubao-seedance-1-5-pro-251215'),
  kind: 'video',
  displayName: 'Seedance 1.5 Pro',
  hasConnection: true,
  ui: {
    defaults: {
      durationSeconds: 5,
      ratio: '16:9',
      resolution: '720p',
      generateAudio: true,
      cameraFixed: false,
      serviceTier: 'default',
    },
    fields: [
      { key: 'durationSeconds', label: 'Duration', kind: 'integer', section: 'basic', defaultValue: 5, min: 4, max: 12, step: 1 },
      {
        key: 'ratio',
        label: 'Ratio',
        kind: 'select',
        section: 'basic',
        defaultValue: '16:9',
        options: [
          { label: '16:9', value: '16:9' },
          { label: '9:16', value: '9:16' },
        ],
      },
      {
        key: 'resolution',
        label: 'Resolution',
        kind: 'select',
        section: 'basic',
        defaultValue: '720p',
        options: [
          { label: '480p', value: '480p' },
          { label: '720p', value: '720p' },
        ],
      },
      { key: 'generateAudio', label: 'Generate audio', kind: 'boolean', section: 'advanced', defaultValue: true },
      { key: 'cameraFixed', label: 'Camera fixed', kind: 'boolean', section: 'advanced', defaultValue: false },
      {
        key: 'serviceTier',
        label: 'Service tier',
        kind: 'select',
        section: 'advanced',
        defaultValue: 'default',
        options: [
          { label: 'default', value: 'default' },
          { label: 'flex', value: 'flex' },
        ],
      },
    ],
  },
}

const seedreamImageModel: GenerationModelOption = {
  key: ModelKeySchema.parse('image/volcengine/doubao-seedream-5-0-pro-260628'),
  kind: 'image',
  displayName: 'Seedream 5.0 Pro',
  hasConnection: true,
  ui: {
    defaults: { size: '1024x1024', guidanceScale: 7.5, watermark: false },
    fields: [
      {
        key: 'size',
        label: 'Size',
        kind: 'select',
        section: 'basic',
        defaultValue: '1024x1024',
        options: [
          { label: '1K · 1:1', value: '1024x1024' },
          { label: '2K · 16:9', value: '2816x1584' },
        ],
      },
      { key: 'guidanceScale', label: 'Guidance', kind: 'slider', section: 'advanced', defaultValue: 7.5, min: 1, max: 20, step: 0.5 },
      { key: 'watermark', label: 'Watermark', kind: 'boolean', section: 'advanced', defaultValue: false },
    ],
  },
}

function makeVideoNode(overrides: {
  title?: string
  prompt?: string
  model?: string
  params?: Record<string, string | number | boolean>
} = {}): CanvasNode {
  return {
    id: newNodeId(),
    createdBy: 'person',
    frame: { position: { x: 0, y: 0 }, size: { width: 300, height: 268 } },
    data: {
      nodeType: 'video_generation',
      title: overrides.title ?? 'City rain shot',
      prompt: overrides.prompt ?? '',
      ...(overrides.model ? { model: ModelKeySchema.parse(overrides.model) } : {}),
      params: overrides.params ?? {},
      mediaSlots: {},
      mediaView: { versions: [] },
    },
  }
}

function makeImageNode(overrides: {
  title?: string
  prompt?: string
  model?: string
  params?: Record<string, string | number | boolean>
} = {}): CanvasNode {
  return {
    id: newNodeId(),
    createdBy: 'person',
    frame: { position: { x: 0, y: 0 }, size: { width: 280, height: 240 } },
    data: {
      nodeType: 'image_generation',
      title: overrides.title ?? 'Poster keyframe',
      prompt: overrides.prompt ?? 'Morning mist over alpine lake',
      ...(overrides.model ? { model: ModelKeySchema.parse(overrides.model) } : {}),
      params: overrides.params ?? {},
      mediaSlots: {},
      mediaView: { versions: [] },
    },
  }
}

describe('ModelParamsForm', () => {
  it('renders select, number, integer, slider, boolean and text fields split into basic and advanced sections', () => {
    const ui: ModelParamsUi = {
      defaults: {
        ratio: '16:9',
        durationSeconds: 5,
        fps: 24,
        motionStrength: 0.7,
        generateAudio: true,
        negativePrompt: '',
      },
      fields: [
        {
          key: 'ratio',
          label: 'Aspect ratio',
          kind: 'select',
          section: 'basic',
          defaultValue: '16:9',
          options: [
            { label: '16:9', value: '16:9' },
            { label: '9:16', value: '9:16' },
          ],
        },
        { key: 'durationSeconds', label: 'Duration', kind: 'integer', section: 'basic', defaultValue: 5, min: 4, max: 15, step: 1 },
        { key: 'fps', label: 'Frame rate', kind: 'number', section: 'basic', defaultValue: 24, min: 12, max: 60, step: 0.5 },
        { key: 'motionStrength', label: 'Motion', kind: 'slider', section: 'advanced', defaultValue: 0.7, min: 0, max: 1, step: 0.1 },
        { key: 'generateAudio', label: 'Generate audio', kind: 'boolean', section: 'advanced', defaultValue: true },
        { key: 'negativePrompt', label: 'Negative prompt', kind: 'text', section: 'advanced', defaultValue: '' },
      ],
    }

    const onChange = vi.fn()
    const { container } = render(
      <ModelParamsForm ui={ui} values={{}} t={translate} onChange={onChange} />,
    )

    const basicSection = container.querySelector('[data-param-section="basic"]') as HTMLElement
    const advancedSection = container.querySelector('details[data-param-section="advanced"]') as HTMLDetailsElement
    expect(basicSection).toBeTruthy()
    expect(advancedSection).toBeTruthy()
    expect(advancedSection.open).toBe(false)

    fireEvent.change(within(basicSection).getByLabelText('Aspect ratio'), { target: { value: '9:16' } })
    expect(onChange).toHaveBeenLastCalledWith({ ratio: '9:16' })

    fireEvent.change(within(basicSection).getByLabelText('Duration'), { target: { value: '9.8' } })
    expect(onChange).toHaveBeenLastCalledWith({ durationSeconds: 9 })

    fireEvent.change(within(basicSection).getByLabelText('Frame rate'), { target: { value: '29.5' } })
    expect(onChange).toHaveBeenLastCalledWith({ fps: 29.5 })

    fireEvent.change(within(basicSection).getByLabelText('Frame rate'), { target: { value: '' } })
    expect(onChange).toHaveBeenLastCalledWith({})

    const slider = within(advancedSection).getByRole('slider')
    expect(screen.getByTestId('param-slider-value-motionStrength').textContent).toBe('0.7')
    fireEvent.change(slider, { target: { value: '0.4' } })
    expect(onChange).toHaveBeenLastCalledWith({ motionStrength: 0.4 })

    const checkbox = within(advancedSection).getByRole('checkbox', { name: 'Generate audio' })
    expect((checkbox as HTMLInputElement).checked).toBe(true)
    fireEvent.click(checkbox)
    expect(onChange).toHaveBeenLastCalledWith({ generateAudio: false })

    const textInput = within(advancedSection).getByLabelText('Negative prompt')
    fireEvent.change(textInput, { target: { value: 'blurry, lowres' } })
    expect(onChange).toHaveBeenLastCalledWith({ negativePrompt: 'blurry, lowres' })
  })

  it('reconciles compatible params and resets incompatible or removed fields when switching models', () => {
    const previous = {
      durationSeconds: 15,
      ratio: '9:16',
      resolution: '1080p',
      generateAudio: false,
      webSearch: true,
      obsoleteFlag: 'keep-out',
    }
    const reconciled = reconcileModelParams(previous, seedance15ProModel.ui)
    expect(reconciled).toEqual({
      durationSeconds: 5,
      ratio: '9:16',
      resolution: '720p',
      generateAudio: false,
      cameraFixed: false,
      serviceTier: 'default',
    })

    const keptDuration = reconcileModelParams({ durationSeconds: 8, ratio: '9:16' }, seedance15ProModel.ui)
    expect(keptDuration.durationSeconds).toBe(8)
    expect(keptDuration.ratio).toBe('9:16')

    expect(validateModelParams({ durationSeconds: 99, ratio: '16:9', resolution: '720p' }, seedance15ProModel.ui)).toEqual({
      valid: false,
      missingKeys: [],
      invalidKeys: ['durationSeconds'],
    })

    const legacyUi = imageModelToParamsUi({
      key: ModelKeySchema.parse('image/openai/gpt-image-1'),
      displayName: 'GPT image 1',
      fields: [{ key: 'size', options: ['1024x1024', '1536x1024'], initial: '1024x1024' }],
    })
    expect(legacyUi.defaults).toEqual({ size: '1024x1024' })
    expect(legacyUi.fields[0]?.kind).toBe('select')
  })

  it('validates, reconciles and converts numeric select options and step-aligned integers', () => {
    const seedanceMiniUi: ModelParamsUi = {
      defaults: { durationSeconds: 5, ratio: '16:9', resolution: '720p' },
      fields: [
        {
          key: 'durationSeconds',
          label: 'Duration',
          kind: 'select',
          section: 'basic',
          defaultValue: 5,
          options: [
            { label: 'Auto', value: '-1' },
            { label: '4s', value: '4' },
            { label: '5s', value: '5' },
            { label: '6s', value: '6' },
            { label: '15s', value: '15' },
          ],
        },
        {
          key: 'ratio',
          label: 'Ratio',
          kind: 'select',
          section: 'basic',
          defaultValue: '16:9',
          options: [
            { label: '16:9', value: '16:9' },
            { label: '9:16', value: '9:16' },
          ],
        },
        {
          key: 'resolution',
          label: 'Resolution',
          kind: 'select',
          section: 'basic',
          defaultValue: '720p',
          options: [
            { label: '480p', value: '480p' },
            { label: '720p', value: '720p' },
          ],
        },
      ],
    }
    const veoStepUi: ModelParamsUi = {
      defaults: { durationSeconds: 8, aspectRatio: '16:9', resolution: '720p' },
      fields: [
        { key: 'durationSeconds', label: 'Duration', kind: 'integer', section: 'basic', min: 4, max: 8, step: 2 },
        {
          key: 'resolution',
          label: 'Resolution',
          kind: 'select',
          section: 'basic',
          defaultValue: '720p',
          options: [
            { label: '720p', value: '720p' },
            { label: '1080p', value: '1080p' },
          ],
        },
      ],
    }

    expect(validateModelParams({}, seedanceMiniUi)).toEqual({ valid: true, missingKeys: [], invalidKeys: [] })
    expect(validateModelParams({ durationSeconds: -1 }, seedanceMiniUi)).toEqual({ valid: true, missingKeys: [], invalidKeys: [] })
    expect(validateModelParams({ durationSeconds: '6' }, seedanceMiniUi).invalidKeys).toContain('durationSeconds')

    // Selecting "6" in ModelParamsForm must emit numeric 6.
    const onChange = vi.fn()
    render(<ModelParamsForm ui={seedanceMiniUi} values={{}} t={translate} onChange={onChange} />)
    const durationSelect = screen.getByLabelText('Duration') as HTMLSelectElement
    expect(durationSelect.value).toBe('5')
    fireEvent.change(durationSelect, { target: { value: '6' } })
    expect(onChange).toHaveBeenCalledWith({ durationSeconds: 6 })
    expect(typeof (onChange.mock.calls[0]?.[0] as Record<string, unknown>).durationSeconds).toBe('number')

    // Step-aligned integer field (min=4, max=8, step=2): 5s is rejected and reset to 8s, 6s is kept.
    expect(validateModelParams({ durationSeconds: 5, resolution: '720p' }, veoStepUi)).toEqual({
      valid: false,
      missingKeys: [],
      invalidKeys: ['durationSeconds'],
    })
    expect(reconcileModelParams({ durationSeconds: 5, resolution: '720p' }, veoStepUi).durationSeconds).toBe(8)
    expect(reconcileModelParams({ durationSeconds: 6, resolution: '720p' }, veoStepUi).durationSeconds).toBe(6)
  })
})

describe('GenerationComposer & video run/cancel', () => {
  const seedance25Model: GenerationModelOption = {
    ...seedance20Model,
    key: ModelKeySchema.parse('video/volcengine/doubao-seedance-2-5-260628'),
    capabilities: { outputKind: 'video', exclusiveFrameMode: true, adaptiveFirstFrame: true,
      supportsFirstFrame: true, supportsLastFrame: true, supportsReferenceImages: true, supportsReferenceVideos: true },
    displayName: 'Seedance 2.5',
    ui: {
      defaults: { omniReferenceTaskType: 'auto' },
      fields: [{ key: 'omniReferenceTaskType', label: 'Mode', kind: 'select', section: 'basic',
        options: ['auto', 'reference', 'edit', 'extend'].map(value => ({ value, label: value })) }],
    },
  }

  function mediaItem() {
    return { id: newSlotItemId(), order: 0, required: true,
      source: { type: 'media_object' as const, mediaObjectId: newMediaObjectId() } }
  }

  it.each(['keepPrompt', 'viewPrompt'])('resolves a layer count conflict after direct blur before generation with %s', async choice => {
    const model: GenerationModelOption = {
      ...seedreamImageModel,
      key: ModelKeySchema.parse('image/volcengine/doubao-seedream-5-5-261028'),
      displayName: 'Seedream 5.5',
      ui: {
        defaults: { layerDecomposition: false, maxImages: 30, textRecognition: false },
        fields: [
          { key: 'layerDecomposition', label: 'Layers', kind: 'boolean', section: 'basic' },
          { key: 'maxImages', label: 'Max images', kind: 'integer', section: 'advanced', min: 2, max: 100 },
          { key: 'textRecognition', label: 'Text recognition', kind: 'boolean', section: 'advanced' },
        ],
      },
    }
    const node = makeImageNode({ model: model.key })
    const data = node.data
    if (data.nodeType !== 'image_generation') throw new Error('Expected image fixture')
    const mediaSlots = { inputImages: [mediaItem()] }
    const onChangeNode = vi.fn<(next: CanvasNode['data']) => void>()
    const run = vi.fn(async () => ({ id: 'layers' }))
    const validateParams = vi.fn(() => ({ valid: true, missingKeys: [], invalidKeys: [] }))
    const composer = (maxImages: number, textRecognition = false) => <GenerationComposer id={node.id}
      node={{ ...node, data: { ...data, mediaSlots,
        params: { layerDecomposition: true, maxImages, textRecognition } } }}
      models={[model]} t={translate} onChangeNode={onChangeNode} urlFor={defaultMediaUrlFor}
      flows={{ run, cancel: vi.fn() }} validateParams={validateParams} />
    const view = render(composer(30))
    const field = screen.getByLabelText<HTMLInputElement>('maxImages')
    const button = screen.getByTestId<HTMLButtonElement>('node-run-button')
    fireEvent.focus(field)
    fireEvent.change(field, { target: { value: '8' } })
    expect(onChangeNode.mock.lastCall?.[0]).toMatchObject({ params: { maxImages: 8 } })
    view.rerender(composer(8))
    expect(screen.queryByText(/newerParam/)).toBeNull()
    view.rerender(composer(40, true))
    fireEvent.blur(field)
    expect(field.value).toBe('8')
    expect(screen.getByText(/newerParam/).closest('[role=status]')?.textContent).toContain('40')
    expect(button.disabled).toBe(true)
    fireEvent.submit(button.closest('form')!)
    expect(run).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: new RegExp(choice) }))
    if (choice === 'keepPrompt') {
      expect(onChangeNode).toHaveBeenLastCalledWith(expect.objectContaining({
        params: { layerDecomposition: true, maxImages: 8, textRecognition: true },
      }))
      expect(button.disabled).toBe(true)
      view.rerender(composer(8, true))
    } else expect(onChangeNode).toHaveBeenCalledTimes(1)
    const expected = choice === 'keepPrompt' ? 8 : 40
    expect(field.value).toBe(String(expected))
    expect(screen.queryByText(/newerParam/)).toBeNull()
    expect(button.disabled).toBe(false)
    fireEvent.click(button)
    await waitFor(() => { expect(run).toHaveBeenCalledWith({ nodeId: node.id }) })
    expect(validateParams).toHaveBeenLastCalledWith(model.key, { layerDecomposition: true, maxImages: expected, textRecognition: true })
  })

  function expectBlocked(message: string) {
    expect(screen.getAllByText(message)).toHaveLength(2)
    const button = screen.getByTestId<HTMLButtonElement>('node-run-button')
    expect(button.disabled).toBe(true)
    fireEvent.click(button)
    expect(screen.queryByTestId('video-card-run-button')).toBeNull()
  }

  it.each(['missing', 'pinned', 'automatic'])('checks registration and preserves the service picker in direct mode (%s)', async mode => {
    const model = { ...seedreamImageModel, source: 'byok' as const }
    const node = makeImageNode({ model: model.key, prompt: 'Kite' })
    const run = vi.fn(() => ({ id: 'generated' }))
    const services = [{ id: 'a', name: 'River' }, { id: 'b', name: 'Backup' }]
    const estimate = vi.fn(async (_id: string, _signal: AbortSignal, selected?: string) => ({
      amount: 1, currency: 'USD', direct: true, services, review: 1,
      reviewMissing: mode === 'missing' || selected !== 'b', autoReviewMissing: mode === 'missing',
      confirmation: { serviceId: selected || 'a', fingerprint: 'current' },
    }))
    render(<GenerationComposer id={node.id} node={node} models={[model]} flows={{ run, cancel: vi.fn(), estimate }}
      urlFor={defaultMediaUrlFor} t={translate} />)
    const button = screen.getByTestId<HTMLButtonElement>('node-run-button')
    const trigger = await screen.findByRole('button', { name: 'generationService' })
    expect(button.disabled).toBe(mode === 'missing')
    if (mode === 'missing') expect(screen.getByText(/reviewSetup/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Backup', hidden: true }))
    expect(button.disabled).toBe(true)
    expect(screen.getByRole('button', { name: 'generationService' })).toBe(trigger)
    await waitFor(() => { expect(estimate).toHaveBeenCalledTimes(2) })
    expect(button.disabled).toBe(mode === 'missing')
    if (mode === 'missing') return
    if (mode === 'automatic') {
      fireEvent.click(screen.getByRole('button', { name: 'autoService', hidden: true }))
      await waitFor(() => { expect(button.disabled).toBe(false) })
    }
    fireEvent.click(button)
    expect(run).toHaveBeenCalledExactlyOnceWith({ nodeId: node.id,
      ...(mode === 'pinned' && { confirmation: { serviceId: 'b', fingerprint: 'current' } }) })
  })

  it('discards stale prices, retries failure and runs the current cloud estimate with one click', async () => {
    const model = { ...seedreamImageModel, source: 'cloud' as const }
    const node = makeImageNode({ model: model.key, prompt: 'Kite' })
    if (node.data.nodeType !== 'image_generation') throw new Error('Expected image fixture')
    const changed = { ...node, data: { ...node.data, params: { size: '2816x1584' } } }
    const run = vi.fn(() => ({ id: 'generated' }))
    const first = Promise.withResolvers<{ amount: number; expiresAt: number }>()
    const quoteNode = vi.fn((_id: typeof node.id, _signal: AbortSignal) => first.promise)
      .mockImplementationOnce(() => first.promise)
      .mockRejectedValueOnce(Object.assign(new Error('private'), { code: 'HUA_PRICING_MISSING' }))
      .mockResolvedValueOnce({ amount: 0, expiresAt: Date.now() + 60_000 })
    const view = { sources: { image: 'cloud' as const }, failed: false,
      cloud: { summary: 'Pro · 500', blocked: undefined, revision: 1 } }
    const billing = { DraftNotice: () => null, get: () => view, subscribe: () => () => {}, openAccount: vi.fn(), openModels: vi.fn() }
    const estimate = vi.fn(async () => ({ amount: 1, currency: 'USD' }))
    const props = { id: node.id, models: [model], flows: { run, cancel: vi.fn(), estimate }, billing, quoteNode,
      urlFor: defaultMediaUrlFor, t: (key: string, args?: Record<string, unknown>) =>
        key === 'estimatedCost' ? String(args?.amount) + ' credits' : key }
    const { rerender } = render(<GenerationComposer {...props} node={node} />)
    const button = screen.getByTestId<HTMLButtonElement>('node-run-button')
    expect(button.disabled).toBe(true)
    await waitFor(() => { expect(quoteNode).toHaveBeenCalledOnce() })
    rerender(<GenerationComposer {...props} node={changed} />)
    expect(quoteNode.mock.calls[0]![1].aborted).toBe(true)
    first.resolve({ amount: 45, expiresAt: Date.now() + 60_000 })
    expect(await screen.findByText('priceMissing')).toBeTruthy()
    expect(screen.queryByText('45 credits')).toBeNull()
    expect(button.disabled).toBe(true)
    fireEvent.click(screen.getByText('retryPrice'))
    expect(await screen.findByText('0 credits')).toBeTruthy()
    expect(estimate).not.toHaveBeenCalled()
    fireEvent.click(button)
    expect(run).toHaveBeenCalledExactlyOnceWith({ nodeId: node.id })
  })

  it('keeps offline cloud generation disabled and does not ask for a price', () => {
    const model = { ...seedreamImageModel, source: 'cloud' as const }
    const node = makeImageNode({ model: model.key, prompt: 'Kite' })
    const view = { sources: { image: 'cloud' as const }, failed: false,
      cloud: { summary: 'Last synced · Offline', blocked: 'Offline', revision: 1 } }
    const billing = { DraftNotice: () => null, get: () => view, subscribe: () => () => {}, openAccount: vi.fn(), openModels: vi.fn() }
    const quoteNode = vi.fn()
    render(<GenerationComposer id={node.id} node={node} models={[model]} billing={billing}
      quoteNode={quoteNode} t={translate} urlFor={defaultMediaUrlFor} flows={{ run: vi.fn(), cancel: vi.fn() }} />)
    expect(screen.getByText(/Last synced/u)).toBeTruthy()
    expect(screen.getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(true)
    expect(quoteNode).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('switchSource'))
    expect(billing.openModels).toHaveBeenCalledOnce()
  })

  it.each([false, true])('switches with a first frame and blocks a fixed ratio (continuation %s)', async continuation => {
    const params = { ratio: '16:9', resolution: '720p', durationSeconds: 6 }
    const node = makeVideoNode({ model: seedance20Model.key, prompt: 'Waves', params })
    if (node.data.nodeType !== 'video_generation') throw new Error('Expected video fixture')
    const mediaSlots = continuation ? {} : { firstFrame: [mediaItem()] }
    const edges = continuation ? [{ kind: 'continuation' as const, id: newEdgeId(), source: newNodeId(), target: node.id }] : []
    const run = vi.fn()
    const onChangeNode = vi.fn()
    const target = { ...seedance25Model, ui: { defaults: params, fields: [
      { key: 'ratio', kind: 'select' as const, section: 'basic' as const, label: 'Ratio',
        options: ['adaptive', '16:9'].map(value => ({ value, label: value })) },
    ] } }
    const data = { ...node.data, mediaSlots }
    function view(current: typeof data) {
      const props = { node: { ...node, data: current }, id: node.id, t: translate, urlFor: defaultMediaUrlFor,
        edges, models: [seedance20Model, target], flows: { run, cancel: vi.fn() } }
      return <><GenerationComposer {...props} onChangeNode={onChangeNode}
        reconcileParams={continuation ? async () => params : undefined} /><VideoGenerationCard {...props} selected /></>
    }
    const { rerender } = render(view(data))
    fireEvent.click(screen.getByText(target.displayName))
    const switched = { ...data, model: target.key, params: { ...params, ratio: 'adaptive' } }
    await waitFor(() => { expect(onChangeNode).toHaveBeenCalledWith(switched) })
    rerender(view(switched))
    expect(screen.getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
    fireEvent.change(screen.getByLabelText('ratio'), { target: { value: '16:9' } })
    const invalid = { ...switched, params }
    expect(onChangeNode).toHaveBeenLastCalledWith(invalid)
    rerender(view(invalid))
    expectBlocked('firstFrameRatio')
    expect(run).not.toHaveBeenCalled()
  })

  it.each(['mixed', 'lastOnly'])('filters incompatible models, blocks both runs and preserves %s media on fallback', variant => {
    const node = makeVideoNode({ model: seedance25Model.key, prompt: 'Waves', params: { ratio: 'adaptive' } })
    const mediaSlots = variant === 'mixed' ? { firstFrame: [mediaItem()], referenceImages: [mediaItem()] } : { lastFrame: [mediaItem()] }
    const veo = { ...seedance25Model, key: ModelKeySchema.parse('video/google/veo-3.1-generate-preview'), displayName: 'Veo' }
    const onChangeNode = vi.fn()
    const run = vi.fn()
    const props = { node: { ...node, data: { ...node.data, mediaSlots } }, id: node.id, t: translate, urlFor: defaultMediaUrlFor,
      models: [seedance25Model, veo, seedance20Model], flows: { run, cancel: vi.fn() } }
    const { container } = render(<><GenerationComposer {...props} onChangeNode={onChangeNode} />
      <VideoGenerationCard {...props} selected /></>)
    expectBlocked(variant === 'mixed' ? 'framesWithReferences' : 'lastFrameNeedsFirst')
    expect(run).not.toHaveBeenCalled()
    expect(Array.from(container.querySelectorAll('[data-model-key]'), el => el.getAttribute('data-model-key'))).toEqual([seedance20Model.key])
    expect(onChangeNode).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ model: seedance20Model.key, mediaSlots }))
  })

  it('keeps audio while filtering mini and enables submission with a reference image or video', () => {
    const mini: GenerationModelOption = { ...seedance20Model, key: ModelKeySchema.parse('video/volcengine/doubao-seedance-2-0-mini-260615'),
      capabilities: { outputKind: 'video', audioNeedsVisualReference: true, supportsReferenceAudio: true,
        supportsReferenceImages: true, supportsReferenceVideos: true }, displayName: 'Seedance 2.0 mini' }
    const node = makeVideoNode({ model: mini.key, prompt: 'Waves', params: { durationSeconds: 6 } })
    const audio = { referenceAudios: [mediaItem()] }
    const onChangeNode = vi.fn()
    const run = vi.fn()
    function view(mediaSlots: NodeMediaSlots, models = [mini]) {
      const props = { node: { ...node, data: { ...node.data, mediaSlots } }, id: node.id, t: translate,
        models, urlFor: defaultMediaUrlFor, flows: { run, cancel: vi.fn() } }
      return <><GenerationComposer {...props} onChangeNode={onChangeNode} /><VideoGenerationCard {...props} selected /></>
    }
    const { container, rerender } = render(view(audio))
    expectBlocked('audioNeedsVisualReference')
    expect(run).not.toHaveBeenCalled()
    expect(onChangeNode).not.toHaveBeenCalled()
    for (const slot of ['referenceImages', 'referenceVideos']) {
      rerender(view({ ...audio, [slot]: [mediaItem()] }))
      expect(screen.queryByText('audioNeedsVisualReference')).toBeNull()
      expect(screen.getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
    }
    rerender(view(audio, [mini, seedance20Model]))
    expect(Array.from(container.querySelectorAll('[data-model-key]'), el => el.getAttribute('data-model-key'))).toEqual([seedance20Model.key])
    expect(onChangeNode).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ model: seedance20Model.key, mediaSlots: audio }))
  })

  it.each([
    ['edit', 'needVideo', 'referenceVideos'],
    ['extend', 'needVideo', 'referenceVideos'],
    ['reference', 'needReference', 'referenceImages'],
  ] as const)('checks %s media on the toolbar and video card before running', (mode, message, slot) => {
    const node = makeVideoNode({ model: seedance25Model.key, prompt: 'Lighthouse',
      params: { omniReferenceTaskType: mode, ratio: 'adaptive', durationSeconds: -1 } })
    if (node.data.nodeType !== 'video_generation') throw new Error('Expected video fixture')
    const data = node.data
    const run = vi.fn(async () => ({ id: 'run' }))
    function view(mediaSlots: NodeMediaSlots) {
      const props = { node: { ...node, data: { ...data, mediaSlots } }, id: node.id, t: translate,
        models: [seedance25Model], urlFor: defaultMediaUrlFor, flows: { run, cancel: vi.fn() } }
      return <><GenerationComposer {...props} /><VideoGenerationCard {...props} selected /></>
    }
    const { rerender } = render(view({}))
    expect(screen.getAllByText(message)).toHaveLength(2)
    const button = screen.getByTestId<HTMLButtonElement>('node-run-button')
    expect(button.disabled).toBe(true)
    fireEvent.click(button)
    expect(run).not.toHaveBeenCalled()
    rerender(view({ firstFrame: [mediaItem()] }))
    expect(screen.getAllByText(message)).toHaveLength(2)
    rerender(view({ [slot]: [mediaItem()] }))
    expect(screen.queryByText(message)).toBeNull()
    expect(button.disabled).toBe(false)
  })

  it.each(['veo-3.1-generate-preview', 'veo-3.1-fast-generate-preview'])('rechecks %s person generation when media changes', model => {
    const veo: GenerationModelOption = {
      capabilities: { outputKind: 'video', personGenerationByMedia: true, referenceDurationSeconds: 8,
        supportsFirstFrame: true, supportsLastFrame: true, supportsReferenceImages: true },
      key: ModelKeySchema.parse('video/google/' + model), kind: 'video', displayName: 'Veo', hasConnection: true,
      ui: { defaults: { durationSeconds: 8 }, fields: [
        { key: 'personGeneration', label: 'People', kind: 'select', section: 'advanced',
          options: ['allow_adult', 'allow_all'].map(value => ({ value, label: value })) },
      ] },
    }
    const node = makeVideoNode({ model: veo.key, prompt: 'Waves' })
    if (node.data.nodeType !== 'video_generation') throw new Error('Expected video fixture')
    const data = node.data
    const refs = { referenceImages: [mediaItem()] }
    const run = vi.fn()
    const onChangeNode = vi.fn()
    function view(mediaSlots: NodeMediaSlots, params: typeof data.params) {
      const props = { node: { ...node, data: { ...data, mediaSlots, params } }, id: node.id, t: translate,
        models: [veo], urlFor: defaultMediaUrlFor, flows: { run, cancel: vi.fn() } }
      return <><GenerationComposer {...props} onChangeNode={onChangeNode} /><VideoGenerationCard {...props} selected /></>
    }
    const { rerender } = render(view({}, { personGeneration: 'allow_all' }))
    const select = screen.getByLabelText<HTMLSelectElement>('personGeneration')
    const choices = () => Array.from(select.options).filter(option => !option.disabled).map(option => option.value)
    expect(choices()).toEqual(['', 'allow_all'])
    rerender(view(refs, { personGeneration: 'allow_all' }))
    expect(choices()).toEqual(['', 'allow_adult'])
    expectBlocked('incompatiblePersonGeneration')
    fireEvent.change(select, { target: { value: '' } })
    expect(onChangeNode).toHaveBeenCalledWith({ ...data, mediaSlots: refs, params: {} })
    rerender(view(refs, {}))
    expect(screen.getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
    rerender(view({}, { personGeneration: 'allow_adult' }))
    expectBlocked('incompatiblePersonGeneration')
    expect(run).not.toHaveBeenCalled()
  })

  it.each([
    ['video/google/veo-3.1-generate-preview', true],
    ['video/google/veo-3.1-fast-generate-preview', false],
  ] as const)('reconciles 720p references for %s and blocks manual changes to six seconds', async (key, remote) => {
    const veo: GenerationModelOption = {
      capabilities: { outputKind: 'video', personGenerationByMedia: true, referenceDurationSeconds: 8,
        supportsFirstFrame: true, supportsLastFrame: true, supportsReferenceImages: true },
      key: ModelKeySchema.parse(key), kind: 'video', displayName: 'Veo', hasConnection: true,
      ui: {
        defaults: { durationSeconds: 8, resolution: '720p' },
        fields: [{ key: 'durationSeconds', label: 'Duration', kind: 'integer', section: 'basic', min: 4, max: 8, step: 2 }],
      },
    }
    const node = makeVideoNode({ model: seedance20Model.key, prompt: 'Waves',
      params: { durationSeconds: 6, resolution: '720p' } })
    if (node.data.nodeType !== 'video_generation') throw new Error('Expected video fixture')
    const data = node.data
    const mediaSlots = { referenceImages: [mediaItem()] }
    const run = vi.fn(async () => ({ id: 'run' }))
    const onChangeNode = vi.fn()
    const reconcileParams = remote ? async () => ({ durationSeconds: 6, resolution: '720p' }) : undefined
    function view(current: typeof data) {
      const props = { node: { ...node, data: current }, id: node.id, t: translate, urlFor: defaultMediaUrlFor,
        models: [seedance20Model, veo], flows: { run, cancel: vi.fn() } }
      return <><GenerationComposer {...props} onChangeNode={onChangeNode} reconcileParams={reconcileParams} />
        <VideoGenerationCard {...props} selected /></>
    }
    const { rerender } = render(view({ ...data, mediaSlots }))
    const switched = { ...data, mediaSlots, model: veo.key, params: { durationSeconds: 8, resolution: '720p' } }
    fireEvent.click(screen.getByText('Veo'))
    await waitFor(() => { expect(onChangeNode).toHaveBeenCalledWith(switched) })
    rerender(view(switched))
    const button = screen.getByTestId<HTMLButtonElement>('node-run-button')
    expect(button.disabled).toBe(false)
    fireEvent.change(screen.getByLabelText('durationSeconds'), { target: { value: '6' } })
    const manual = { ...switched, params: data.params }
    expect(onChangeNode).toHaveBeenLastCalledWith(manual)
    rerender(view(manual))
    expect(screen.getAllByText('referenceImageDuration')).toHaveLength(2)
    expect(button.disabled).toBe(true)
    fireEvent.click(button)
    expect(run).not.toHaveBeenCalled()
    rerender(view({ ...manual, mediaSlots: { firstFrame: [mediaItem()] } }))
    expect(screen.queryByText('referenceImageDuration')).toBeNull()
    expect(button.disabled).toBe(false)
  })

  it('switches to a compatible connected model without removing a first frame or losing the prompt', () => {
    const node = makeVideoNode({ model: seedance20Model.key, prompt: 'Lighthouse', params: { durationSeconds: 15 } })
    if (node.data.nodeType !== 'video_generation') throw new Error('Expected video fixture')
    const mediaSlots = { firstFrame: [mediaItem()] }
    const onChangeNode = vi.fn()
    const current = { ...seedance20Model, capabilities: { outputKind: 'video' as const } }
    const target = { ...seedance15ProModel, capabilities: { outputKind: 'video' as const, supportsFirstFrame: true } }
    const withMedia = { ...node, data: { ...node.data, mediaSlots } }
    const composer = (models: GenerationModelOption[]) => <GenerationComposer id={node.id}
      node={withMedia} t={translate} urlFor={defaultMediaUrlFor}
      models={models} onChangeNode={onChangeNode} />
    const { rerender } = render(composer([current]))
    expect(onChangeNode).not.toHaveBeenCalled()
    expect(screen.getByText('noCompatible')).toBeTruthy()
    rerender(composer([current, target]))
    expect(onChangeNode).toHaveBeenCalledTimes(1)
    expect(onChangeNode.mock.calls[0]?.[0]).toMatchObject({
      model: target.key, mediaSlots, prompt: 'Lighthouse', params: { durationSeconds: 5 },
    })
  })

  it('applies edit and layer mode dependencies in one change', () => {
    const onChange = vi.fn()
    const { rerender } = render(<ModelControls t={translate} onChange={onChange} ui={seedance25Model.ui}
      values={{ ratio: '16:9', durationSeconds: 8 }} />)
    fireEvent.change(screen.getByLabelText('omniReferenceTaskType'), { target: { value: 'edit' } })
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ omniReferenceTaskType: 'edit', ratio: 'adaptive', durationSeconds: -1 })
    rerender(<ModelControls t={translate} onChange={onChange} ui={{
      defaults: { maxImages: 4, layerDecomposition: false },
      fields: [{ key: 'layerDecomposition', label: 'Layers', kind: 'boolean', section: 'basic' }],
    }}
      values={{ size: '2368x1776', background: 'opaque' }} />)
    fireEvent.click(screen.getByLabelText('layerDecomposition'))
    expect(onChange).toHaveBeenLastCalledWith({ layerDecomposition: true, size: 'auto', background: 'auto' })
  })

  it.each(['image_generation', 'local_upload'] as const)('确认后才将 %s 的标注图加入首帧，重名资产按 ID 区分', async nodeType => {
    const node = makeVideoNode({ model: seedance20Model.key })
    const original = newMediaObjectId()
    const marked = newMediaObjectId()
    const taskId = newGenTaskId()
    const annotation = { original, marks: [{
      kind: 'text' as const, size: 1, color: '#171717' as const, text: '示例', points: [{ x: 0, y: 0 }],
    }] }
    const media = { kind: 'image' as const, mimeType: 'image/png', mediaObjectId: marked }
    const source: CanvasNode = { ...makeImageNode(), data: nodeType === 'local_upload' ? {
      nodeType, title: 'Coast', media, uploadHistory: {
        versions: [{ ...media, mediaObjectId: original }, media], selected: 1, useAnnotated: true, annotations: [{ ...annotation, index: 1 }],
      },
    } : {
      nodeType, title: 'Coast', prompt: '', params: {}, mediaSlots: {}, mediaView: {
        versions: [{ taskId: newGenTaskId(), mediaIds: [original] }, { taskId, mediaIds: [marked], annotation }],
        selected: { taskId, index: 0 },
      },
    } }
    const onChangeNode = vi.fn()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    const { container } = render(<GenerationComposer id={node.id} node={node} nodes={[source]}
      t={translate} urlFor={defaultMediaUrlFor} onChangeNode={onChangeNode}
      models={[{ ...seedance20Model, capabilities: { outputKind: 'video', supportsFirstFrame: true, maxInputImages: 1 } }]}
      assets={async () => [{ title: 'Coast', id: marked }, { title: 'Coast', id: original }]} />)
    const dialog = container.querySelector('dialog')!
    dialog.showModal = () => { dialog.open = true }
    dialog.close = () => { dialog.open = false }
    fireEvent.click(screen.getAllByRole('button', { name: 'assetPicker' })[0]!)
    await waitFor(() => { expect(within(dialog).getAllByRole('button', { name: 'Coast' })).toHaveLength(2) })
    const choice = within(dialog).getAllByRole('button', { name: 'Coast' })[0]!
    fireEvent.click(choice)
    expect(confirm).toHaveBeenCalledWith('markWarning')
    expect(onChangeNode).not.toHaveBeenCalled()
    expect(dialog.open).toBe(true)
    fireEvent.click(choice)
    expect(onChangeNode).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      mediaSlots: { firstFrame: [expect.objectContaining({ source: { type: 'media_object', mediaObjectId: marked } })] },
    }))
  })

  it('counts a picked first frame against the shared image limit and releases it on removal', async () => {
    const node = makeVideoNode({ model: seedance20Model.key, prompt: 'Lighthouse' })
    const id = newMediaObjectId()
    const onChangeNode = vi.fn<(data: CanvasNode['data']) => void>()
    const models: GenerationModelOption[] = [{
      ...seedance20Model,
      capabilities: { outputKind: 'video', supportsFirstFrame: true, supportsLastFrame: true, maxInputImages: 1 },
    }]
    const composer = (data: CanvasNode['data']) => <GenerationComposer id={node.id} node={{ ...node, data }}
      t={translate} urlFor={defaultMediaUrlFor} models={models} onChangeNode={onChangeNode}
      assets={async () => [{ title: 'Coast', id }]} />
    const { container, rerender } = render(composer(node.data))
    const dialog = container.querySelector('dialog')!
    dialog.showModal = () => { dialog.open = true }
    dialog.close = () => { dialog.open = false }
    const uploads = () => screen.getAllByRole<HTMLButtonElement>('button', { name: 'upload' })
    expect(uploads()).toHaveLength(2)
    fireEvent.click(screen.getAllByRole('button', { name: 'assetPicker' })[0]!)
    fireEvent.click(await screen.findByRole('button', { name: 'Coast' }))
    const withFrame = onChangeNode.mock.calls[0]![0]
    expect(withFrame).toMatchObject({
      mediaSlots: { firstFrame: [{ order: 0, source: { type: 'media_object', mediaObjectId: id } }] },
    })
    expect(withFrame).not.toHaveProperty('mediaSlots.firstFrame.0.source.uploaded')
    rerender(composer(withFrame))
    expect(uploads().map(button => button.disabled)).toEqual([true])
    fireEvent.click(screen.getByRole('button', { name: 'remove' }))
    rerender(composer(onChangeNode.mock.calls[1]![0]))
    expect(uploads().map(button => button.disabled)).toEqual([false, false])
  })

  it.each([['旧港', '旧港口'], ['场景1', '场景10'], ['Bob', 'Bobby']])(
    'continues typing past @%s to bind @%s',
    (short, long) => {
      const node = makeVideoNode({ model: seedance20Model.key })
      const names = assetNames([
        { name: short, refKey: 'scene_1', type: 'scene' },
        { name: long, refKey: 'scene_2', type: 'scene' },
      ])
      let saved = node
      const editor = () => <AssetNamesContext.Provider value={names}>
        <GenerationComposer id={node.id} node={saved} t={translate} urlFor={defaultMediaUrlFor}
          models={[seedance20Model]} onChangeNode={data => { saved = { ...node, data } }} />
      </AssetNamesContext.Provider>
      const { rerender } = render(editor())
      const prompt = screen.getByLabelText<HTMLTextAreaElement>('prompt')
      let typed = ''
      for (const char of '@' + long) {
        typed += char
        fireEvent.change(prompt, { target: { value: prompt.value + char } })
        rerender(editor())
        expect(prompt.value).toBe(typed)
        if (typed === '@' + short) expect(saved.data).toMatchObject({ prompt: '@scene_1' })
      }
      expect(saved.data).toMatchObject({ prompt: '@scene_2' })
    },
  )

  it('shows the look name and saves its exact key after pasting into a prompt', () => {
    const node = makeVideoNode({ model: seedance20Model.key, prompt: '@var_iris-rain 夜景' })
    const onChangeNode = vi.fn()
    const names = assetNames([{ type: 'character', name: '林岚', refKey: 'char_iris',
      variantRefs: [{ title: '雨衣', refKey: 'var_iris-rain' }] }])
    render(<AssetNamesContext.Provider value={names}>
      <GenerationComposer id={node.id} node={node} t={translate} urlFor={defaultMediaUrlFor}
        models={[seedance20Model]} onChangeNode={onChangeNode} />
    </AssetNamesContext.Provider>)
    const prompt = screen.getByLabelText<HTMLTextAreaElement>('prompt')
    expect(prompt.value).toBe('@林岚 · 雨衣 夜景')
    fireEvent.change(prompt, { target: { value: '港口 @林岚 · 雨衣' } })
    expect(onChangeNode).toHaveBeenCalledWith(expect.objectContaining({ prompt: '港口 @var_iris-rain' }))
  })

  it('keeps a shorter scene reference when punctuation changes after the prompt', () => {
    const node = makeVideoNode({ model: seedance20Model.key, prompt: '@scene_1口岸' })
    const onChangeNode = vi.fn()
    const names = assetNames([
      { name: '旧港', refKey: 'scene_1', type: 'scene' },
      { name: '旧港口', refKey: 'scene_2', type: 'scene' },
    ])
    render(<AssetNamesContext.Provider value={names}>
      <GenerationComposer id={node.id} node={node} t={translate} urlFor={defaultMediaUrlFor}
        models={[seedance20Model]} onChangeNode={onChangeNode} />
    </AssetNamesContext.Provider>)
    const prompt = screen.getByLabelText<HTMLTextAreaElement>('prompt')
    expect(prompt.value).toBe('@「旧港」口岸')
    fireEvent.change(prompt, { target: { value: prompt.value + '。' } })
    expect(onChangeNode).toHaveBeenCalledWith(expect.objectContaining({ prompt: '@scene_1口岸。' }))
    expect(names.encode('@旧港口岸').text).toBe('@scene_2岸')
  })

  it('edits named references while retaining stored keys across renames', () => {
    const node = makeVideoNode({ model: seedance20Model.key, prompt: '@scene_1' })
    const onChangeNode = vi.fn()
    const editor = (name: string) => <AssetNamesContext.Provider value={assetNames([{ name, refKey: 'scene_1', type: 'scene' }])}>
      <GenerationComposer id={node.id} node={node} t={translate} urlFor={defaultMediaUrlFor}
        models={[seedance20Model]} onChangeNode={onChangeNode} />
    </AssetNamesContext.Provider>
    const { rerender } = render(editor('旧港口'))
    const prompt = screen.getByLabelText<HTMLTextAreaElement>('prompt')
    expect(prompt.value).toBe('@旧港口')
    fireEvent.change(prompt, { target: { value: '夜幕中的@旧港口' } })
    expect(onChangeNode).toHaveBeenCalledWith(expect.objectContaining({ prompt: '夜幕中的@scene_1' }))
    rerender(editor('码头'))
    expect(prompt.value).toBe('@码头')
  })

  it('blocks submission while pasting and leaves the draft intact after an upload failure', async () => {
    const node = makeVideoNode({ model: seedance20Model.key, prompt: 'Lighthouse' })
    const onChangeNode = vi.fn()
    const flows = { run: vi.fn(), cancel: vi.fn() }
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('offline'))
    render(<GenerationComposer id={node.id} node={node} t={translate} urlFor={defaultMediaUrlFor}
      models={[seedance20Model]} flows={flows} onChangeNode={onChangeNode} />)
    const run = screen.getByTestId<HTMLButtonElement>('node-run-button')
    const prompt = screen.getByLabelText<HTMLTextAreaElement>('prompt')
    expect(run.disabled).toBe(false)
    fireEvent.paste(prompt, { clipboardData: { files: [new File(['test'], 'frame.png', { type: 'image/png' })] } })
    expect(run.disabled).toBe(true)
    expect(await screen.findByText('mediaImportFailed', { selector: 'form > p' })).toBeTruthy()
    expect(run.disabled).toBe(false)
    expect(prompt.value).toBe('Lighthouse')
    expect(onChangeNode).not.toHaveBeenCalled()
  })

  it('wires videoNodeDefinition.composer, switches models with param reconciliation, and reuses for image_generation', () => {
    expect(videoNodeDefinition.composer).toBe(GenerationComposer)

    const onChangeNode = vi.fn()
    const videoNode = makeVideoNode({
      prompt: 'Drone shot across neon skyline',
      model: seedance20Model.key,
      params: { durationSeconds: 15, ratio: '9:16', resolution: '1080p', webSearch: true },
    })

    render(
      <GenerationComposer
        id={videoNode.id}
        node={videoNode}
        urlFor={defaultMediaUrlFor}
        t={translate}
        models={[seedance20Model, seedance15ProModel, seedreamImageModel]}
        onChangeNode={onChangeNode}
      />,
    )

    const choices = document.querySelectorAll<HTMLButtonElement>('[data-model-key]')
    expect(Array.from(choices, button => button.dataset.modelKey)).toEqual([seedance20Model.key, seedance15ProModel.key])
    fireEvent.click(choices[1]!)
    expect(onChangeNode).toHaveBeenCalledWith(expect.objectContaining({
      nodeType: 'video_generation',
      model: seedance15ProModel.key,
      params: {
        durationSeconds: 5,
        ratio: '9:16',
        resolution: '720p',
        generateAudio: true,
        cameraFixed: false,
        serviceTier: 'default',
      },
    }))

    cleanup()

    const imageNode = makeImageNode({ model: seedreamImageModel.key })
    render(
      <GenerationComposer
        id={imageNode.id}
        node={imageNode}
        urlFor={defaultMediaUrlFor}
        t={translate}
        models={[seedance20Model, seedreamImageModel]}
        onChangeNode={onChangeNode}
      />,
    )

    expect(document.querySelectorAll('[data-model-key]')).toHaveLength(1)
    expect(screen.getByLabelText('model').textContent).toBe(seedreamImageModel.displayName)
    expect(screen.getByLabelText('size')).toBeTruthy()
    expect(screen.getByTestId('param-slider-value-guidanceScale').textContent).toBe('7.5')
  })

  it('calls ctx.flows.run({ nodeId }) and cancel(runId), stays busy after acceptance, and displays localized hints', async () => {
    const run = vi.fn(async () => ({ id: 'run-video-1' }))
    const cancel = vi.fn(async () => {})
    const flows: CanvasFlowActions = { run, cancel }

    const emptyPromptNode = makeVideoNode({ model: seedance20Model.key, prompt: '' })
    const { rerender } = render(
      <GenerationComposer
        id={emptyPromptNode.id}
        node={emptyPromptNode}
        urlFor={defaultMediaUrlFor}
        t={translate}
        models={[seedance20Model]}
        flows={flows}
      />,
    )
    expect(screen.getByPlaceholderText('composeVideo')).toBeTruthy()
    expect(screen.getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(true)

    const noConnModel: GenerationModelOption = { ...seedance20Model, hasConnection: false }
    const readyNode = makeVideoNode({
      model: seedance20Model.key,
      prompt: 'Slow pan across sunlit bamboo forest',
      params: { durationSeconds: 6, ratio: '16:9', resolution: '720p' },
    })
    rerender(
      <GenerationComposer
        id={readyNode.id}
        node={readyNode}
        urlFor={defaultMediaUrlFor}
        t={translate}
        models={[noConnModel]}
        flows={flows}
      />,
    )
    expect(screen.getByTestId('inspector-no-connection').textContent).toBe('noConnection')
    expect(screen.getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(true)

    rerender(
      <GenerationComposer
        id={readyNode.id}
        node={readyNode}
        urlFor={defaultMediaUrlFor}
        t={translate}
        models={[seedance20Model]}
        flows={flows}
      />,
    )
    const runButton = screen.getByTestId<HTMLButtonElement>('node-run-button')
    expect(runButton.disabled).toBe(false)
    fireEvent.click(runButton)
    await waitFor(() => {
      expect(run).toHaveBeenCalledWith({ nodeId: readyNode.id })
    })

    // Without injecting runtime via rerender, accepted run must stay busy and expose Cancel to prevent double submit.
    await waitFor(() => {
      expect(screen.getByTestId('inspector-status').textContent).toBe('running')
      expect(screen.queryByTestId('node-run-button')).toBeNull()
      expect(screen.getByTestId<HTMLButtonElement>('node-cancel-button').disabled).toBe(false)
    })
    fireEvent.click(screen.getByTestId('node-cancel-button'))
    await waitFor(() => {
      expect(cancel).toHaveBeenCalledWith('run-video-1')
    })
    // Until a settled runtime arrives, Cancel stays disabled and Run does not reappear.
    await waitFor(() => {
      expect(screen.getByTestId('inspector-status').textContent).toBe('cancelling')
      expect(screen.queryByTestId('node-run-button')).toBeNull()
      expect(screen.getByTestId<HTMLButtonElement>('node-cancel-button').disabled).toBe(true)
    })

    rerender(
      <GenerationComposer
        id={readyNode.id}
        node={readyNode}
        urlFor={defaultMediaUrlFor}
        t={translate}
        models={[seedance20Model]}
        runtime={{ runId: 'run-video-1', status: 'cancelled' }}
        flows={flows}
      />,
    )
    await waitFor(() => {
      expect(screen.getByTestId('node-run-button')).toBeTruthy()
    })

    const failingRun = vi.fn(async () => {
      const error = Object.assign(new Error('missing connection'), { code: 'HUA_GEN_CONNECTION_MISSING' })
      throw error
    })
    const failingFlows: CanvasFlowActions = {
      run: failingRun,
      cancel: vi.fn(async () => {}),
    }
    rerender(
      <GenerationComposer
        id={readyNode.id}
        node={readyNode}
        urlFor={defaultMediaUrlFor}
        t={translate}
        models={[seedance20Model]}
        flows={failingFlows}
      />,
    )
    fireEvent.click(screen.getByTestId('node-run-button'))
    await waitFor(() => {
      expect(screen.getByTestId('inspector-error').textContent).toBe('noConnection')
    })

    expect(localizeGenerationError('HUA_GEN_INVALID_CONFIG', translate, true)).toBe('invalidParams')
    expect(localizeGenerationError('HUA_GEN_MODEL_NOT_FOUND', translate, true)).toBe('modelUnavailable')
  })

  it.each(['image', 'video'] as const)('says a removed %s model is unavailable, blocks the run and switches to another model', async kind => {
    const next = kind === 'video' ? seedance20Model : seedreamImageModel
    const node = (kind === 'video' ? makeVideoNode : makeImageNode)({ model: `${kind}/river/gone`, prompt: '清晨的河面' })
    const run = vi.fn(async () => ({ id: 'run' }))
    const onChangeNode = vi.fn()
    const props = { id: node.id, t: translate, urlFor: defaultMediaUrlFor, flows: { run, cancel: async () => {} }, onChangeNode }
    const view = render(<GenerationComposer {...props} node={node} models={[next]} />)
    expect(screen.getByTestId('inspector-model-unavailable').textContent).toBe('modelUnavailable')
    expect(screen.queryByTestId('inspector-missing-model')).toBeNull()
    expect(screen.getByRole('button', { name: 'model' }).textContent).toContain('modelGone')
    expect(screen.getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(true)
    fireEvent.click(view.container.querySelector(`[data-model-key="${next.key}"]`)!)
    await waitFor(() => { expect(onChangeNode).toHaveBeenCalledWith(expect.objectContaining({ model: next.key, prompt: '清晨的河面' })) })
    // 模型目录还没有加载时不提示。
    view.rerender(<GenerationComposer {...props} node={node} models={[]} />)
    expect(screen.queryByTestId('inspector-model-unavailable')).toBeNull()
    expect(run).not.toHaveBeenCalled()
  })

  it.each(['image', 'video'] as const)('marks an empty %s card whose model was removed and leaves finished results alone', kind => {
    const make = kind === 'video' ? makeVideoNode : makeImageNode
    const node = make({ model: `${kind}/river/gone`, prompt: '清晨的河面' })
    const { render: Card } = createDefaultNodeUiRegistry().get(node.data.nodeType)!
    const props = { selected: false, urlFor: defaultMediaUrlFor, t: translate, models: [seedance20Model] }
    const view = render(<Card {...props} id={node.id} node={node} />)
    expect(view.getByRole('alert').textContent).toBe('modelUnavailable')
    const mediaId = newMediaObjectId()
    const done = { ...node, data: { ...node.data, mediaView: { versions: [{ taskId: newGenTaskId(), mediaIds: [mediaId] }] } } } as typeof node
    view.rerender(<Card {...props} id={done.id} node={done} />)
    expect(view.queryByRole('alert')).toBeNull()
    expect(view.container.innerHTML).toContain(mediaId)
  })

  it.each([
    ['submitting', true, 'modelPendingReceipt', true],
    ['running', true, 'modelAccepted', false],
    ['running', false, 'modelCloudAccepted', false],
    ['downloading', false, 'modelCloudDownload', true],
  ] as const)('matches the %s action on the video card and composer during %s BYOK pause', (status, byok, hint, disabled) => {
    const node = makeVideoNode({ model: seedance20Model.key, prompt: '云雾散开' })
    const cancel = vi.fn(async () => {})
    const props = {
      id: node.id, node, t: translate, selected: true, urlFor: defaultMediaUrlFor,
      flows: { cancel, run: async () => ({ id: 'run' }) }, models: [seedance20Model],
      runtime: {
        runId: 'run', status, byok, modelDisplay: { revision: 1, unavailable: true },
        ...(!byok && { cloudDisplay: { phase: status, revision: 1 } }),
      },
    }
    render(<><VideoGenerationCard {...props} /><GenerationComposer {...props} /></>)
    expect(screen.getAllByText(hint)).toHaveLength(2)
    for (const id of ['video-card-cancel-button', 'node-cancel-button']) {
      const action = screen.getByTestId<HTMLButtonElement>(id)
      expect(action.disabled).toBe(disabled)
      if (!disabled) expect(action.textContent).toBe(byok ? 'stopTracking' : 'cancel')
      fireEvent.click(action)
    }
    expect(cancel).toHaveBeenCalledTimes(disabled ? 0 : 2)
  })

  it('enforces shared model/connection/param validation and supports cancellation on VideoGenerationCard', async () => {
    const run = vi.fn(async () => ({ id: 'run-card-42' }))
    const cancel = vi.fn(async () => {})
    const flows: CanvasFlowActions = { run, cancel }
    const node = makeVideoNode({
      model: seedance20Model.key,
      prompt: 'Ocean waves breaking at golden hour',
      params: { durationSeconds: 5 },
    })

    const noConnModel: GenerationModelOption = { ...seedance20Model, hasConnection: false }
    const { rerender } = render(
      <VideoGenerationCard
        id={node.id}
        node={node}
        selected
        urlFor={defaultMediaUrlFor}
        t={translate}
        models={[noConnModel]}
        flows={flows}
      />,
    )
    expect(screen.getByTestId('video-card-no-connection').textContent).toBe('noConnection')
    expect(screen.queryByTestId('video-card-run-button')).toBeNull()
    expect(run).not.toHaveBeenCalled()

    const invalidNode = makeVideoNode({
      model: seedance20Model.key,
      prompt: 'Ocean waves breaking at golden hour',
      params: { durationSeconds: 99 },
    })
    rerender(
      <VideoGenerationCard
        id={invalidNode.id}
        node={invalidNode}
        selected
        urlFor={defaultMediaUrlFor}
        t={translate}
        models={[seedance20Model]}
        flows={flows}
      />,
    )
    expect(screen.getByTestId('video-card-invalid-params').textContent).toBe('invalidParams')
    expect(screen.queryByTestId('video-card-run-button')).toBeNull()
    expect(run).not.toHaveBeenCalled()

    rerender(
      <VideoGenerationCard
        id={node.id}
        node={node}
        selected
        urlFor={defaultMediaUrlFor}
        t={translate}
        models={[seedance20Model]}
        flows={flows}
        runtime={{ runId: 'run-card-42', status: 'running' }}
      />,
    )

    await waitFor(() => {
      expect(screen.queryByTestId('video-card-run-button')).toBeNull()
      expect(screen.getByTestId<HTMLButtonElement>('video-card-cancel-button').disabled).toBe(false)
    })

    fireEvent.click(screen.getByTestId('video-card-cancel-button'))
    await waitFor(() => {
      expect(cancel).toHaveBeenCalledWith('run-card-42')
    })
    await waitFor(() => {
      expect(screen.queryByTestId('video-card-run-button')).toBeNull()
      expect(screen.getByTestId<HTMLButtonElement>('video-card-cancel-button').disabled).toBe(true)
    })

    rerender(
      <VideoGenerationCard
        id={node.id}
        node={node}
        selected
        urlFor={defaultMediaUrlFor}
        t={translate}
        models={[seedance20Model]}
        runtime={{ runId: 'run-card-42', status: 'cancelled' }}
        flows={flows}
      />,
    )
    await waitFor(() => {
      expect(screen.queryByTestId('video-card-cancel-button')).toBeNull()
    })
  })

  it('recognizes ui.frame across Veo 3.1/Fast switching, Imagen 4 submission, and deduplicates Seedance controls', () => {
    const veo31Ui: ModelParamsUi = {
      defaults: { aspectRatio: '16:9', durationSeconds: 8, resolution: '720p' },
      frame: {
        ratioKey: 'aspectRatio',
        ratios: [{ label: '16:9', value: '16:9' }, { label: '9:16', value: '9:16' }],
        resolutionKey: 'resolution',
        resolutions: [{ label: '720p', value: '720p' }, { label: '1080p', value: '1080p' }, { label: '4k', value: '4k' }],
      },
      fields: [
        { key: 'durationSeconds', label: 'Duration', kind: 'integer', section: 'basic', min: 4, max: 8, step: 2 },
      ],
    }
    const veo31FastUi: ModelParamsUi = { ...veo31Ui }
    const imagen4Ui: ModelParamsUi = {
      defaults: { aspectRatio: '1:1', imageSize: '1K', count: 1, personGeneration: 'allow_adult' },
      frame: {
        ratioKey: 'aspectRatio',
        ratios: ['1:1', '3:4', '4:3', '9:16', '16:9'].map(value => ({ label: value, value })),
        resolutionKey: 'imageSize',
        resolutions: [{ label: '1K', value: '1K' }, { label: '2K', value: '2K' }],
      },
      fields: [
        { key: 'count', label: 'Count', kind: 'integer', section: 'basic', min: 1, max: 4, step: 1, defaultValue: 1 },
      ],
    }
    const seedanceWithFrameUi: ModelParamsUi = {
      ...seedance20Model.ui,
      frame: {
        ratioKey: 'ratio',
        ratios: [{ label: '16:9', value: '16:9' }, { label: '9:16', value: '9:16' }],
        resolutionKey: 'resolution',
        resolutions: [{ label: '720p', value: '720p' }, { label: '1080p', value: '1080p' }],
      },
    }

    const veoInput = { aspectRatio: '9:16', resolution: '4k', durationSeconds: 8 }

    // Switching Veo 3.1 -> Veo 3.1 Fast preserves both aspectRatio and resolution declared in ui.frame.
    const switched = reconcileModelParams(veoInput, veo31FastUi)
    expect(switched).toEqual(veoInput)
    expect(validateModelParams(switched, veo31FastUi).valid).toBe(true)

    // ModelParamsForm renders frame selectors for Veo 3.1.
    const onChange = vi.fn()
    const { container, rerender } = render(
      <ModelParamsForm
        ui={veo31Ui}
        values={veoInput}
        t={translate}
        onChange={onChange}
      />,
    )
    expect(container.querySelectorAll('[data-param-key="aspectRatio"]')).toHaveLength(1)
    expect(container.querySelectorAll('[data-param-key="resolution"]')).toHaveLength(1)
    expect(container.querySelector<HTMLSelectElement>('[data-param-key="aspectRatio"] select')?.value).toBe('9:16')
    expect(container.querySelector<HTMLSelectElement>('[data-param-key="resolution"] select')?.value).toBe('4k')

    // Seedance declares ratio & resolution in both ui.fields and ui.frame -> must deduplicate.
    const seedanceFields = resolveEffectiveParamFields(seedanceWithFrameUi)
    expect(seedanceFields.filter(field => field.key === 'ratio')).toHaveLength(1)
    expect(seedanceFields.filter(field => field.key === 'resolution')).toHaveLength(1)
    rerender(
      <ModelParamsForm
        ui={seedanceWithFrameUi}
        values={{ durationSeconds: 5, ratio: '16:9', resolution: '720p' }}
        t={translate}
        onChange={onChange}
      />,
    )
    expect(container.querySelectorAll('[data-param-key="ratio"]')).toHaveLength(1)
    expect(container.querySelectorAll('[data-param-key="resolution"]')).toHaveLength(1)

    // Imagen 4 frame params (imageSize & aspectRatio) are preserved by collectValidatedModelParams.
    const imagenInput = { aspectRatio: '16:9', imageSize: '2K', count: 2 }
    const collected = collectValidatedModelParams(imagenInput, imagen4Ui)
    expect(collected).toEqual(imagenInput)
  })

  it('obeys FLW start order when a late run A receipt resolves after run B is already running', async () => {
    const nodeId = newNodeId()
    const store = createNodeRuntimeStore()
    let clock = 1_000
    let seq = 0
    const runStatus = new Map<string, { nodeId: typeof nodeId; status: 'running' | 'cancelled'; createdAt: number; updatedAt: number }>()
    const latestRunByNode = new Map<string, string>()

    const startFlowRun = (targetNodeId: typeof nodeId) => {
      const id = `run-${++seq}`
      const now = ++clock
      runStatus.set(id, { nodeId: targetNodeId, status: 'running', createdAt: now, updatedAt: now })
      latestRunByNode.set(targetNodeId, id)
      store.setRemote(
        targetNodeId,
        { runId: id, status: 'running', createdAt: now, updatedAt: now },
        { source: 'live', syncEpoch: 1 },
      )
      return { id, createdAt: now }
    }

    const cancelFlowRun = (runId: string) => {
      const entry = runStatus.get(runId)
      if (!entry) return
      const now = ++clock
      entry.status = 'cancelled'
      entry.updatedAt = now
      store.setRemote(
        entry.nodeId,
        { runId, status: 'cancelled', createdAt: entry.createdAt, updatedAt: now },
        { source: 'live', syncEpoch: 1 },
      )
    }

    let resolveRunA: ((handle: CanvasFlowRunHandle) => void) | undefined
    let runAId: string | undefined
    const cancelled: string[] = []
    const wrapped = store.wrapFlows({
      run: ({ nodeId: targetNodeId }) => {
        const runA = startFlowRun(targetNodeId)
        runAId = runA.id
        return new Promise<CanvasFlowRunHandle>(resolve => {
          resolveRunA = resolve
        })
      },
      cancel: async runId => {
        cancelled.push(runId)
        cancelFlowRun(runId)
      },
    })

    const pendingA = wrapped.run({ nodeId })
    expect(runAId).toBeDefined()

    // Newer run B starts on the same node before A's receipt returns.
    const runB = startFlowRun(nodeId)
    expect(latestRunByNode.get(nodeId)).toBe(runB.id)

    // Late receipt for A resolves (even without createdAt, A was already superseded by B).
    resolveRunA?.({ id: runAId! })
    await pendingA

    expect(store.get(nodeId)?.runId).toBe(runB.id)
    expect(store.get(nodeId)?.status).toBe('running')

    // Cancelling the active UI run cancels B, not A, and delivers B's terminal state.
    await wrapped.cancel(store.get(nodeId)!.runId!)
    expect(cancelled).toEqual([runB.id])
    expect(runStatus.get(runB.id)?.status).toBe('cancelled')
    expect(runStatus.get(runAId!)?.status).toBe('running')
    expect(store.get(nodeId)?.runId).toBe(runB.id)
    expect(store.get(nodeId)?.status).toBe('cancelled')
  })
})
