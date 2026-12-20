// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { Position, ReactFlowProvider } from '@xyflow/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'

vi.mock('@xyflow/react', async importOriginal => {
  const actual = await importOriginal<typeof import('@xyflow/react')>()
  return {
    ...actual,
    EdgeLabelRenderer: ({ children }: { children?: React.ReactNode }) => <div data-testid="edge-label-portal">{children}</div>,
  }
})
import {
  ModelKeySchema,
  type CanvasEdge,
  type CanvasNode,
  type MediaSlotName,
} from '@hua/contracts'
import { newEdgeId, newGenTaskId, newMediaObjectId, newNodeId, newSlotItemId } from '@hua/ids'
import {
  CanvasEdgeProvider,
  ConnectionPreview,
  ContinuationCanvasEdge,
  MediaCanvasEdge,
  ReferenceCanvasEdge,
} from '../src/client/canvas-edges.tsx'
import {
  CONTINUATION_HANDLE_ID,
  OUTPUT_HANDLE_ID,
  REFERENCE_HANDLE_ID,
  collectCanvasGraphViolations,
  countNodeSlotEffectiveItems,
  downstreamEdge,
  effectiveNodeOutputCount,
  isCanvasEdgeIncompatible,
  mediaSlotFromHandleId,
  mediaSlotHandleId,
  mediaSlotsForNodeType,
  projectCanvasEdgeToFlowEdge,
  resolveModelCapabilities,
  resolveNodeHandles,
  validateConnectionAttempt,
} from '../src/client/connection-policy.ts'
import { Mirror } from '../src/client/mirror.ts'
import { defaultMediaUrlFor } from '../src/client/node-registry.ts'
import {
  CanvasNodeProvider,
  RegisteredNodeView,
  createDefaultNodeUiRegistry,
} from '../src/client/node-renderer.tsx'
import type { GenerationModelOption, ModelMediaCapabilities } from '../src/types.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const translate = (key: string): string => key

function makeModelOption(
  key: string,
  kind: 'image' | 'video',
  capabilities: ModelMediaCapabilities,
): GenerationModelOption {
  return {
    key: ModelKeySchema.parse(key),
    kind,
    displayName: key,
    ui: { defaults: {}, fields: [] },
    capabilities,
  }
}

function makeVideoNode(options: {
  id?: ReturnType<typeof newNodeId>
  title?: string
  model?: string
  mediaSlots?: Extract<CanvasNode['data'], { nodeType: 'video_generation' }>['mediaSlots']
} = {}): CanvasNode {
  return {
    id: options.id ?? newNodeId(),
    createdBy: 'person',
    frame: { position: { x: 0, y: 0 }, size: { width: 300, height: 268 } },
    data: {
      nodeType: 'video_generation',
      title: options.title ?? 'Video clip',
      prompt: 'Ocean waves at dawn',
      ...(options.model ? { model: ModelKeySchema.parse(options.model) } : {}),
      params: {},
      mediaSlots: options.mediaSlots ?? {},
      mediaView: { versions: [] },
    },
  }
}

function makeImageNode(options: {
  id?: ReturnType<typeof newNodeId>
  title?: string
  model?: string
  mediaSlots?: Extract<CanvasNode['data'], { nodeType: 'image_generation' }>['mediaSlots']
  mediaView?: Extract<CanvasNode['data'], { nodeType: 'image_generation' }>['mediaView']
} = {}): CanvasNode {
  return {
    id: options.id ?? newNodeId(),
    createdBy: 'person',
    frame: { position: { x: 0, y: 0 }, size: { width: 280, height: 240 } },
    data: {
      nodeType: 'image_generation',
      title: options.title ?? 'Image frame',
      prompt: 'Sunlit mountain ridge',
      ...(options.model ? { model: ModelKeySchema.parse(options.model) } : {}),
      params: {},
      mediaSlots: options.mediaSlots ?? {},
      mediaView: options.mediaView ?? { versions: [] },
    },
  }
}

function makeUploadNode(kind?: 'image' | 'video'): CanvasNode {
  return {
    id: newNodeId(),
    createdBy: 'person',
    frame: { position: { x: 0, y: 0 } },
    data: {
      nodeType: 'local_upload',
      title: kind ? `Upload ${kind}` : 'Empty upload',
      ...(kind ? {
        media: {
          mediaObjectId: newMediaObjectId(),
          kind,
          mimeType: kind === 'image' ? 'image/png' : 'video/mp4',
        },
      } : {}),
    },
  }
}

function makeTextNode(title = 'Script note'): CanvasNode {
  return {
    id: newNodeId(),
    createdBy: 'person',
    frame: { position: { x: 0, y: 0 } },
    data: { nodeType: 'text', title, text: 'Camera pushes in slowly.' },
  }
}

function makeGroupNode(nodeType: 'flow_group' | 'node_group'): CanvasNode {
  return {
    id: newNodeId(),
    createdBy: 'person',
    frame: { position: { x: 0, y: 0 } },
    data: { nodeType, title: nodeType },
  }
}

function makeSlotItem(sourceNodeId: ReturnType<typeof newNodeId>, order = 0) {
  return {
    id: newSlotItemId(),
    order,
    required: true,
    source: { type: 'node_output' as const, nodeId: sourceNodeId },
  }
}

