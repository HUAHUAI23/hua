// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import * as Y from 'yjs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CanvasNode, NodeMediaView, SelectedOutput } from '@hua/contracts'
import { newGenTaskId, newMediaObjectId, newNodeId } from '@hua/ids'
import { GenerationComposer } from '../src/client/generation-composer.tsx'
import { Mirror } from '../src/client/mirror.ts'
import { defaultMediaUrlFor, type CanvasTranslate } from '../src/client/node-registry.ts'
import { UploadGallery, VersionGallery } from '../src/client/version-gallery.tsx'
import {
  buildNodeVersionGallery,
  buildVersionViewerRequest,
  formatVersionLabel,
  resolveEffectiveMediaId,
  versionSelectionKey,
} from '../src/client/version-gallery-model.ts'

afterEach(() => {
  cleanup()
})

const dict: Record<string, string> = {
  prompt: 'Prompt',
  model: 'Model',
  run: 'Run',
  cancel: 'Cancel',
  missing: 'Enter a prompt.',
  noModel: 'No image model available.',
  noVideoModel: 'No video model available.',
  selectModel: 'Select a model',
  missingModel: 'Select a model to run.',
  invalidParams: 'Check model parameters before running.',
  noConnection: 'No available model connection.',
  selectVersion: 'Switch to',
  versionSelectFailed: 'Could not switch output version.',
  thumbUnavailable: 'Thumbnail unavailable',
  videoOutput: 'Video',
  imageOutput: 'Image',
}

const t: CanvasTranslate = (key: string): string => dict[key] ?? key

function makeGenerationNode(
  nodeType: 'image_generation' | 'video_generation',
  mediaView: NodeMediaView,
  title = nodeType === 'video_generation' ? 'Shot 01' : 'Concept Art',
): CanvasNode {
  return {
    id: newNodeId(),
    frame: { position: { x: 0, y: 0 }, size: { width: 280, height: 240 } },
    createdBy: 'person',
    data: {
      nodeType,
      title,
      prompt: 'A quiet harbor at dusk',
      params: {},
      mediaSlots: {},
      mediaView,
    },
  }
}

it.each(['keepPrompt', 'viewPrompt'] as const)('keeps a focused local prompt until the user chooses %s', choice => {
  const node = makeGenerationNode('image_generation', { versions: [] })
  if (node.data.nodeType !== 'image_generation') throw new Error('Expected an image node')
  const onChangeNode = vi.fn()
  const composer = (current: CanvasNode) => <GenerationComposer id={node.id} node={current} urlFor={defaultMediaUrlFor}
    t={t} onChangeNode={onChangeNode} />
  const view = render(composer(node))
  const field = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Prompt' })
  fireEvent.focus(field)
  fireEvent.change(field, { target: { value: 'Local' } })
  view.rerender(composer({ ...node, data: { ...node.data, prompt: 'Local' } }))
  const latest = { ...node.data, prompt: 'Remote', params: { count: 2 } }
  view.rerender(composer({ ...node, data: latest }))
  expect(field.value).toBe('Local')
  expect(view.getByText('Remote')).toBeTruthy()
  fireEvent.change(field, { target: { value: 'Local draft' } })
  fireEvent.blur(field)
  expect(onChangeNode).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: choice }))
  expect(view.queryByText('newerPrompt')).toBeNull()
  if (choice === 'keepPrompt') {
    expect(onChangeNode).toHaveBeenLastCalledWith({ ...latest, prompt: 'Local draft' })
    expect(field.value).toBe('Local draft')
  } else {
    expect(onChangeNode).toHaveBeenCalledTimes(1)
    expect(field.value).toBe('Remote')
  }
})

