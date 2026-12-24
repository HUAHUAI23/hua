// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import * as Y from 'yjs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CanvasNode, NodeMediaView, SelectedOutput } from '@hua/contracts'
import { newGenTaskId, newMediaObjectId, newNodeId } from '@hua/ids'
import type { MediaViewerOpenRequest } from '@hua/ui-media/client'
import { GenerationComposer } from '../src/client/generation-composer.tsx'
import { MediaOutputStrip } from '../src/client/media-output-strip.tsx'
import { Mirror } from '../src/client/mirror.ts'
import { defaultMediaUrlFor, type CanvasTranslate } from '../src/client/node-registry.ts'
import { VersionGallery } from '../src/client/version-gallery.tsx'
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
  versionGallery: 'Output versions',
  versionEmpty: 'No generated versions yet.',
  effectiveManual: 'Manual selection',
  effectiveAuto: 'Following latest',
  effectiveBadgeManual: 'Effective · Manual',
  effectiveBadgeAuto: 'Effective · Latest',
  followLatest: 'Follow latest',
  selectVersion: 'Use as output',
  openInViewer: 'Open in viewer',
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

describe('MediaOutputStrip', () => {
  it('switches within the pinned batch and keeps the previous selection on failure', async () => {
    const id = newNodeId()
    const taskId = newGenTaskId()
    const versions = [
      { taskId, mediaIds: [newMediaObjectId(), newMediaObjectId()] },
      { taskId: newGenTaskId(), mediaIds: [newMediaObjectId()] },
    ]
    const selectOutput = vi.fn().mockRejectedValue(new Error('offline'))
    const props = { id, flows: { selectOutput, run: vi.fn(), cancel: vi.fn() }, t, urlFor: defaultMediaUrlFor }
    const { rerender } = render(<MediaOutputStrip {...props} mediaView={{ versions }} />)
    expect(screen.queryByRole('button')).toBeNull()
    rerender(<MediaOutputStrip {...props} mediaView={{ versions, selected: { taskId, index: 1 } }} />)
    const first = screen.getByRole('button', { name: 'Use as output 1' })
    expect(first.querySelector('img')?.src).toContain('?v=thumb')
    fireEvent.click(first)
    expect(selectOutput).toHaveBeenCalledWith({ nodeId: id, selected: { taskId, index: 0 } })
    expect((await screen.findByRole('alert')).textContent).toBe(t('versionSelectFailed'))
    expect(screen.getByRole('button', { pressed: true }).getAttribute('aria-label')).toBe('Use as output 2')
  })

  it('shows the output number instead of an image that failed to load', () => {
    const taskId = newGenTaskId()
    const versions = [{ taskId, mediaIds: [newMediaObjectId(), newMediaObjectId()] }]
    render(<MediaOutputStrip id={newNodeId()} mediaView={{ versions }} t={t} urlFor={defaultMediaUrlFor}
      flows={{ selectOutput: vi.fn(), run: vi.fn(), cancel: vi.fn() }} />)
    const second = screen.getByRole('button', { name: 'Use as output 2' })
    fireEvent.error(second.querySelector('img')!)
    expect(second.querySelector('img')).toBeNull()
    expect(second.textContent).toBe('2')
    expect(screen.getByRole('button', { name: 'Use as output 1' }).querySelector('img')).toBeTruthy()
  })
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
  it('renders empty version state when no outputs exist', () => {
    const node = makeGenerationNode('image_generation', { versions: [] })
    render(
      <GenerationComposer
        id={node.id}
        node={node}
        urlFor={defaultMediaUrlFor}
        t={t}
      />,
    )

    const gallery = screen.getByTestId('node-version-gallery')
    expect(gallery.getAttribute('data-effective-mode')).toBe('none')
    expect(screen.getByTestId('version-gallery-empty').textContent).toBe('No generated versions yet.')
  })

  it('loads thumbnails only, virtualizes long version lists, and opens @hua/ui-media viewer', () => {
    const versions = Array.from({ length: 40 }, () => ({
      taskId: newGenTaskId(),
      mediaIds: [newMediaObjectId()],
    }))
    const node = makeGenerationNode('image_generation', { versions }, 'Concept Art')
    const opened: MediaViewerOpenRequest[] = []

    const { container } = render(
      <VersionGallery
        nodeId={node.id}
        nodeTitle="Concept Art"
        kind="image"
        mediaView={{ versions }}
        urlFor={defaultMediaUrlFor}
        t={t}
        onOpenMedia={request => {
          opened.push(request)
          return true
        }}
      />,
    )

    const renderedCards = container.querySelectorAll('[data-version-key]')
    // Virtualizer only renders the visible window + overscan, not all 40 rows.
    expect(renderedCards.length).toBeGreaterThan(0)
    expect(renderedCards.length).toBeLessThan(20)

    // Every rendered image uses the lightweight thumbnail URL, never original.
    const images = Array.from(container.querySelectorAll('img'))
    expect(images.length).toBe(renderedCards.length)
    for (const img of images) {
      expect(img.getAttribute('src')).toContain('?v=thumb&rev=1')
      expect(img.getAttribute('loading')).toBe('lazy')
    }
    expect(container.querySelectorAll('video').length).toBe(0)

    // Latest version (v40) is first and marked auto-effective.
    const latest = versions[versions.length - 1]!
    const latestKey = `task:${latest.taskId}:0`
    expect(screen.getByTestId(`version-effective-badge-${latestKey}`).textContent).toBe('Effective · Latest')

    // Clicking the thumbnail opens @hua/ui-media with all 40 items at index 0.
    fireEvent.click(screen.getByTestId(`version-open-${latestKey}`))
    expect(opened).toHaveLength(1)
    expect(opened[0]?.source).toBe('gallery')
    expect(opened[0]?.index).toBe(0)
    expect(opened[0]?.items).toHaveLength(40)
    expect(opened[0]?.items[0]?.mediaId).toBe(latest.mediaIds[0])
  })

  it('switches effective output via Host selectOutput, syncs back through Y.Doc Mirror, and resumes auto-latest', async () => {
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

    const openedViewer: MediaViewerOpenRequest[] = []

    function MirrorBackedInspector() {
      const node = useSyncExternalStore(
        listener => mirror.subscribeNode(nodeId, listener),
        () => mirror.getNode(nodeId),
      )
      if (!node) return null
      return (
        <GenerationComposer
          id={node.id}
          node={node}
          urlFor={defaultMediaUrlFor}
          t={t}
          flows={{
            run: () => ({ id: 'run-1' }),
            cancel: () => {},
            selectOutput: hostSelectOutput,
          }}
          onOpenMedia={req => {
            openedViewer.push(req)
            return true
          }}
        />
      )
    }

    render(<MirrorBackedInspector />)

    // Initial state: auto_latest -> v3 is effective.
    const gallery = screen.getByTestId('node-version-gallery')
    expect(gallery.getAttribute('data-effective-mode')).toBe('auto_latest')
    expect(screen.getByTestId('version-effective-mode').textContent).toBe('Following latest')
    expect(screen.getByTestId(`version-item-task:${t3}:0`).getAttribute('data-effective')).toBe('true')
    expect(screen.getByTestId(`version-item-task:${t1}:0`).getAttribute('data-effective')).toBe('false')
    expect(screen.queryByTestId('version-follow-latest')).toBeNull()

    // Click v1 to manually select it as effective output.
    fireEvent.click(screen.getByTestId(`version-select-task:${t1}:0`))

    await waitFor(() => {
      expect(screen.getByTestId('node-version-gallery').getAttribute('data-effective-mode')).toBe('manual')
    })
    expect(selectCalls).toEqual([{ taskId: t1, index: 0 }])
    expect(screen.getByTestId('version-effective-mode').textContent).toBe('Manual selection')
    expect(screen.getByTestId(`version-item-task:${t1}:0`).getAttribute('data-effective')).toBe('true')
    expect(screen.getByTestId(`version-item-task:${t1}:0`).getAttribute('data-selection-mode')).toBe('manual')
    expect(screen.getByTestId(`version-item-task:${t3}:0`).getAttribute('data-effective')).toBe('false')
    const mirroredNode = mirror.getNode(nodeId)
    expect(mirroredNode?.data.nodeType === 'video_generation' ? mirroredNode.data.mediaView.selected : undefined)
      .toEqual({ taskId: t1, index: 0 })

    // Open v2 in @hua/ui-media viewer (index 1 in newest-first order [v3, v2, v1]).
    fireEvent.click(screen.getByTestId(`version-viewer-task:${t2}:0`))
    expect(openedViewer).toHaveLength(1)
    expect(openedViewer[0]?.index).toBe(1)
    expect(openedViewer[0]?.items[1]?.kind).toBe('video')
    expect(openedViewer[0]?.items[1]?.mediaId).toBe(m2)
    expect(openedViewer[0]?.items[1]?.posterSrc).toBe(`/hua/media/${encodeURIComponent(m2)}?v=poster`)

    // Click "Follow latest" to clear manual selection via Host command (null).
    fireEvent.click(screen.getByTestId('version-follow-latest'))

    await waitFor(() => {
      expect(screen.getByTestId('node-version-gallery').getAttribute('data-effective-mode')).toBe('auto_latest')
    })
    expect(selectCalls).toEqual([{ taskId: t1, index: 0 }, null])
    expect(screen.getByTestId(`version-item-task:${t3}:0`).getAttribute('data-effective')).toBe('true')
    expect(screen.getByTestId(`version-item-task:${t1}:0`).getAttribute('data-effective')).toBe('false')

    mirror.dispose()
    hostDoc.destroy()
  })

  it('shows a localized alert when Host rejects a version selection command', async () => {
    const t1 = newGenTaskId()
    const m1 = newMediaObjectId()
    const node = makeGenerationNode('image_generation', {
      versions: [{ taskId: t1, mediaIds: [m1] }],
    })

    render(
      <VersionGallery
        nodeId={node.id}
        nodeTitle="Concept Art"
        kind="image"
        mediaView={{ versions: [{ taskId: t1, mediaIds: [m1] }] }}
        urlFor={defaultMediaUrlFor}
        t={t}
        onSelectOutput={() => Promise.reject(new Error('HUA_FLOW_NO_OUTPUT'))}
      />,
    )

    fireEvent.click(screen.getByTestId(`version-select-task:${t1}:0`))

    await waitFor(() => {
      expect(screen.getByTestId('version-select-error').textContent).toBe('Could not switch output version.')
    })
  })
})