describe('media slot policy & capability-filtered handles', () => {
  it('filters video_generation and image_generation handles by ModelSpec.capabilities', () => {
    const limitedVideoModel = makeModelOption('video/limited', 'video', {
      outputKind: 'video',
      supportsFirstFrame: true,
      supportsLastFrame: false,
      supportsReferenceImages: true,
      maxReferenceImages: 2,
      maxInputImages: 3,
      supportsReferenceVideos: false,
      supportsReferenceAudio: false,
      supportsLastFrameOutput: true,
    })
    const noContinuationModel = makeModelOption('video/no-tail', 'video', {
      outputKind: 'video',
      supportsFirstFrame: true,
      supportsLastFrameOutput: false,
    })
    const imageModel = makeModelOption('image/ref-cap', 'image', {
      outputKind: 'image',
      supportsReferenceImages: true,
      maxInputImages: 3,
    })

    const videoNode = makeVideoNode({ model: 'video/limited' })
    const caps = resolveModelCapabilities(videoNode, [limitedVideoModel, noContinuationModel, imageModel])
    const handles = resolveNodeHandles(videoNode, caps)

    expect(handles.filter(item => item.type === 'target').map(item => item.id)).toEqual([
      'firstFrame',
      'referenceImages',
      REFERENCE_HANDLE_ID,
    ])
    expect(handles.find(item => item.id === 'referenceImages')?.maxItems).toBe(2)
    expect(handles.filter(item => item.type === 'source').map(item => item.id)).toEqual([
      OUTPUT_HANDLE_ID,
      CONTINUATION_HANDLE_ID,
    ])

    const noTailNode = makeVideoNode({ model: 'video/no-tail' })
    const noTailHandles = resolveNodeHandles(noTailNode, resolveModelCapabilities(noTailNode, [noContinuationModel]))
    expect(noTailHandles.filter(item => item.type === 'source').map(item => item.id)).toEqual([OUTPUT_HANDLE_ID])

    const imgNode = makeImageNode({ model: 'image/ref-cap' })
    const imgHandles = resolveNodeHandles(imgNode, resolveModelCapabilities(imgNode, [imageModel]))
    expect(imgHandles.map(item => `${item.type}:${item.id}`)).toEqual([
      'target:inputImages',
      'target:reference',
      'source:output',
    ])
    expect(imgHandles.find(item => item.id === 'inputImages')?.maxItems).toBe(3)
    expect(mediaSlotHandleId('firstFrame')).toBe('firstFrame')
    expect(mediaSlotFromHandleId('video_generation', 'lastFrame', caps)).toBeUndefined()
    expect(mediaSlotFromHandleId('video_generation', 'firstFrame', caps)).toBe('firstFrame')
    expect(mediaSlotsForNodeType('text')).toEqual([])
  })

  it('renders capability-filtered handles with slot metadata in RegisteredNodeView', () => {
    const doc = new Y.Doc()
    const mirror = new Mirror()
    const videoId = newNodeId()
    const node = new Y.Map<unknown>()
    doc.getMap('nodes').set(videoId, node)
    node.set('id', videoId)
    node.set('createdBy', 'person')
    const data = new Y.Map<unknown>()
    node.set('data', data)
    data.set('nodeType', 'video_generation')
    data.set('title', 'Shot 1')
    data.set('model', 'video/first-only')
    data.set('prompt', new Y.Text('Wide shot'))
    data.set('params', {})
    data.set('mediaSlots', {})
    data.set('mediaView', { versions: [] })
    const frame = new Y.Map<unknown>()
    doc.getMap('nodeFrames').set(videoId, frame)
    frame.set('position', { x: 0, y: 0 })

    const graph = mirror.receive({ seq: 1, update: Y.encodeStateAsUpdate(doc) }, true)
    const card = graph.nodes[0]!
    const registry = createDefaultNodeUiRegistry()
    const models = [
      makeModelOption('video/first-only', 'video', {
        outputKind: 'video',
        supportsFirstFrame: true,
        supportsLastFrame: false,
        supportsReferenceImages: false,
        supportsLastFrameOutput: true,
      }),
    ]

    const { container } = render(
      <ReactFlowProvider>
        <CanvasNodeProvider value={{ mirror, registry, urlFor: defaultMediaUrlFor, t: translate, models }}>
          <RegisteredNodeView
            id={card.id}
            data={card.data}
            type="video_generation"
            selected={false}
            dragging={false}
            isConnectable
            zIndex={0}
            positionAbsoluteX={0}
            positionAbsoluteY={0}
            draggable
            selectable
            deletable={false}
          />
        </CanvasNodeProvider>
      </ReactFlowProvider>,
    )

    expect(container.querySelector('[data-handle-id="firstFrame"]')).not.toBeNull()
    expect(container.querySelector('[data-handle-id="lastFrame"]')).toBeNull()
    expect(container.querySelector('[data-handle-id="reference"]')).not.toBeNull()
    expect(container.querySelector('[data-handle-id="continuation"]')?.getAttribute('data-edge-kind')).toBe('continuation')

    mirror.dispose()
    doc.destroy()
  })
})

