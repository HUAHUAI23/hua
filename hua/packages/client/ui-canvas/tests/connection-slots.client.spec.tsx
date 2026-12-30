// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react'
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
  INPUT_HANDLE_ID,
  OUTPUT_HANDLE_ID,
  collectCanvasGraphViolations,
  countNodeSlotEffectiveItems,
  downstreamEdge,
  effectiveNodeOutputCount,
  isCanvasEdgeIncompatible,
  mediaSlotsForNodeType,
  projectCanvasEdgeToFlowEdge,
  resolveNodeHandles,
  validateConnectionAttempt,
} from '../src/client/connection-policy.ts'
import { withAssetReference } from '../src/client/asset-reference.ts'
import { assetUsage } from '../src/client/asset-usage.ts'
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

function makeGroupNode(nodeType: 'node_group' | 'node_group'): CanvasNode {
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

describe('node handles', () => {
  it('gives every node at most one input and one output', () => {
    const shapes = (node: CanvasNode) => resolveNodeHandles(node).map(item => `${item.type}:${item.id}:${item.position}`)
    const both = ['target:input:left', 'source:output:right']
    expect(shapes(makeVideoNode({ mediaSlots: { firstFrame: [makeSlotItem(newNodeId())] } }))).toEqual(both)
    expect(shapes(makeImageNode())).toEqual(both)
    expect(shapes(makeTextNode())).toEqual(both)
    expect(shapes(makeUploadNode('image'))).toEqual(['source:output:right'])
    expect(shapes(makeGroupNode('node_group'))).toEqual([])
    expect(shapes(makeGroupNode('node_group'))).toEqual([])
  })

  it('lists only the media slots a model can use', () => {
    expect(mediaSlotsForNodeType('video_generation', {
      outputKind: 'video', supportsFirstFrame: true, supportsLastFrame: false, supportsReferenceImages: true,
      maxReferenceImages: 2, maxInputImages: 3,
    }).map(({ slot, maxItems }) => [slot, maxItems])).toEqual([['firstFrame', 1], ['referenceImages', 2]])
    expect(mediaSlotsForNodeType('text')).toEqual([])
  })

  it('renders both handles with readable names in RegisteredNodeView', () => {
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
    data.set('prompt', new Y.Text('Wide shot'))
    data.set('params', {})
    data.set('mediaSlots', {})
    data.set('mediaView', { versions: [] })
    const frame = new Y.Map<unknown>()
    doc.getMap('nodeFrames').set(videoId, frame)
    frame.set('position', { x: 0, y: 0 })
    const card = mirror.receive({ seq: 1, update: Y.encodeStateAsUpdate(doc) }, true).nodes[0]!
    const { container } = render(
      <ReactFlowProvider>
        <CanvasNodeProvider value={{ mirror, registry: createDefaultNodeUiRegistry(), urlFor: defaultMediaUrlFor, t: translate }}>
          <RegisteredNodeView id={card.id} data={card.data} type="video_generation" selected={false} dragging={false}
            isConnectable zIndex={0} positionAbsoluteX={0} positionAbsoluteY={0} draggable selectable deletable={false} />
        </CanvasNodeProvider>
      </ReactFlowProvider>,
    )
    expect(Array.from(container.querySelectorAll('[data-handle-id]'), item => item.getAttribute('aria-label')))
      .toEqual(['handleInput', 'handleOutput'])
    mirror.dispose()
    doc.destroy()
  })
})

const bothModes = makeModelOption('video/both', 'video', {
  outputKind: 'video', supportsFirstFrame: true, supportsLastFrame: true, supportsReferenceImages: true,
  supportsReferenceVideos: true, supportsReferenceAudio: true, supportsLastFrameOutput: true,
})

/** Connect nodes and report the resulting use, or the reason it was refused. */
function connect(source: CanvasNode, target: CanvasNode, options: {
  edges?: CanvasEdge[]
  models?: GenerationModelOption[]
  others?: CanvasNode[]
  preferredMode?: 'frames' | 'references'
} = {}) {
  const { edges = [], models = [bothModes], others = [], preferredMode } = options
  const result = validateConnectionAttempt({
    sourceId: source.id, targetId: target.id, nodes: [source, target, ...others], edges, models, preferredMode,
  })
  if (!result.valid) return result.reason
  return result.edge.kind === 'media' ? result.edge.targetSlot : result.edge.kind
}

describe('connection use', () => {
  const image = makeImageNode()
  const video = (mediaSlots = {}) => makeVideoNode({ model: 'video/both', mediaSlots })
  const item = () => [makeSlotItem(image.id)]

  it('fills the first frame, then the last frame, then asks to switch', () => {
    expect(connect(image, video())).toBe('firstFrame')
    expect(connect(makeUploadNode('image'), video({ firstFrame: item() }), { others: [image] })).toBe('lastFrame')
    expect(connect(image, video({ lastFrame: item() }))).toBe('firstFrame')
    expect(connect(image, video({ firstFrame: item(), lastFrame: item() }))).toBe('frames_full')
  })

  it('adds images to the references of a node in reference mode', () => {
    expect(connect(makeUploadNode('image'), video({ referenceImages: item() }), { others: [image] })).toBe('referenceImages')
    expect(connect(image, video(), { preferredMode: 'references' })).toBe('referenceImages')
    const referencesOnly = makeModelOption('video/both', 'video', { outputKind: 'video', supportsReferenceImages: true })
    expect(connect(image, video(), { models: [referencesOnly] })).toBe('referenceImages')
  })

  it('uses uploaded video and audio as references and text and documents as context', () => {
    expect(connect(makeUploadNode('video'), video())).toBe('referenceVideos')
    const audio = makeUploadNode('image')
    if (audio.data.nodeType === 'local_upload' && audio.data.media) audio.data.media.kind = 'audio'
    expect(connect(audio, video())).toBe('referenceAudios')
    const text = makeTextNode()
    expect(connect(text, video())).toBe('reference')
    expect(connect(text, image)).toBe('reference')
    expect(connect(image, text)).toBe('reference')
    expect(connect(makeUploadNode('image'), image)).toBe('inputImages')
  })

  it('continues a video in frame mode, references it in reference mode, and follows a one-mode model', () => {
    const source = makeVideoNode({ model: 'video/both' })
    expect(connect(source, video())).toBe('continuation')
    expect(connect(source, video(), { preferredMode: 'references' })).toBe('referenceVideos')
    expect(connect(source, video({ referenceImages: item() }))).toBe('referenceVideos')
    const only = (capabilities: Partial<ModelMediaCapabilities>) => [makeModelOption('video/both', 'video', { outputKind: 'video', ...capabilities })]
    expect(connect(source, video({ referenceImages: item() }), { models: only({ supportsFirstFrame: true, supportsReferenceImages: true }) })).toBe('continuation')
    expect(connect(source, video(), { models: only({ supportsReferenceVideos: true }) })).toBe('referenceVideos')
    const noTail = makeModelOption('video/no-tail', 'video', { outputKind: 'video', supportsLastFrameOutput: false })
    expect(connect(makeVideoNode({ model: 'video/no-tail' }), video(), { models: [bothModes, noTail] })).toBe('referenceVideos')
  })

  it('never replaces an occupied first frame', () => {
    const source = makeVideoNode({ model: 'video/both' })
    expect(connect(source, video({ firstFrame: item() }))).toBe('first_frame_taken')
    const target = video()
    const edges: CanvasEdge[] = [{ id: newEdgeId(), kind: 'continuation', source: source.id, target: target.id }]
    expect(connect(source, target, { edges })).toBe('duplicate_edge')
    expect(connect(makeVideoNode({ model: 'video/both' }), target, { edges, others: [source] })).toBe('first_frame_taken')
    expect(connect(image, target, { edges, others: [source] })).toBe('lastFrame')
  })

  it('accepts media the model cannot use, so the node can explain it', () => {
    const framesOnly = makeModelOption('video/both', 'video', { outputKind: 'video', supportsFirstFrame: true })
    expect(connect(makeUploadNode('video'), video(), { models: [framesOnly] })).toBe('referenceVideos')
    const textToImage = makeModelOption('image/text', 'image', { outputKind: 'image' })
    expect(connect(image, makeImageNode({ model: 'image/text' }), { models: [textToImage] })).toBe('inputImages')
  })

  it('refuses connections that cannot mean anything', () => {
    const target = video()
    expect(connect(target, target)).toBe('self_loop')
    expect(connect(makeGroupNode('node_group'), target)).toBe('group_not_connectable')
    expect(connect(makeUploadNode(), target)).toBe('source_not_ready')
    expect(connect(target, image)).toBe('type_mismatch')
    expect(connect(image, makeUploadNode('image'))).toBe('type_mismatch')
    expect(validateConnectionAttempt({ sourceId: image.id, targetId: 'gone', nodes: [image], edges: [] }))
      .toEqual({ valid: false, reason: 'missing_node' })
    const text = makeTextNode()
    expect(connect(text, target, { edges: [{ id: newEdgeId(), kind: 'reference', source: text.id, target: target.id }] }))
      .toBe('duplicate_edge')
    const upstream = makeVideoNode({ model: 'video/both' })
    const middle = makeVideoNode({ model: 'video/both' })
    expect(connect(target, upstream, { others: [middle], edges: [
      { id: newEdgeId(), kind: 'continuation', source: upstream.id, target: middle.id },
      { id: newEdgeId(), kind: 'continuation', source: middle.id, target: target.id },
    ] })).toBe('cycle')
  })
})

describe('downstreamEdge', () => {
  it('connects a new node by the same rules', () => {
    const image = makeImageNode()
    const video = makeVideoNode()
    const target = makeVideoNode({ model: 'video/ref' })
    const input = { nodes: [image, video], edges: [], sourceId: image.id }
    expect(downstreamEdge(input, target)).toMatchObject({ kind: 'media', targetSlot: 'firstFrame' })
    const models = [makeModelOption('video/ref', 'video', { outputKind: 'video', supportsReferenceVideos: true })]
    expect(downstreamEdge({ ...input, sourceId: video.id }, target)).toMatchObject({ kind: 'continuation' })
    expect(downstreamEdge({ ...input, sourceId: video.id, models }, target)).toMatchObject({ targetSlot: 'referenceVideos' })
    expect(downstreamEdge({ ...input, sourceId: video.id }, makeImageNode())).toBeUndefined()
    // The new node's model takes no reference images, so the menu leaves it out.
    const textOnly = [makeModelOption('image/text-only', 'image', { outputKind: 'image' })]
    expect(downstreamEdge({ ...input, models: textOnly }, makeImageNode({ model: 'image/text-only' }))).toBeUndefined()
    expect(downstreamEdge({ ...input, nodes: [] }, target)).toBeUndefined()
  })
})

describe('collectCanvasGraphViolations & edge projection', () => {
  it('projects media, continuation, and reference edges to the same two handles and validates graph invariants', () => {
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

    for (const edge of [mediaEdge, contEdge, refEdge]) {
      expect(projectCanvasEdgeToFlowEdge(edge)).toMatchObject({
        id: edge.id, type: edge.kind, sourceHandle: OUTPUT_HANDLE_ID, targetHandle: INPUT_HANDLE_ID, data: { edge },
      })
    }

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

    expect(container.querySelector(`[data-action="disconnect-edge"][data-edge-id="${contEdge.id}"]`)).toBeNull()
    expect(container.textContent).toBe('')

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

  it('marks incompatible edges and exposes scissors only on hover', () => {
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
    expect(container.querySelector('[data-action="disconnect-edge"]')).toBeNull()
    fireEvent.mouseEnter(container.querySelector(`g[data-edge-id="${mediaEdge.id}"]`)!)
    expect(container.textContent).toBe('')

    const disconnectBtn = container.querySelector(`[data-action="disconnect-edge"][data-edge-id="${mediaEdge.id}"]`) as HTMLButtonElement | null
    expect(disconnectBtn).not.toBeNull()
    fireEvent.click(disconnectBtn!)
    expect(onDisconnect).toHaveBeenCalledWith(mediaEdge.id)
  })
})

describe('media limits', () => {
  const taskId = newGenTaskId()
  const versions = [{ taskId, mediaIds: [newMediaObjectId(), newMediaObjectId()] }]
  const pair = makeImageNode({ mediaView: { versions } })
  const single = makeImageNode()
  const model = makeModelOption('video/both', 'video', {
    ...bothModes.capabilities!, maxReferenceImages: 3, maxInputImages: 3,
  })

  it('asks for one image when a source with several is used as a frame', () => {
    const target = makeVideoNode({ model: 'video/both' })
    expect(effectiveNodeOutputCount(pair)).toBe(2)
    expect(connect(pair, target)).toBe('select_one_output')
    const selected = makeImageNode({ mediaView: { versions, selected: { taskId, index: 1 } } })
    expect(effectiveNodeOutputCount(selected)).toBe(1)
    expect(connect(selected, target)).toBe('firstFrame')
  })

  it('counts every image a connected source sends against the slot and model limits', () => {
    const other = makeImageNode({ mediaView: { versions } })
    const references = makeVideoNode({ model: 'video/both', mediaSlots: { referenceImages: [makeSlotItem(pair.id)] } })
    expect(validateConnectionAttempt({ sourceId: other.id, targetId: references.id, nodes: [pair, other, references], edges: [], models: [model] }))
      .toEqual({ valid: false, reason: 'slot_limit_exceeded', slot: 'referenceImages', limit: 3, current: 2 })
    const mixed = makeVideoNode({ model: 'video/both', mediaSlots: {
      firstFrame: [makeSlotItem(single.id)], referenceImages: [makeSlotItem(pair.id)],
    } })
    expect(validateConnectionAttempt({ sourceId: single.id, targetId: mixed.id, nodes: [pair, single, mixed], edges: [], models: [model] }))
      .toEqual({ valid: false, reason: 'slot_limit_exceeded', slot: 'lastFrame', limit: 3, current: 3 })
  })

  it('marks edges the model cannot use and counts a continuation as the first frame', () => {
    const slot = makeSlotItem(single.id)
    const video = makeVideoNode({ model: 'video/frames-only', mediaSlots: { referenceImages: [slot] } })
    const framesOnly = makeModelOption('video/frames-only', 'video', { outputKind: 'video', supportsFirstFrame: true })
    const edge: CanvasEdge = {
      id: newEdgeId(), kind: 'media', source: single.id, target: video.id, targetSlot: 'referenceImages', targetSlotItemId: slot.id,
    }
    expect(isCanvasEdgeIncompatible(edge, [single, video], [framesOnly])).toBe(true)
    expect(connect(single, video, { edges: [edge], models: [framesOnly] })).toBe('firstFrame')
    const shot = makeVideoNode()
    const continued: CanvasEdge = { id: newEdgeId(), kind: 'continuation', source: shot.id, target: video.id }
    expect(countNodeSlotEffectiveItems(video, 'firstFrame', [shot, video], [continued])).toBe(1)
    expect(countNodeSlotEffectiveItems(video, 'firstFrame', [shot, video], [])).toBe(0)
  })
})

describe('story asset references', () => {
  const media = newMediaObjectId()
  const video = makeVideoNode({ model: 'video/both' })
  const item = { id: newSlotItemId(), order: 0, required: true, source: { type: 'media_object' as const, mediaObjectId: media } }

  it('preserves the prompt and existing inputs, rejecting duplicate, full and unsupported slots', () => {
    const image = makeImageNode({ model: 'image/edit', mediaSlots: { inputImages: [item] } })
    const model = makeModelOption('image/edit', 'image', { outputKind: 'image', supportsReferenceImages: true, maxInputImages: 1 })
    const other = newMediaObjectId()
    expect(withAssetReference(image, other, [], [model], false)).toBe('connectionSlotLimit')
    expect(withAssetReference(image, media, [], [model], false)).toBe('duplicateReference')
    expect(withAssetReference(image, other, [], [{ ...model, capabilities: { outputKind: 'image' } }], false)).toBe('unsupportedReferenceImages')
    expect(withAssetReference(image, other, [], undefined, false)).toMatchObject({
      prompt: 'Sunlit mountain ridge', mediaSlots: { inputImages: [item, { order: 1, source: { mediaObjectId: other } }] },
    })
  })

  it('keeps existing frames and continuation edges intact', () => {
    expect(withAssetReference(video, media, [], [bothModes], false)).toMatchObject({
      mediaSlots: { referenceImages: [{ source: item.source }] },
    })
    expect(withAssetReference(video, media, [], [bothModes], true)).toBe('framesWithReferences')
    const framed = makeVideoNode({ model: 'video/both', mediaSlots: { firstFrame: [item] } })
    expect(withAssetReference(framed, media, [], [bothModes], false)).toBe('framesWithReferences')
  })

  it('indexes exact prompt keys, direct inputs and connected uploads without merging equal titles', () => {
    const upload = makeUploadNode('image')
    if (upload.data.nodeType !== 'local_upload' || !upload.data.media) throw new Error('Missing image')
    const a = makeVideoNode({ mediaSlots: { referenceImages: [makeSlotItem(upload.id)] } })
    const b = makeVideoNode({ mediaSlots: { referenceImages: [item] } })
    const text = makeTextNode()
    if (text.data.nodeType !== 'text') throw new Error('Missing text')
    const index = assetUsage([upload, a, b, { ...text, data: { ...text.data, text: '@char_iris-2 @var_iris-rain @var_iris-rain @@char_iris' } }])
    expect(index.has('char_iris')).toBe(false)
    expect(index.get('var_iris-rain')).toHaveLength(1)
    expect(index.get(upload.data.media.mediaObjectId)?.map(node => node.id)).toEqual([upload.id, a.id])
    expect(index.get(media)?.map(node => node.id)).toEqual([b.id])
  })
})
