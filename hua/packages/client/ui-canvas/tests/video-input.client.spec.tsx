// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ModelKeySchema, type CanvasEdge, type CanvasNode, type NodeMediaSlots } from '@hua/contracts'
import { newEdgeId, newGenTaskId, newMediaObjectId, newNodeId, newSlotItemId, type NodeId } from '@hua/ids'
import { missingContinuationStart, videoSourceName } from '../src/client/continuation.ts'
import { GenerationComposer } from '../src/client/generation-composer.tsx'
import { generationReadiness } from '../src/client/generation-readiness.ts'
import { defaultMediaUrlFor, type CanvasTranslate } from '../src/client/node-registry.ts'
import type { GenerationModelOption, ModelMediaCapabilities } from '../src/types.ts'
import type { VideoInputChange } from '../src/video-input.ts'

afterEach(() => { cleanup(); vi.useRealTimers() })

const translate: CanvasTranslate = (key, params = {}) =>
  [key, ...Object.values(params)].join(' ')
const both: ModelMediaCapabilities = {
  outputKind: 'video', supportsFirstFrame: true, supportsLastFrame: true, supportsReferenceImages: true,
  supportsReferenceVideos: true, supportsReferenceAudio: true,
}
const model = (capabilities: ModelMediaCapabilities, key = 'video/test'): GenerationModelOption => ({
  key: ModelKeySchema.parse(key), kind: 'video', displayName: key, ui: { defaults: {}, fields: [] }, capabilities,
})
const uploaded = () => ({
  id: newSlotItemId(), order: 0, required: true, source: { type: 'media_object' as const, mediaObjectId: newMediaObjectId() },
})
const from = (nodeId: NodeId) => ({ id: newSlotItemId(), order: 0, required: true, source: { type: 'node_output' as const, nodeId } })

function video(title: string, mediaSlots: NodeMediaSlots = {}, done = false): CanvasNode {
  return {
    id: newNodeId(), createdBy: 'person', frame: { position: { x: 0, y: 0 } },
    data: {
      nodeType: 'video_generation', title, prompt: 'Waves', model: ModelKeySchema.parse('video/test'), params: {}, mediaSlots,
      mediaView: { versions: done ? [{ taskId: newGenTaskId(), mediaIds: [newMediaObjectId()] }] : [] },
    },
  }
}

function form(node: CanvasNode, options: { nodes?: CanvasNode[]; edges?: CanvasEdge[]; capabilities?: ModelMediaCapabilities } = {}) {
  const change = vi.fn<(value: VideoInputChange) => Promise<void>>().mockResolvedValue(undefined)
  const prefer = vi.fn()
  render(<GenerationComposer id={node.id} node={node} nodes={[node, ...options.nodes ?? []]} edges={options.edges} t={translate}
    urlFor={defaultMediaUrlFor} models={[model(options.capabilities ?? both)]} onChangeNode={vi.fn()} disconnect={vi.fn()}
    onChangeVideoInput={change} onPreferVideoMode={prefer} />)
  return { change, prefer }
}