describe('downstreamEdge', () => {
  it('uses the first compatible slot and preserves the dragged output', () => {
    const image = makeImageNode()
    const video = makeVideoNode()
    const target = makeVideoNode({ model: 'video/ref' })
    const input = { nodes: [image, video], edges: [], sourceId: image.id, sourceHandle: OUTPUT_HANDLE_ID }
    expect(downstreamEdge(input, target)).toMatchObject({ kind: 'media', targetSlot: 'firstFrame' })
    const models = [makeModelOption('video/ref', 'video', { outputKind: 'video', supportsReferenceImages: true })]
    expect(downstreamEdge({ ...input, models }, target)).toMatchObject({ targetSlot: 'referenceImages' })
    expect(downstreamEdge({ ...input, sourceId: video.id }, image)).toBeUndefined()
    expect(downstreamEdge({ ...input, sourceId: video.id }, target)).toMatchObject({ targetSlot: 'referenceVideos' })
    const tail = { ...input, sourceId: video.id, sourceHandle: CONTINUATION_HANDLE_ID }
    expect(downstreamEdge(tail, target)).toMatchObject({ kind: 'continuation' })
    expect(downstreamEdge({ ...tail, models }, target)).toBeUndefined()
    expect(downstreamEdge({ ...input, nodes: [] }, target)).toBeUndefined()
  })
})

describe('validateConnectionAttempt', () => {
  it('accepts valid media, continuation, and reference connections', () => {
    const img = makeImageNode()
    const uploadImg = makeUploadNode('image')
    const videoA = makeVideoNode({ title: 'Shot 1' })
    const videoB = makeVideoNode({ title: 'Shot 2' })
    const text = makeTextNode()
    const nodes = [img, uploadImg, videoA, videoB, text]

    const mediaRes = validateConnectionAttempt({
      sourceId: uploadImg.id,
      targetId: videoA.id,
      sourceHandle: OUTPUT_HANDLE_ID,
      targetHandle: 'firstFrame',
      nodes,
      edges: [],
    })
    expect(mediaRes).toEqual({
      valid: true,
      edge: { kind: 'media', source: uploadImg.id, target: videoA.id, targetSlot: 'firstFrame' },
      sourceHandle: OUTPUT_HANDLE_ID,
      targetHandle: 'firstFrame',
    })

    const contRes = validateConnectionAttempt({
      sourceId: videoA.id,
      targetId: videoB.id,
      sourceHandle: CONTINUATION_HANDLE_ID,
      targetHandle: 'firstFrame',
      nodes,
      edges: [],
    })
    expect(contRes).toEqual({
      valid: true,
      edge: { kind: 'continuation', source: videoA.id, target: videoB.id },
      sourceHandle: CONTINUATION_HANDLE_ID,
      targetHandle: 'firstFrame',
    })

    const refRes = validateConnectionAttempt({
      sourceId: text.id,
      targetId: videoA.id,
      sourceHandle: OUTPUT_HANDLE_ID,
      targetHandle: REFERENCE_HANDLE_ID,
      nodes,
      edges: [],
    })
    expect(refRes).toEqual({
      valid: true,
      edge: { kind: 'reference', source: text.id, target: videoA.id },
      sourceHandle: OUTPUT_HANDLE_ID,
      targetHandle: REFERENCE_HANDLE_ID,
    })
  })

  it('rejects self-loops, group containers, unready uploads, and type mismatches', () => {
    const videoA = makeVideoNode()
    const videoB = makeVideoNode()
    const img = makeImageNode()
    const text = makeTextNode()
    const emptyUpload = makeUploadNode()
    const group = makeGroupNode('flow_group')
    const nodes = [videoA, videoB, img, text, emptyUpload, group]

    expect(validateConnectionAttempt({
      sourceId: videoA.id,
      targetId: videoA.id,
      sourceHandle: OUTPUT_HANDLE_ID,
      targetHandle: 'referenceVideos',
      nodes,
      edges: [],
    })).toEqual({ valid: false, reason: 'self_loop' })

    expect(validateConnectionAttempt({
      sourceId: group.id,
      targetId: videoA.id,
      nodes,
      edges: [],
    })).toEqual({ valid: false, reason: 'group_not_connectable' })

    expect(validateConnectionAttempt({
      sourceId: emptyUpload.id,
      targetId: videoA.id,
      sourceHandle: OUTPUT_HANDLE_ID,
      targetHandle: 'firstFrame',
      nodes,
      edges: [],
    })).toEqual({ valid: false, reason: 'source_not_ready' })

    // Video output cannot connect to image-only firstFrame slot without using continuation handle
    expect(validateConnectionAttempt({
      sourceId: videoA.id,
      targetId: videoB.id,
      sourceHandle: OUTPUT_HANDLE_ID,
      targetHandle: 'firstFrame',
      nodes,
      edges: [],
    })).toEqual({ valid: false, reason: 'type_mismatch', slot: 'firstFrame' })

    // Text cannot connect to media slot
    expect(validateConnectionAttempt({
      sourceId: text.id,
      targetId: videoA.id,
      sourceHandle: OUTPUT_HANDLE_ID,
      targetHandle: 'firstFrame',
      nodes,
      edges: [],
    })).toEqual({ valid: false, reason: 'type_mismatch', slot: 'firstFrame' })

    // Continuation handle cannot target image_generation or lastFrame
    expect(validateConnectionAttempt({
      sourceId: videoA.id,
      targetId: img.id,
      sourceHandle: CONTINUATION_HANDLE_ID,
      targetHandle: 'inputImages',
      nodes,
      edges: [],
    })).toEqual({ valid: false, reason: 'type_mismatch' })

    expect(validateConnectionAttempt({
      sourceId: videoA.id,
      targetId: videoB.id,
      sourceHandle: CONTINUATION_HANDLE_ID,
      targetHandle: 'lastFrame',
      nodes,
      edges: [],
    })).toEqual({ valid: false, reason: 'type_mismatch' })
  })

  it('enforces per-slot limits, total image limits, continuation uniqueness, and duplicate reference checks', () => {
    const img1 = makeImageNode({ title: 'Img 1' })
    const img2 = makeImageNode({ title: 'Img 2' })
    const img3 = makeImageNode({ title: 'Img 3' })
    const videoA = makeVideoNode({ title: 'Shot A' })
    const videoB = makeVideoNode({ title: 'Shot B' })
    const text = makeTextNode()
    const model = makeModelOption('video/capped', 'video', {
      outputKind: 'video',
      supportsFirstFrame: true,
      supportsLastFrame: true,
      supportsReferenceImages: true,
      maxReferenceImages: 2,
      maxInputImages: 2,
      supportsLastFrameOutput: true,
    })

    const targetWithFirstFrame = makeVideoNode({
      model: 'video/capped',
      mediaSlots: { firstFrame: [makeSlotItem(img1.id, 0)] },
    })

    // 1. firstFrame already full -> rejects second image and rejects continuation
    expect(validateConnectionAttempt({
      sourceId: img2.id,
      targetId: targetWithFirstFrame.id,
      sourceHandle: OUTPUT_HANDLE_ID,
      targetHandle: 'firstFrame',
      nodes: [img1, img2, videoA, targetWithFirstFrame],
      edges: [],
      models: [model],
    })).toEqual({ valid: false, reason: 'slot_limit_exceeded', slot: 'firstFrame', limit: 1, current: 1 })

    expect(validateConnectionAttempt({
      sourceId: videoA.id,
      targetId: targetWithFirstFrame.id,
      sourceHandle: CONTINUATION_HANDLE_ID,
      targetHandle: 'firstFrame',
      nodes: [img1, videoA, targetWithFirstFrame],
      edges: [],
      models: [model],
    })).toEqual({ valid: false, reason: 'slot_limit_exceeded', slot: 'firstFrame', limit: 1, current: 1 })

    // 2. Continuation already occupies firstFrame -> rejects image to firstFrame and 2nd continuation
    const targetWithContinuation = makeVideoNode({ model: 'video/capped' })
    const contEdge: CanvasEdge = {
      id: newEdgeId(),
      kind: 'continuation',
      source: videoA.id,
      target: targetWithContinuation.id,
    }
    expect(validateConnectionAttempt({
      sourceId: img1.id,
      targetId: targetWithContinuation.id,
      sourceHandle: OUTPUT_HANDLE_ID,
      targetHandle: 'firstFrame',
      nodes: [img1, videoA, videoB, targetWithContinuation],
      edges: [contEdge],
      models: [model],
    })).toEqual({ valid: false, reason: 'slot_limit_exceeded', slot: 'firstFrame', limit: 1, current: 1 })

    expect(validateConnectionAttempt({
      sourceId: videoB.id,
      targetId: targetWithContinuation.id,
      sourceHandle: CONTINUATION_HANDLE_ID,
      targetHandle: 'firstFrame',
      nodes: [videoA, videoB, targetWithContinuation],
      edges: [contEdge],
      models: [model],
    })).toEqual({ valid: false, reason: 'continuation_already_connected', slot: 'firstFrame', limit: 1, current: 1 })

    // 3. Total maxInputImages (2) reached across firstFrame (1) + lastFrame (1) -> rejects referenceImages
    const targetAtTotalCap = makeVideoNode({
      model: 'video/capped',
      mediaSlots: {
        firstFrame: [makeSlotItem(img1.id, 0)],
        lastFrame: [makeSlotItem(img2.id, 0)],
      },
    })
    expect(validateConnectionAttempt({
      sourceId: img3.id,
      targetId: targetAtTotalCap.id,
      sourceHandle: OUTPUT_HANDLE_ID,
      targetHandle: 'referenceImages',
      nodes: [img1, img2, img3, targetAtTotalCap],
      edges: [],
      models: [model],
    })).toEqual({ valid: false, reason: 'slot_limit_exceeded', slot: 'referenceImages', limit: 2, current: 2 })

    // 4. Duplicate reference edge rejected
    const refEdge: CanvasEdge = {
      id: newEdgeId(),
      kind: 'reference',
      source: text.id,
      target: videoA.id,
    }
    expect(validateConnectionAttempt({
      sourceId: text.id,
      targetId: videoA.id,
      sourceHandle: OUTPUT_HANDLE_ID,
      targetHandle: REFERENCE_HANDLE_ID,
      nodes: [text, videoA],
      edges: [refEdge],
    })).toEqual({ valid: false, reason: 'duplicate_edge' })
  })
})