describe('version-gallery-model', () => {
  it('retains task output identity across versions and falls back to media id', () => {
    expect(versionSelectionKey({ taskId: 'task-1', index: 0 })).toBe('task:task-1:0')
    expect(versionSelectionKey({ mediaId: 'media-1' })).toBe('media:media-1')
  })

  it('returns empty none mode when a node has no successful versions', () => {
    const model = buildNodeVersionGallery({ versions: [] }, 'image')
    expect(model).toEqual({
      items: [],
      mode: 'none',
      effectiveKey: undefined,
      selected: undefined,
      versionCount: 0,
    })
    expect(resolveEffectiveMediaId({ versions: [] })).toBeUndefined()
  })

  it('orders versions newest-first and marks latest version effective in auto_latest mode', () => {
    const t1 = newGenTaskId()
    const t2 = newGenTaskId()
    const m1 = newMediaObjectId()
    const m2a = newMediaObjectId()
    const m2b = newMediaObjectId()
    const view: NodeMediaView = {
      versions: [
        { taskId: t1, mediaIds: [m1] },
        { taskId: t2, mediaIds: [m2a, m2b] },
      ],
    }

    const model = buildNodeVersionGallery(view, 'image')
    expect(model.mode).toBe('auto_latest')
    expect(model.versionCount).toBe(2)
    expect(model.effectiveKey).toBe(`task:${t2}:0`)
    expect(model.items.map(item => formatVersionLabel(item))).toEqual(['v2 · #1', 'v2 · #2', 'v1'])
    expect(model.items.map(item => item.isEffective)).toEqual([true, true, false])
    expect(model.items.every(item => !item.isManuallySelected)).toBe(true)
    expect(resolveEffectiveMediaId(view)).toBe(m2a)
  })

  it('marks only the manually selected output effective in manual mode', () => {
    const t1 = newGenTaskId()
    const t2 = newGenTaskId()
    const m1 = newMediaObjectId()
    const m2 = newMediaObjectId()
    const view: NodeMediaView = {
      versions: [
        { taskId: t1, mediaIds: [m1] },
        { taskId: t2, mediaIds: [m2] },
      ],
      selected: { taskId: t1, index: 0 },
    }

    const model = buildNodeVersionGallery(view, 'video')
    expect(model.mode).toBe('manual')
    expect(model.effectiveKey).toBe(`task:${t1}:0`)
    expect(model.items.map(item => ({
      v: item.versionNumber,
      eff: item.isEffective,
      manual: item.isManuallySelected,
      latest: item.isLatestVersion,
    }))).toEqual([
      { v: 2, eff: false, manual: false, latest: true },
      { v: 1, eff: true, manual: true, latest: false },
    ])
    expect(resolveEffectiveMediaId(view)).toBe(m1)
  })

  it('opens only the active clip when Seedance returns an MP4 and a PNG tail frame together', () => {
    const clip = newMediaObjectId()
    const tailFrame = newMediaObjectId()
    const { items } = buildNodeVersionGallery({
      versions: [{ taskId: newGenTaskId(), mediaIds: [clip, tailFrame] }],
    }, 'video')
    expect(items).toHaveLength(2)
    expect(buildVersionViewerRequest(items, 0, 'Shot', defaultMediaUrlFor)).toEqual({
      source: 'canvas',
      index: 0,
      items: [{ mediaId: clip, title: 'Shot', kind: 'video', posterSrc: defaultMediaUrlFor(clip, 'poster') }],
    })
  })

  it('builds a MediaViewerOpenRequest with gallery source, thumbSrc, and video posterSrc', () => {
    const t1 = newGenTaskId()
    const m1 = newMediaObjectId()
    const model = buildNodeVersionGallery({ versions: [{ taskId: t1, mediaIds: [m1] }] }, 'video')
    const request = buildVersionViewerRequest(model.items, 0, 'Shot 01', defaultMediaUrlFor)
    expect(request).toEqual({
      source: 'gallery',
      index: 0,
      items: [{
        mediaId: m1,
        kind: 'video',
        title: 'Shot 01 · v1',
        thumbSrc: `/hua/media/${encodeURIComponent(m1)}?v=thumb&rev=1`,
        posterSrc: `/hua/media/${encodeURIComponent(m1)}?v=poster`,
      }],
    })
  })
})