describe('video media form', () => {
  it('retries video references and picker covers independently and falls back to the original video', () => {
    vi.useFakeTimers()
    const source = video('Shot A', {}, true)
    const reference = uploaded()
    form(video('B', { referenceVideos: [reference] }), { nodes: [source] })
    const slot = document.querySelector<HTMLElement>('[data-media-slot="referenceVideos"]')!
    const dialog = document.querySelector('dialog')!
    dialog.showModal = () => { dialog.open = true }
    fireEvent.click(within(slot).getByRole('button', { name: 'assetPicker' }))
    const selected = slot.querySelector('img')!
    const choice = dialog.querySelector('img')!
    expect(selected.src).toContain('?v=poster')
    expect(choice.src).toContain('?v=poster')
    fireEvent.error(selected)
    fireEvent.error(choice)
    expect(slot.querySelector('[aria-busy="true"]')).toBeTruthy()
    act(() => { vi.advanceTimersByTime(1000) })
    const recovered = dialog.querySelector('img')!
    expect(recovered).not.toBe(choice)
    expect(recovered.src).toBe(choice.src)
    fireEvent.load(recovered)
    for (const delay of [3000, 10000]) {
      fireEvent.error(slot.querySelector('img')!)
      act(() => { vi.advanceTimersByTime(delay) })
    }
    fireEvent.error(slot.querySelector('img')!)
    expect(slot.querySelector('video')?.getAttribute('src')).toBe(defaultMediaUrlFor(reference.source.mediaObjectId))
    expect(dialog.querySelector('img')).toBe(recovered)
  })

  it('switches mode, swaps frames, and turns one image into a reference', () => {
    const first = uploaded()
    const last = uploaded()
    const { change, prefer } = form(video('B', { firstFrame: [first], lastFrame: [last] }))
    expect(screen.getByRole('button', { name: 'videoFramesMode' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'videoReferencesMode' }))
    expect(prefer).toHaveBeenCalledWith('references')
    expect(change).toHaveBeenLastCalledWith({ kind: 'mode', mode: 'references' })
    fireEvent.click(screen.getByRole('button', { name: 'swapFrames' }))
    expect(change).toHaveBeenLastCalledWith({ kind: 'frame', slot: 'firstFrame', itemId: last.id })
    const frame = within(screen.getByRole('group', { name: 'slotFirstFrame' }))
    expect(frame.queryByRole('combobox')).toBeNull()
    fireEvent.click(frame.getByRole('button', { name: 'mediaUse' }))
    fireEvent.click(frame.getByRole('button', { name: 'slotReferenceImages', hidden: true }))
    expect(change).toHaveBeenLastCalledWith({ kind: 'reference', itemId: first.id })
  })

  it('only remembers the mode while the node has no media', () => {
    const { change, prefer } = form(video('B'))
    fireEvent.click(screen.getByRole('button', { name: 'videoReferencesMode' }))
    expect(prefer).toHaveBeenCalledWith('references')
    expect(change).not.toHaveBeenCalled()
  })

  it('numbers unnamed videos across locales without exposing internal identifiers', () => {
    const nodes = [video('生成视频'), video('Generate video'), video(' '), video('港口')]
    expect(nodes.map(node => videoSourceName(node.id, nodes, translate))).toEqual([
      'numberedVideo 1', 'numberedVideo 2', 'numberedVideo 3', '港口',
    ])
  })

  it('names the continued video and exchanges it with a reference video', () => {
    const source = video('Shot A', {}, true)
    const target = video('B')
    const edge: CanvasEdge = { id: newEdgeId(), kind: 'continuation', source: source.id, target: target.id }
    const continued = form(target, { nodes: [source], edges: [edge] })
    expect(screen.getByRole('group', { name: 'continuationOf Shot A' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'useReferenceVideo' }))
    expect(continued.change).toHaveBeenCalledWith({ kind: 'uncontinue' })
    cleanup()
    const referenced = form(video('B', { referenceVideos: [from(source.id)] }), { nodes: [source] })
    fireEvent.click(screen.getByRole('button', { name: 'useContinuation' }))
    expect(referenced.change).toHaveBeenCalledWith({ kind: 'continue', source: source.id })
  })

  it('keeps other media visible in frame mode with a way back into a frame', () => {
    const spare = uploaded()
    const { change } = form(video('B', { firstFrame: [uploaded()], referenceImages: [spare] }))
    const others = screen.getByRole('group', { name: 'otherMediaHint' })
    fireEvent.click(within(others).getByRole('button', { name: 'mediaUse' }))
    fireEvent.click(within(others).getByRole('button', { name: 'slotLastFrame', hidden: true }))
    expect(change).toHaveBeenCalledWith({ kind: 'frame', slot: 'lastFrame', itemId: spare.id })
  })

  it('reports a change that could not be saved', async () => {
    const { change } = form(video('B', { firstFrame: [uploaded()] }))
    change.mockRejectedValueOnce(new Error('offline'))
    fireEvent.click(screen.getByRole('button', { name: 'videoReferencesMode' }))
    await waitFor(() => { expect(screen.getAllByRole('alert').some(item => item.textContent === 'failed')).toBe(true) })
  })
})

describe('media the model cannot use', () => {
  it.each<[NodeMediaSlots, ModelMediaCapabilities, string]>([
    [{ firstFrame: [uploaded()] }, { outputKind: 'video' }, 'unsupportedFirstFrame'],
    [{ lastFrame: [uploaded()] }, { outputKind: 'video', supportsFirstFrame: true }, 'unsupportedLastFrame'],
    [{ referenceImages: [uploaded()] }, { outputKind: 'video' }, 'unsupportedReferenceImages'],
    [{ referenceVideos: [uploaded()] }, { outputKind: 'video' }, 'unsupportedReferenceVideos'],
    [{ referenceAudios: [uploaded()] }, { outputKind: 'video' }, 'unsupportedReferenceAudios'],
    [{ referenceImages: [uploaded(), uploaded()] }, { ...both, maxReferenceImages: 1 }, 'tooManyMedia'],
  ])('explains %#', (slots, capabilities, reason) => {
    expect(generationReadiness(video('B', slots), [model(capabilities)], null)?.mediaIssue).toBe(reason)
  })

  it('explains a continuation the model cannot open on', () => {
    const source = video('A')
    const target = video('B')
    const edge: CanvasEdge = { id: newEdgeId(), kind: 'continuation', source: source.id, target: target.id }
    const readiness = generationReadiness(target, [model({ outputKind: 'video' })], null, [source, target], [edge])
    expect(readiness?.mediaIssue).toBe('unsupportedContinuation')
    expect(readiness?.canRun).toBe(false)
  })
})

describe('missingContinuationStart', () => {
  it('starts at the first shot of the chain without a video', () => {
    const [a, b, c, d] = [video('A', {}, true), video('B'), video('C'), video('D')] as const
    const nodes = [a, b, c, d]
    const link = (source: CanvasNode, target: CanvasNode): CanvasEdge =>
      ({ id: newEdgeId(), kind: 'continuation', source: source.id, target: target.id })
    const edges = [link(a, b), link(b, c), link(c, d)]
    const get = (id: NodeId) => nodes.find(node => node.id === id)
    expect(missingContinuationStart(d.id, get, edges)).toBe(b.id)
    expect(missingContinuationStart(b.id, get, edges)).toBeUndefined()
  })
})