describe('collectCanvasGraphViolations & edge projection', () => {
  it('projects media, continuation, and reference edges to matching handles and validates graph invariants', () => {
    const img = makeImageNode()
    const slotItem = makeSlotItem(img.id, 0)
    const videoA = makeVideoNode({ mediaSlots: { firstFrame: [slotItem] } })
    const videoB = makeVideoNode()
    const text = makeTextNode()

    const mediaEdge: CanvasEdge = {
      id: newEdgeId(),
      kind: 'media',
      source: img.id,
      target: videoA.id,
      targetSlot: 'firstFrame',
      targetSlotItemId: slotItem.id,
    }
    const contEdge: CanvasEdge = {
      id: newEdgeId(),
      kind: 'continuation',
      source: videoA.id,
      target: videoB.id,
    }
    const refEdge: CanvasEdge = {
      id: newEdgeId(),
      kind: 'reference',
      source: text.id,
      target: videoA.id,
    }

    expect(collectCanvasGraphViolations([img, videoA, videoB, text], [mediaEdge, contEdge, refEdge])).toEqual([])

    const projectedMedia = projectCanvasEdgeToFlowEdge(mediaEdge)
    expect(projectedMedia.type).toBe('media')
    expect(projectedMedia.sourceHandle).toBe(OUTPUT_HANDLE_ID)
    expect(projectedMedia.targetHandle).toBe('firstFrame')

    const projectedCont = projectCanvasEdgeToFlowEdge(contEdge)
    expect(projectedCont.type).toBe('continuation')
    expect(projectedCont.sourceHandle).toBe(CONTINUATION_HANDLE_ID)
    expect(projectedCont.targetHandle).toBe('firstFrame')

    const projectedRef = projectCanvasEdgeToFlowEdge(refEdge)
    expect(projectedRef.type).toBe('reference')
    expect(projectedRef.sourceHandle).toBe(OUTPUT_HANDLE_ID)
    expect(projectedRef.targetHandle).toBe(REFERENCE_HANDLE_ID)

    // Removing the media edge without removing the slot item produces a violation
    const violations = collectCanvasGraphViolations([img, videoA, videoB, text], [contEdge, refEdge])
    expect(violations.some(msg => msg.includes('must have a matching edge'))).toBe(true)
  })
})