describe('VersionGallery & GenerationComposer', () => {
  it('switches between tasks through the Host and updates the strip from the mirror', async () => {
    const nodeId = newNodeId()
    const t1 = newGenTaskId()
    const t2 = newGenTaskId()
    const t3 = newGenTaskId()
    const m1 = newMediaObjectId()
    const m2 = newMediaObjectId()
    const m3 = newMediaObjectId()

    // Authoritative Host Y.Doc + Client Mirror.
    const hostDoc = new Y.Doc()
    let seq = 0
    const mirror = new Mirror()
    const syncToMirror = (snapshot = false) => {
      const update = Y.encodeStateAsUpdate(hostDoc)
      seq += 1
      mirror.receive({ seq, update }, snapshot)
    }

    hostDoc.transact(() => {
      const nodes = hostDoc.getMap<Y.Map<unknown>>('nodes')
      const frames = hostDoc.getMap<Y.Map<unknown>>('nodeFrames')
      const nodeMap = new Y.Map<unknown>()
      nodeMap.set('id', nodeId)
      nodeMap.set('createdBy', 'person')
      const dataMap = new Y.Map<unknown>()
      dataMap.set('nodeType', 'video_generation')
      dataMap.set('title', 'Harbor Shot')
      dataMap.set('prompt', new Y.Text('A red boat drifting at dusk'))
      dataMap.set('params', {})
      dataMap.set('mediaSlots', {})
      dataMap.set('mediaView', {
        versions: [
          { taskId: t1, mediaIds: [m1] },
          { taskId: t2, mediaIds: [m2] },
          { taskId: t3, mediaIds: [m3] },
        ],
      })
      nodeMap.set('data', dataMap)
      nodes.set(nodeId, nodeMap)

      const frameMap = new Y.Map<unknown>()
      frameMap.set('position', { x: 40, y: 60 })
      frames.set(nodeId, frameMap)
    })
    syncToMirror(true)

    const selectCalls: Array<SelectedOutput | null> = []
    const hostSelectOutput = vi.fn(async ({ selected }: { readonly nodeId: typeof nodeId; readonly selected: SelectedOutput | null }) => {
      selectCalls.push(selected)
      hostDoc.transact(() => {
        const nodeMap = hostDoc.getMap<Y.Map<unknown>>('nodes').get(nodeId)
        const dataMap = nodeMap?.get('data') as Y.Map<unknown> | undefined
        if (!dataMap) return
        const current = dataMap.get('mediaView') as NodeMediaView
        dataMap.set('mediaView', selected
          ? { versions: current.versions, selected }
          : { versions: current.versions })
      })
      syncToMirror(false)
    })

    function MirrorBackedNode() {
      const node = useSyncExternalStore(
        listener => mirror.subscribeNode(nodeId, listener),
        () => mirror.getNode(nodeId),
      )
      if (!node || !('mediaView' in node.data)) return null
      return <VersionGallery nodeId={nodeId} nodeTitle={node.data.title} kind="image" mediaView={node.data.mediaView}
        urlFor={defaultMediaUrlFor} t={t} onSelectOutput={selected => hostSelectOutput({ nodeId, selected })} />
    }

    render(<MirrorBackedNode />)
    expect(screen.getByRole('button', { pressed: true }).getAttribute('aria-label')).toBe('Switch to v3')
    fireEvent.click(screen.getByRole('button', { name: 'Switch to v1' }))
    await waitFor(() => { expect(screen.getByRole('button', { pressed: true }).getAttribute('aria-label')).toBe('Switch to v1') })
    expect(selectCalls).toEqual([{ taskId: t1, index: 0 }])
  })

  it('keeps repeated audio uploads selectable by version without thumbnail requests', async () => {
    const nodeId = newNodeId()
    const audio = { mediaObjectId: newMediaObjectId(), kind: 'audio', mimeType: 'audio/wav' } as const
    const select = vi.fn()
    const { container } = render(<UploadGallery nodeId={nodeId} nodeTitle="Sound" versions={[audio, audio]}
      selected={1} urlFor={defaultMediaUrlFor} t={t} onSelect={select} />)
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByRole('button', { pressed: true }).textContent).toBe('v2')
    fireEvent.click(screen.getByTestId('version-select-upload:0'))
    await waitFor(() => { expect(select).toHaveBeenCalledWith(nodeId, 0) })
  })

  it('keeps a single result and the composer free of version controls', () => {
    const versions = [{ taskId: newGenTaskId(), mediaIds: [newMediaObjectId()] }]
    const node = makeGenerationNode('image_generation', { versions: [...versions, { ...versions[0]!, taskId: newGenTaskId() }] })
    render(<>
      <GenerationComposer id={node.id} node={node} urlFor={defaultMediaUrlFor} t={t} />
      <VersionGallery nodeId={node.id} nodeTitle="Shot" kind="image" mediaView={{ versions }}
        t={t} urlFor={defaultMediaUrlFor} onSelectOutput={vi.fn()} />
    </>)
    expect(screen.getByText('v1')).toBeTruthy()
    expect(screen.queryByTestId('node-version-gallery')).toBeNull()
  })

  it('limits long strips to visible thumbnails, retains the active image on failure and labels broken thumbnails', async () => {
    const taskId = newGenTaskId()
    const versions = [{ taskId, mediaIds: Array.from({ length: 40 }, () => newMediaObjectId()) }]
    const select = vi.fn().mockRejectedValue(new Error('offline'))
    const { container } = render(<VersionGallery nodeId={newNodeId()} nodeTitle="Shot" kind="video"
      mediaView={{ versions }} urlFor={defaultMediaUrlFor} t={t} onSelectOutput={select} />)
    expect(container.querySelectorAll('img').length).toBeLessThan(40)
    const second = screen.getByTestId(`version-select-task:${taskId}:1`)
    const thumb = second.querySelector('img')!
    expect(thumb.src).toContain('?v=thumb')
    vi.useFakeTimers()
    try {
      for (const delay of [1000, 3000, 10000]) {
        fireEvent.error(second.querySelector('img')!)
        act(() => { vi.advanceTimersByTime(delay) })
      }
      fireEvent.error(second.querySelector('img')!)
    } finally {
      vi.useRealTimers()
    }
    expect(second.textContent).toBe('v1 · #2')
    fireEvent.click(second)
    expect(select).toHaveBeenCalledWith({ taskId, index: 1 })
    expect((await screen.findByRole('alert')).textContent).toBe(t('versionSelectFailed'))
    expect(screen.getByRole('button', { pressed: true }).getAttribute('aria-label')).toBe('Switch to v1 · #1')
  })
})