describe('custom edge components (media / continuation / reference)', () => {
  function baseEdgeProps(edge: CanvasEdge, selected = false) {
    return {
      id: edge.id,
      source: edge.source,
      target: edge.target,
      sourceX: 100,
      sourceY: 120,
      targetX: 360,
      targetY: 180,
      sourcePosition: Position.Right,
      targetPosition: Position.Left,
      selected,
      data: { edge },
    }
  }

  it('keeps the reverse preview on the committed curve and marks invalid targets', () => {
    const edge: CanvasEdge = { id: newEdgeId(), kind: 'reference', source: newNodeId(), target: newNodeId() }
    const { container } = render(
      <ReactFlowProvider>
        <svg>
          <ConnectionPreview fromX={100} fromY={120} fromPosition={Position.Right}
            toX={-100} toY={180} toPosition={Position.Left} connectionStatus="invalid" />
          <ReferenceCanvasEdge {...baseEdgeProps(edge)} targetX={-100} />
        </svg>
      </ReactFlowProvider>,
    )
    const path = container.querySelector('[data-invalid="true"]')?.getAttribute('d')
    expect(path).toBeTruthy()
    expect(container.querySelector('[data-edge-id] path')?.getAttribute('d')).toBe(path)
  })

  it('restores muted edges on hover while adjacent edges stay highlighted', () => {
    const edge: CanvasEdge = { id: newEdgeId(), kind: 'reference', source: newNodeId(), target: newNodeId() }
    const other: CanvasEdge = { id: newEdgeId(), kind: 'reference', source: newNodeId(), target: newNodeId() }
    const { container } = render(
      <ReactFlowProvider>
        <CanvasEdgeProvider value={{ t: translate, focusedEdges: new Set([edge.id]) }}>
          <svg>
            <ReferenceCanvasEdge {...baseEdgeProps(edge)} />
            <ReferenceCanvasEdge {...baseEdgeProps(other)} />
          </svg>
        </CanvasEdgeProvider>
      </ReactFlowProvider>,
    )
    const muted = container.querySelector(`g[data-edge-id="${other.id}"]`)!
    expect(muted.getAttribute('data-muted')).toBe('true')
    fireEvent.mouseEnter(muted)
    expect(muted.getAttribute('data-muted')).toBe('false')
    expect(container.querySelector(`g[data-edge-id="${edge.id}"]`)?.getAttribute('data-flowing')).toBe('true')
  })

  it('renders distinct visual kinds and triggers onDisconnect for media, continuation, and reference edges', () => {
    const onDisconnect = vi.fn()
    const src = newNodeId()
    const dst = newNodeId()
    const mediaEdge: CanvasEdge = {
      id: newEdgeId(),
      kind: 'media',
      source: src,
      target: dst,
      targetSlot: 'firstFrame' as MediaSlotName,
      targetSlotItemId: newSlotItemId(),
    }
    const contEdge: CanvasEdge = {
      id: newEdgeId(),
      kind: 'continuation',
      source: src,
      target: dst,
    }
    const refEdge: CanvasEdge = {
      id: newEdgeId(),
      kind: 'reference',
      source: src,
      target: dst,
    }

    const { container } = render(
      <ReactFlowProvider>
        <CanvasEdgeProvider value={{ t: translate, onDisconnect }}>
          <svg>
            <MediaCanvasEdge {...baseEdgeProps(mediaEdge, true)} />
            <ContinuationCanvasEdge {...baseEdgeProps(contEdge, false)} />
            <ReferenceCanvasEdge {...baseEdgeProps(refEdge, true)} />
          </svg>
        </CanvasEdgeProvider>
      </ReactFlowProvider>,
    )

    expect(container.querySelector(`[data-edge-id="${mediaEdge.id}"]`)?.getAttribute('data-edge-kind')).toBe('media')
    expect(container.querySelector(`[data-edge-id="${contEdge.id}"]`)?.getAttribute('data-edge-kind')).toBe('continuation')
    expect(container.querySelector(`[data-edge-id="${refEdge.id}"]`)?.getAttribute('data-edge-kind')).toBe('reference')

    // Continuation edge renders its persistent badge even when unselected
    expect(container.querySelector(`[data-edge-label-id="${contEdge.id}"]`)?.textContent).toContain('edgeContinuation')

    // Selected media & reference edges expose disconnect buttons
    const disconnectMediaBtn = container.querySelector(`[data-action="disconnect-edge"][data-edge-id="${mediaEdge.id}"]`) as HTMLButtonElement | null
    const disconnectRefBtn = container.querySelector(`[data-action="disconnect-edge"][data-edge-id="${refEdge.id}"]`) as HTMLButtonElement | null
    expect(disconnectMediaBtn).not.toBeNull()
    expect(disconnectRefBtn).not.toBeNull()

    fireEvent.click(disconnectMediaBtn!)
    expect(onDisconnect).toHaveBeenCalledWith(mediaEdge.id)
    fireEvent.click(disconnectRefBtn!)
    expect(onDisconnect).toHaveBeenCalledWith(refEdge.id)
  })

  it('shows persistent disconnect control and incompatible marker for incompatible edges', () => {
    const onDisconnect = vi.fn()
    const mediaEdge: CanvasEdge = {
      id: newEdgeId(),
      kind: 'media',
      source: newNodeId(),
      target: newNodeId(),
      targetSlot: 'referenceImages',
      targetSlotItemId: newSlotItemId(),
    }

    const { container } = render(
      <ReactFlowProvider>
        <CanvasEdgeProvider value={{ t: translate, onDisconnect }}>
          <svg>
            <MediaCanvasEdge
              {...baseEdgeProps(mediaEdge, false)}
              data={{ edge: mediaEdge, incompatible: true }}
            />
          </svg>
        </CanvasEdgeProvider>
      </ReactFlowProvider>,
    )

    expect(container.querySelector(`[data-edge-id="${mediaEdge.id}"]`)?.getAttribute('data-incompatible')).toBe('true')
    const label = container.querySelector(`[data-edge-label-id="${mediaEdge.id}"]`)
    expect(label?.getAttribute('data-incompatible')).toBe('true')
    expect(label?.textContent).toContain('slotUnsupportedBadge')

    const disconnectBtn = container.querySelector(`[data-action="disconnect-edge"][data-edge-id="${mediaEdge.id}"]`) as HTMLButtonElement | null
    expect(disconnectBtn).not.toBeNull()
    fireEvent.click(disconnectBtn!)
    expect(onDisconnect).toHaveBeenCalledWith(mediaEdge.id)
  })
})

describe('effective multi-output capacity validation and incompatible edge retention', () => {
  it('checks effective output count for incoming and existing inputs across single-slot and total model limits', () => {
    const taskId = newGenTaskId()
    const multiImage = makeImageNode({
      title: 'Two-up image',
      mediaView: {
        versions: [
          { taskId: newGenTaskId(), mediaIds: [newMediaObjectId()] },
          { taskId, mediaIds: [newMediaObjectId(), newMediaObjectId()] },
        ],
      },
    })
    const singleImage = makeImageNode({
      title: 'Single image',
      mediaView: {
        versions: [{ taskId: newGenTaskId(), mediaIds: [newMediaObjectId()] }],
      },
    })
    const fullModel = makeModelOption('video/multi-cap', 'video', {
      outputKind: 'video',
      supportsFirstFrame: true,
      supportsLastFrame: true,
      supportsReferenceImages: true,
      maxReferenceImages: 3,
      maxInputImages: 3,
      supportsLastFrameOutput: true,
    })

    expect(effectiveNodeOutputCount(multiImage)).toBe(2)
    expect(effectiveNodeOutputCount(singleImage)).toBe(1)

    const emptyVideo = makeVideoNode({ model: 'video/multi-cap' })

    // 1. Unselected 2-image source -> empty firstFrame (max 1) must be rejected before Remote
    const rejectedFirstFrame = validateConnectionAttempt({
      sourceId: multiImage.id,
      targetId: emptyVideo.id,
      sourceHandle: OUTPUT_HANDLE_ID,
      targetHandle: 'firstFrame',
      nodes: [multiImage, emptyVideo],
      edges: [],
      models: [fullModel],
    })
    expect(rejectedFirstFrame).toEqual({
      valid: false,
      reason: 'slot_limit_exceeded',
      slot: 'firstFrame',
      limit: 1,
      current: 0,
    })

    // 2. Selecting one image on the same source allows connecting to firstFrame
    const selectedMultiImage = makeImageNode({
      id: multiImage.id,
      title: 'Two-up image',
      mediaView: {
        versions: multiImage.data.nodeType === 'image_generation' ? multiImage.data.mediaView.versions : [],
        selected: { taskId, index: 1 },
      },
    })
    expect(effectiveNodeOutputCount(selectedMultiImage)).toBe(1)
    const allowedAfterSelect = validateConnectionAttempt({
      sourceId: selectedMultiImage.id,
      targetId: emptyVideo.id,
      sourceHandle: OUTPUT_HANDLE_ID,
      targetHandle: 'firstFrame',
      nodes: [selectedMultiImage, emptyVideo],
      edges: [],
      models: [fullModel],
    })
    expect(allowedAfterSelect).toMatchObject({
      valid: true,
      edge: { kind: 'media', source: selectedMultiImage.id, target: emptyVideo.id, targetSlot: 'firstFrame' },
    })

    // 3. Existing 2-image source in referenceImages + another 2-image source exceeds single-slot limit 3
    const videoWithTwoRef = makeVideoNode({
      model: 'video/multi-cap',
      mediaSlots: {
        referenceImages: [
          { id: newSlotItemId(), order: 0, required: true, source: { type: 'node_output', nodeId: multiImage.id } },
        ],
      },
    })
    const rejectedRefSlot = validateConnectionAttempt({
      sourceId: multiImage.id,
      targetId: videoWithTwoRef.id,
      sourceHandle: OUTPUT_HANDLE_ID,
      targetHandle: 'referenceImages',
      nodes: [multiImage, videoWithTwoRef],
      edges: [],
      models: [fullModel],
    })
    expect(rejectedRefSlot).toEqual({
      valid: false,
      reason: 'slot_limit_exceeded',
      slot: 'referenceImages',
      limit: 3,
      current: 2,
    })

    // 4. Existing 2-image source in referenceImages + 1 firstFrame = 3 total images (at maxInputImages=3);
    // connecting another 1-image source to empty lastFrame must be rejected by total model limit.
    const videoAtTotalLimit = makeVideoNode({
      model: 'video/multi-cap',
      mediaSlots: {
        firstFrame: [
          { id: newSlotItemId(), order: 0, required: true, source: { type: 'node_output', nodeId: singleImage.id } },
        ],
        referenceImages: [
          { id: newSlotItemId(), order: 0, required: true, source: { type: 'node_output', nodeId: multiImage.id } },
        ],
      },
    })
    const rejectedTotal = validateConnectionAttempt({
      sourceId: singleImage.id,
      targetId: videoAtTotalLimit.id,
      sourceHandle: OUTPUT_HANDLE_ID,
      targetHandle: 'lastFrame',
      nodes: [multiImage, singleImage, videoAtTotalLimit],
      edges: [],
      models: [fullModel],
    })
    expect(rejectedTotal).toEqual({
      valid: false,
      reason: 'slot_limit_exceeded',
      slot: 'lastFrame',
      limit: 3,
      current: 3,
    })

    // 5. Continuation also respects existing expanded image counts against maxInputImages
    const videoWithThreeRefs = makeVideoNode({
      model: 'video/multi-cap',
      mediaSlots: {
        referenceImages: [
          { id: newSlotItemId(), order: 0, required: true, source: { type: 'node_output', nodeId: multiImage.id } },
          { id: newSlotItemId(), order: 1, required: true, source: { type: 'node_output', nodeId: singleImage.id } },
        ],
      },
    })
    const upstreamVideo = makeVideoNode({ model: 'video/multi-cap' })
    const rejectedContTotal = validateConnectionAttempt({
      sourceId: upstreamVideo.id,
      targetId: videoWithThreeRefs.id,
      sourceHandle: CONTINUATION_HANDLE_ID,
      targetHandle: 'firstFrame',
      nodes: [multiImage, singleImage, upstreamVideo, videoWithThreeRefs],
      edges: [],
      models: [fullModel],
    })
    expect(rejectedContTotal).toEqual({
      valid: false,
      reason: 'slot_limit_exceeded',
      slot: 'firstFrame',
      limit: 3,
      current: 3,
    })
  })

  it('retains unsupported handles for existing incompatible edges while blocking new connections, and includes continuation in firstFrame count', () => {
    const upload = makeUploadNode('image')
    const slotItemId = newSlotItemId()
    const video = makeVideoNode({
      model: 'video/frames-only',
      mediaSlots: {
        referenceImages: [
          { id: slotItemId, order: 0, required: true, source: { type: 'node_output', nodeId: upload.id } },
        ],
      },
    })
    const framesOnlyModel = makeModelOption('video/frames-only', 'video', {
      outputKind: 'video',
      supportsFirstFrame: true,
      supportsLastFrame: true,
      supportsReferenceImages: false,
      maxInputImages: 2,
      supportsLastFrameOutput: true,
    })
    const edge: CanvasEdge = {
      id: newEdgeId(),
      kind: 'media',
      source: upload.id,
      target: video.id,
      targetSlot: 'referenceImages',
      targetSlotItemId: slotItemId,
    }

    // Incompatible edge is detected
    expect(isCanvasEdgeIncompatible(edge, [upload, video], [framesOnlyModel])).toBe(true)

    // resolveNodeHandles keeps referenceImages handle marked unsupported so the existing edge stays mounted
    const handles = resolveNodeHandles(video, framesOnlyModel.capabilities, [edge])
    const refHandle = handles.find(item => item.id === 'referenceImages')
    expect(refHandle).toMatchObject({ id: 'referenceImages', slot: 'referenceImages', unsupported: true })

    // New connections to the unsupported handle are still rejected
    const attempt = validateConnectionAttempt({
      sourceId: upload.id,
      targetId: video.id,
      sourceHandle: OUTPUT_HANDLE_ID,
      targetHandle: 'referenceImages',
      nodes: [upload, video],
      edges: [edge],
      models: [framesOnlyModel],
    })
    expect(attempt).toEqual({
      valid: false,
      reason: 'slot_unsupported',
      slot: 'referenceImages',
    })

    // Once disconnected and slot cleared, the unsupported handle disappears
    const cleanedVideo = makeVideoNode({ id: video.id, model: 'video/frames-only', mediaSlots: {} })
    const cleanedHandles = resolveNodeHandles(cleanedVideo, framesOnlyModel.capabilities, [])
    expect(cleanedHandles.some(item => item.id === 'referenceImages')).toBe(false)

    // Continuation occupancy is reflected in effective slot count for firstFrame
    const shot1 = makeVideoNode({ model: 'video/frames-only' })
    const shot2 = makeVideoNode({ model: 'video/frames-only' })
    const contEdge: CanvasEdge = {
      id: newEdgeId(),
      kind: 'continuation',
      source: shot1.id,
      target: shot2.id,
    }
    expect(countNodeSlotEffectiveItems(shot2, 'firstFrame', [shot1, shot2], [contEdge])).toBe(1)
    expect(countNodeSlotEffectiveItems(shot2, 'firstFrame', [shot1, shot2], [])).toBe(0)
  })

  it('refreshes target slot counts when connected source output selection or versions change without edge edits', () => {
    const doc = new Y.Doc()
    const mirror = new Mirror()
    const sourceId = newNodeId()
    const targetId = newNodeId()
    const task1 = newGenTaskId()
    const task2 = newGenTaskId()
    const slotItemId = newSlotItemId()
    const versions1 = [{ taskId: task1, mediaIds: [newMediaObjectId(), newMediaObjectId()] }]

    const srcNode = new Y.Map<unknown>()
    doc.getMap('nodes').set(sourceId, srcNode)
    srcNode.set('id', sourceId)
    srcNode.set('createdBy', 'person')
    const srcData = new Y.Map<unknown>()
    srcNode.set('data', srcData)
    srcData.set('nodeType', 'image_generation')
    srcData.set('title', 'Multi source')
    srcData.set('prompt', new Y.Text('Two frames'))
    srcData.set('params', {})
    srcData.set('mediaSlots', {})
    srcData.set('mediaView', { versions: versions1, selected: { taskId: task1, index: 0 } })
    const srcFrame = new Y.Map<unknown>()
    doc.getMap('nodeFrames').set(sourceId, srcFrame)
    srcFrame.set('position', { x: 0, y: 0 })

    const dstNode = new Y.Map<unknown>()
    doc.getMap('nodes').set(targetId, dstNode)
    dstNode.set('id', targetId)
    dstNode.set('createdBy', 'person')
    const dstData = new Y.Map<unknown>()
    dstNode.set('data', dstData)
    dstData.set('nodeType', 'video_generation')
    dstData.set('title', 'Shot 2')
    dstData.set('model', 'video/first-only')
    dstData.set('prompt', new Y.Text('Target shot'))
    dstData.set('params', {})
    dstData.set('mediaSlots', {
      firstFrame: [{ id: slotItemId, order: 0, required: true, source: { type: 'node_output', nodeId: sourceId } }],
    })
    dstData.set('mediaView', { versions: [] })
    const dstFrame = new Y.Map<unknown>()
    doc.getMap('nodeFrames').set(targetId, dstFrame)
    dstFrame.set('position', { x: 360, y: 0 })

    const graph = mirror.receive({ seq: 1, update: Y.encodeStateAsUpdate(doc) }, true)
    const targetCard = graph.nodes.find(item => item.id === targetId)!
    const registry = createDefaultNodeUiRegistry()
    const models = [
      makeModelOption('video/first-only', 'video', {
        outputKind: 'video',
        supportsFirstFrame: true,
        supportsLastFrame: false,
        supportsReferenceImages: false,
        supportsLastFrameOutput: true,
      }),
    ]

    const { container } = render(
      <ReactFlowProvider>
        <CanvasNodeProvider value={{ mirror, registry, urlFor: defaultMediaUrlFor, t: translate, models }}>
          <RegisteredNodeView
            id={targetCard.id}
            data={targetCard.data}
            type="video_generation"
            selected={false}
            dragging={false}
            isConnectable
            zIndex={0}
            positionAbsoluteX={360}
            positionAbsoluteY={0}
            draggable
            selectable
            deletable={false}
          />
        </CanvasNodeProvider>
      </ReactFlowProvider>,
    )

    const readFirstFrameLabel = () =>
      container.querySelector('[data-handle-id="firstFrame"]')?.getAttribute('aria-label') ?? ''

    // Initially 1 image selected on upstream source -> 1/1
    expect(readFirstFrameLabel()).toContain('(1/1)')

    // Deselect upstream output without changing edges or target node -> refreshes to 2/1
    act(() => {
      srcData.set('mediaView', { versions: versions1 })
      mirror.receive({ seq: 2, update: Y.encodeStateAsUpdate(doc) })
    })
    expect(readFirstFrameLabel()).toContain('(2/1)')

    // Re-select one image on upstream source -> refreshes back to 1/1
    act(() => {
      srcData.set('mediaView', { versions: versions1, selected: { taskId: task1, index: 1 } })
      mirror.receive({ seq: 3, update: Y.encodeStateAsUpdate(doc) })
    })
    expect(readFirstFrameLabel()).toContain('(1/1)')

    // New successful version with 3 images (no selection) -> refreshes to 3/1
    act(() => {
      srcData.set('mediaView', {
        versions: [
          ...versions1,
          { taskId: task2, mediaIds: [newMediaObjectId(), newMediaObjectId(), newMediaObjectId()] },
        ],
      })
      mirror.receive({ seq: 4, update: Y.encodeStateAsUpdate(doc) })
    })
    expect(readFirstFrameLabel()).toContain('(3/1)')

    mirror.dispose()
    doc.destroy()
  })
})
