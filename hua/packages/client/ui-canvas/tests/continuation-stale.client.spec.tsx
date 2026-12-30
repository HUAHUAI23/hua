// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ReactFlowProvider } from '@xyflow/react'
import * as Y from 'yjs'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ScriptIdSchema, type CanvasEdge, type CanvasNode, type ModelKey } from '@hua/contracts'
import { newCanvasId, newEdgeId, newGenTaskId, newMediaObjectId, newNodeId, newSlotItemId, type MediaObjectId, type NodeId } from '@hua/ids'
import {
  collectDownstreamRunnablePlan,
  continuationRunOrder,
  continuationSourceOf,
  continuationsOf,
  hasDownstreamRunnableNodes,
  resolveContinuationPreview,
} from '../src/client/continuation.ts'
import { Mirror } from '../src/client/mirror.ts'
import { defaultMediaUrlFor, type CanvasNodeRuntimeState, type CanvasTranslate } from '../src/client/node-registry.ts'
import { CanvasNodeProvider, createDefaultNodeUiRegistry, RegisteredNodeView } from '../src/client/node-renderer.tsx'
import { FlowGroupNodeCard, NodeGroupNodeCard } from '../src/client/group-node.tsx'
import { RunSlot } from '../src/client/node-toolbar.tsx'
import { CanvasEdits } from '../src/client/editor-draft.ts'
import { createPendingNodeEditStore } from '../src/client/pending-edits.ts'
import { SelectionRun } from '../src/client/selection-run.tsx'
import { NodeRunOverlay } from '../src/client/node-run-overlay.tsx'
import { createNodeRuntimeStore } from '../src/client/node-runtime.ts'
import { Surface, type CanvasGenerationBridge } from '../src/client/surface.tsx'
import { VideoGenerationCard } from '../src/client/video-node.tsx'
import type { CanvasFlowActions, CanvasNodeRunStateUpdate, GenerationModelOption } from '../src/types.ts'

beforeAll(() => {
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
  if (!globalThis.DOMMatrixReadOnly) {
    Object.defineProperty(globalThis, 'DOMMatrixReadOnly', {
      configurable: true,
      value: class DOMMatrixReadOnly {
        m22 = 1
        m41 = 0
        m42 = 0
      },
    })
  }
})

afterEach(() => {
  cleanup()
})

const ZH_DICT: Record<string, string> = {
  agentBadge: 'Agent',
  noModelSelected: '未选择模型',
  videoEmpty: '暂无视频输出',
  videoPromptEmpty: '暂无提示词',
  videoFailed: '视频生成失败',
  videoPosterUnavailable: '封面预览不可用',
  versions: '版本',
  run: '运行',
  cancel: '取消',
  queued: '排队中',
  submitting: '正在提交…',
  running: '生成中…',
  downloading: '正在准备结果…',
  cancelling: '正在取消…',
  runStateFailed: '失败',
  skipped: '因上游失败跳过',
  skippedDetail: '上游节点失败，已跳过此节点。',
  cancelled: '已取消',
  unknown: '等待确认',
  succeeded: '已完成',
  retryRun: '重试',
  taskError: '生成失败，请检查模型连接后重试。',
  unknownConfirmTitle: '确认重试',
  unknownConfirmBody: '厂商可能已接受任务，确认后才会重试。再次运行可能产生重复费用。',
  unknownConfirmAction: '确认并重试',
  continuationOf: '接 {node}',
  continuationWaiting: '等 {node}',
  continuationWaitingHint: '{node} 正在生成，这条视频从它的尾帧接着拍',
  continuationRunTogether: '连同 {node} 一起生成',
  continuationNoSource: '{node} 还没有视频，这一镜要从它的尾帧接着拍',
  continuationStale: '{node} 已换了版本，这条视频接的还是旧版本的尾帧',
  continuationTailFrame: '上游尾帧',
  continuationWaitingUpstream: '等待上游生成尾帧',
  continuationTailFrameUnavailable: '尾帧预览不可用',
  staleBadge: '已过期',
  uploadUpdated: '素材已更新',
  staleUpstreamUpdated: '上游版本已更新',
  runGroup: '运行整组',
  estimatedCost: '预计 {amount} 额度',
  rerunNode: '重新运行',
  rerunDownstream: '从此处向下重跑',
  slotFirstFrame: '首帧',
  slotLastFrame: '尾帧',
  slotReferenceImages: '参考图',
  slotReferenceVideos: '参考视频',
  slotReferenceAudios: '参考音频',
  slotReference: '引用',
  slotVideoOutput: '视频输出',
  slotContinuationOutput: '接续输出',
  slotUnsupportedBadge: '不兼容',
  preview: '节点预览',
  add: '添加文本',
  title: '文本',
  fit: '适应视图',
  loading: '正在打开画布…',
  empty: '添加生图或文本节点以开始创作。',
  offline: '画布连接已断开。',
  retry: '重新连接',
  failed: '无法保存更改。',
  input: '新节点文本',
  zoomIn: '放大',
  zoomOut: '缩小',
  missingModel: '请先选择模型。',
  missing: '请输入提示词。',
  invalidParams: '请检查模型参数后再运行。',
  noConnection: '没有可用的模型连接。',
}

const t = ((key: string, params: Record<string, string> = {}) => (ZH_DICT[key] ?? key)
  .replace(/\{(\w+)\}/g, (match, name: string) => params[name] ?? match)) as CanvasTranslate

function makeVideoNode(options: {
  id?: NodeId
  title: string
  parentId?: NodeId
  versions?: ReadonlyArray<{ taskId: ReturnType<typeof newGenTaskId>; mediaIds: MediaObjectId[] }>
  selected?: { taskId: ReturnType<typeof newGenTaskId>; index: number }
}): CanvasNode {
  return {
    id: options.id ?? newNodeId(),
    createdBy: 'person',
    frame: {
      position: { x: 0, y: 0 },
      size: { width: 280, height: 240 },
      ...(options.parentId ? { parentId: options.parentId } : {}),
    },
    data: {
      nodeType: 'video_generation',
      title: options.title,
      prompt: 'cinematic night street',
      model: 'seedance-2.0-mini' as ModelKey,
      params: { duration: '5s' },
      mediaSlots: {},
      mediaView: {
        versions: options.versions ? options.versions.map(v => ({ taskId: v.taskId, mediaIds: [...v.mediaIds] })) : [],
        ...(options.selected ? { selected: options.selected } : {}),
      },
    },
  }
}

function makeImageNode(options: { id?: NodeId; title: string; parentId?: NodeId }): CanvasNode {
  return {
    id: options.id ?? newNodeId(),
    createdBy: 'person',
    frame: {
      position: { x: 0, y: 0 },
      size: { width: 280, height: 240 },
      ...(options.parentId ? { parentId: options.parentId } : {}),
    },
    data: {
      nodeType: 'image_generation',
      title: options.title,
      prompt: 'portrait',
      model: 'seedream-5.5' as ModelKey,
      params: {},
      mediaSlots: {},
      mediaView: { versions: [] },
    },
  }
}

function makeTextNode(options: { id?: NodeId; title: string }): CanvasNode {
  return {
    id: options.id ?? newNodeId(),
    createdBy: 'person',
    frame: { position: { x: 0, y: 0 }, size: { width: 260, height: 120 } },
    data: { nodeType: 'text', title: options.title, text: 'notes' },
  }
}

function makeFlowGroup(id: NodeId, title: string): CanvasNode {
  return {
    id,
    createdBy: 'person',
    frame: { position: { x: 0, y: 0 }, size: { width: 500, height: 320 } },
    data: { nodeType: 'node_group', title },
  }
}

function writeVideoNodeToDoc(doc: Y.Doc, node: CanvasNode): void {
  const nodeData = node.data
  if (nodeData.nodeType !== 'video_generation') return
  doc.transact(() => {
    const yNode = new Y.Map<unknown>()
    yNode.set('id', node.id)
    yNode.set('createdBy', node.createdBy)
    const yData = new Y.Map<unknown>()
    yData.set('nodeType', 'video_generation')
    yData.set('title', nodeData.title)
    yData.set('prompt', new Y.Text(nodeData.prompt))
    if (nodeData.model) yData.set('model', nodeData.model)
    yData.set('params', nodeData.params)
    yData.set('mediaSlots', nodeData.mediaSlots)
    yData.set('mediaView', nodeData.mediaView)
    yNode.set('data', yData)
    doc.getMap('nodes').set(node.id, yNode)
    const yFrame = new Y.Map<unknown>()
    yFrame.set('position', node.frame.position)
    yFrame.set('size', node.frame.size)
    doc.getMap('nodeFrames').set(node.id, yFrame)
  })
}

function writeEdgeToDoc(doc: Y.Doc, edge: CanvasEdge): void {
  doc.transact(() => {
    const yEdge = new Y.Map<unknown>()
    yEdge.set('id', edge.id)
    yEdge.set('source', edge.source)
    yEdge.set('target', edge.target)
    yEdge.set('kind', edge.kind)
    if (edge.kind === 'media') {
      yEdge.set('targetSlot', edge.targetSlot)
      yEdge.set('targetSlotItemId', edge.targetSlotItemId)
    }
    doc.getMap('edges').set(edge.id, yEdge)
  })
}

describe('continuation and downstream pure domain logic (ported from mina)', () => {
  it('resolves continuationSourceOf, multi-hop continuationsOf, and protects against cycles', () => {
    const a = makeVideoNode({ title: 'Shot A' })
    const b = makeVideoNode({ title: 'Shot B' })
    const c = makeVideoNode({ title: 'Shot C' })
    const img = makeImageNode({ title: 'Image D' })
    const edges: CanvasEdge[] = [
      { id: newEdgeId(), source: a.id, target: b.id, kind: 'continuation' },
      { id: newEdgeId(), source: b.id, target: c.id, kind: 'continuation' },
      { id: newEdgeId(), source: a.id, target: img.id, kind: 'media', targetSlot: 'inputImages', targetSlotItemId: newSlotItemId() },
    ]

    expect(continuationSourceOf(a, edges)).toBeUndefined()
    expect(continuationSourceOf(b, edges)).toBe(a.id)
    expect(continuationSourceOf(c, edges)).toBe(b.id)
    expect(continuationSourceOf(img, edges)).toBeUndefined()
    expect(continuationsOf([a, b, c, img], edges, a.id).map(node => node.id)).toEqual([b.id, c.id])

    const cyclicEdges: CanvasEdge[] = [
      ...edges,
      { id: newEdgeId(), source: c.id, target: a.id, kind: 'continuation' },
    ]
    expect(continuationsOf([a, b, c], cyclicEdges, a.id).map(node => node.id)).toEqual([b.id, c.id])
  })

  it('computes continuationRunOrder across groups and drops cyclic target dependencies', () => {
    const g1 = newNodeId()
    const g2 = newNodeId()
    const a = makeVideoNode({ title: 'Shot A', parentId: g1 })
    const b = makeVideoNode({ title: 'Shot B', parentId: g2 })
    const nodes = [makeFlowGroup(g1, 'G1'), makeFlowGroup(g2, 'G2'), a, b]
    const edges: CanvasEdge[] = [
      { id: newEdgeId(), source: a.id, target: b.id, kind: 'continuation' },
    ]

    const order = continuationRunOrder(nodes, edges, [g1, g2])
    expect(order.get(g2)).toBe(g1)
    expect(order.has(g1)).toBe(false)

    const cyclicEdges: CanvasEdge[] = [
      ...edges,
      { id: newEdgeId(), source: b.id, target: a.id, kind: 'continuation' },
    ]
    expect(continuationRunOrder(nodes, cyclicEdges, [g1, g2]).size).toBe(0)
  })

  it('resolves continuation preview from upstream selected version or latest version', () => {
    const t1 = newGenTaskId()
    const t2 = newGenTaskId()
    const m1 = newMediaObjectId()
    const m2 = newMediaObjectId()
    const upstream = makeVideoNode({
      title: '镜头 1：雨夜开场',
      versions: [
        { taskId: t1, mediaIds: [m1] },
        { taskId: t2, mediaIds: [m2] },
      ],
      selected: { taskId: t1, index: 0 },
    })
    const downstream = makeVideoNode({ title: '镜头 2：特写推镜' })
    const edge: CanvasEdge = { id: newEdgeId(), source: upstream.id, target: downstream.id, kind: 'continuation' }
    const byId = new Map<NodeId, CanvasNode>([[upstream.id, upstream], [downstream.id, downstream]])

    const pinned = resolveContinuationPreview(downstream, id => byId.get(id), [edge])
    expect(pinned).toEqual({
      edgeId: edge.id,
      sourceNodeId: upstream.id,
      sourceTitle: '镜头 1：雨夜开场',
      mediaId: m1,
    })

    const upstreamLatest = makeVideoNode({
      id: upstream.id,
      title: '镜头 1：雨夜开场',
      versions: [
        { taskId: t1, mediaIds: [m1] },
        { taskId: t2, mediaIds: [m2] },
      ],
    })
    byId.set(upstream.id, upstreamLatest)
    const latest = resolveContinuationPreview(downstream, id => byId.get(id), [edge])
    expect(latest?.mediaId).toBe(m2)
  })

  it('collects topological downstream runnable plan ignoring reference edges and non-runnable nodes', () => {
    const a = makeVideoNode({ title: 'A' })
    const b = makeVideoNode({ title: 'B' })
    const c = makeImageNode({ title: 'C' })
    const d = makeVideoNode({ title: 'D' })
    const note = makeTextNode({ title: 'Note' })
    const nodes = [a, b, c, d, note]
    const edges: CanvasEdge[] = [
      { id: newEdgeId(), source: a.id, target: b.id, kind: 'continuation' },
      { id: newEdgeId(), source: a.id, target: c.id, kind: 'media', targetSlot: 'inputImages', targetSlotItemId: newSlotItemId() },
      { id: newEdgeId(), source: b.id, target: d.id, kind: 'continuation' },
      { id: newEdgeId(), source: c.id, target: d.id, kind: 'media', targetSlot: 'referenceImages', targetSlotItemId: newSlotItemId() },
      { id: newEdgeId(), source: d.id, target: note.id, kind: 'reference' },
    ]
    const byId = new Map(nodes.map(n => [n.id, n]))

    expect(hasDownstreamRunnableNodes(a.id, id => byId.get(id), edges)).toBe(true)
    expect(hasDownstreamRunnableNodes(d.id, id => byId.get(id), edges)).toBe(false)

    const plan = collectDownstreamRunnablePlan(a.id, nodes, edges)
    expect(plan.hasCycle).toBe(false)
    expect(plan.order[0]).toBe(a.id)
    expect(plan.order[plan.order.length - 1]).toBe(d.id)
    expect(new Set(plan.order)).toEqual(new Set([a.id, b.id, c.id, d.id]))
    expect(plan.predecessors.get(d.id)?.slice().sort()).toEqual([b.id, c.id].sort())

    const cyclic = collectDownstreamRunnablePlan(a.id, nodes, [
      ...edges,
      { id: newEdgeId(), source: d.id, target: a.id, kind: 'continuation' },
    ])
    expect(cyclic.hasCycle).toBe(true)
  })
})

describe('VideoGenerationCard continuation tail-frame preview', () => {
  it('renders tail-frame thumbnail with upstream label and reacts to upstream version changes in Y.Doc', () => {
    const doc = new Y.Doc()
    const t1 = newGenTaskId()
    const t2 = newGenTaskId()
    const m1 = newMediaObjectId()
    const m2 = newMediaObjectId()
    const upstream = makeVideoNode({
      title: '镜头 1：雨夜开场',
      versions: [{ taskId: t1, mediaIds: [m1] }],
    })
    const downstream = makeVideoNode({ title: '镜头 2：特写推镜' })
    writeVideoNodeToDoc(doc, upstream)
    writeVideoNodeToDoc(doc, downstream)
    writeEdgeToDoc(doc, { id: newEdgeId(), source: upstream.id, target: downstream.id, kind: 'continuation' })

    const mirror = new Mirror()
    mirror.receive({ seq: 1, update: Y.encodeStateAsUpdate(doc) }, true)
    const registry = createDefaultNodeUiRegistry()
    const onOpenMedia = vi.fn(() => true)

    render(
      <ReactFlowProvider>
        <CanvasNodeProvider
          value={{
            mirror,
            registry,
            urlFor: defaultMediaUrlFor,
            t,
            onOpenMedia,
          }}
        >
          <RegisteredNodeView
            id={downstream.id}
            type="video_generation"
            data={{ nodeId: downstream.id, nodeType: 'video_generation', title: downstream.data.title }}
            selected={false}
            dragging={false}
            draggable
            selectable
            deletable
            zIndex={0}
            isConnectable
            positionAbsoluteX={0}
            positionAbsoluteY={0}
          />
        </CanvasNodeProvider>
      </ReactFlowProvider>,
    )

    const preview = screen.getByTestId('video-continuation-preview')
    expect(preview.getAttribute('data-continuation-source')).toBe(upstream.id)
    expect(preview.getAttribute('data-continuation-state')).toBe('ready')
    expect(screen.getByTestId('video-continuation-label').textContent).toBe('接 镜头 1：雨夜开场')

    const thumb = screen.getByAltText('接 镜头 1：雨夜开场') as HTMLImageElement
    expect(thumb.getAttribute('src')).toBe(`/hua/media/${m1}?v=tail_frame`)

    fireEvent.click(thumb.closest('button')!)
    expect(onOpenMedia).toHaveBeenCalledWith({
      items: [{
        mediaId: m1,
        kind: 'image',
        title: '接 镜头 1：雨夜开场',
        src: `/hua/media/${m1}?v=tail_frame`,
      }],
      index: 0,
      source: 'canvas',
    })

    // Upstream adds v2 and renames -> downstream tail-frame preview updates reactively.
    act(() => {
      writeVideoNodeToDoc(doc, makeVideoNode({
        id: upstream.id,
        title: '镜头 1：雨夜长镜头',
        versions: [
          { taskId: t1, mediaIds: [m1] },
          { taskId: t2, mediaIds: [m2] },
        ],
      }))
      mirror.receive({ seq: 2, update: Y.encodeStateAsUpdate(doc) })
    })

    expect(screen.getByTestId('video-continuation-label').textContent).toBe('接 镜头 1：雨夜长镜头')
    const updatedThumb = screen.getByAltText('接 镜头 1：雨夜长镜头') as HTMLImageElement
    expect(updatedThumb.getAttribute('src')).toBe(`/hua/media/${m2}?v=tail_frame`)
  })

  it('shows waiting state when upstream has no output yet and handles tail-frame load error', () => {
    const node = makeVideoNode({ title: '镜头 2' })
    const sourceId = newNodeId()
    const edgeId = newEdgeId()
    const { rerender } = render(
      <VideoGenerationCard
        id={node.id}
        node={node}
        selected={false}
        urlFor={defaultMediaUrlFor}
        t={t}
        continuationPreview={{ edgeId, sourceNodeId: sourceId, sourceTitle: '镜头 1' }}
      />,
    )

    expect(screen.getByTestId('video-continuation-preview').getAttribute('data-continuation-state')).toBe('waiting')
    expect(screen.getByTestId('video-continuation-hint').textContent).toBe('等待上游生成尾帧')

    const m1 = newMediaObjectId()
    rerender(
      <VideoGenerationCard
        id={node.id}
        node={node}
        selected={false}
        urlFor={defaultMediaUrlFor}
        t={t}
        continuationPreview={{ edgeId, sourceNodeId: sourceId, sourceTitle: '镜头 1', mediaId: m1 }}
      />,
    )
    vi.useFakeTimers()
    try {
      for (const delay of [1000, 3000, 10000]) {
        const img = screen.getByAltText('接 镜头 1')
        fireEvent.error(img)
        act(() => { vi.advanceTimersByTime(delay) })
        expect(screen.getByAltText('接 镜头 1')).not.toBe(img)
      }
      fireEvent.error(screen.getByAltText('接 镜头 1'))
    } finally {
      vi.useRealTimers()
    }
    expect(screen.getByTestId('video-continuation-preview').getAttribute('data-continuation-state')).toBe('error')
    expect(screen.getByTestId('video-continuation-hint').textContent).toBe('尾帧预览不可用')
  })
})

describe('VideoGenerationCard continuation actions', () => {
  const node = makeVideoNode({ title: '镜头 2' })
  const model: GenerationModelOption = {
    key: 'seedance-2.0-mini' as ModelKey, kind: 'video', displayName: 'Seedance 2.0 Mini', ui: { defaults: {}, fields: [] }, hasConnection: true,
  }
  const sourceNodeId = newNodeId()
  const card = (props: Partial<Parameters<typeof VideoGenerationCard>[0]>) => <VideoGenerationCard id={node.id} node={node}
    selected={false} urlFor={defaultMediaUrlFor} t={t} models={[model]}
    continuationPreview={{ edgeId: newEdgeId(), sourceNodeId, sourceTitle: '镜头 1' }} {...props} />

  it('runs a source without a video together with this one', async () => {
    const start = newNodeId()
    const runDownstream = vi.fn().mockResolvedValue({ id: 'run' })
    const run = vi.fn()
    const flows: CanvasFlowActions = { run, cancel: vi.fn(), runDownstream }
    render(card({ flows, continuationStart: start }))
    const button = screen.getByRole('button', { name: '连同 镜头 1 一起生成' })
    expect(button.title).toBe('镜头 1 还没有视频，这一镜要从它的尾帧接着拍')
    fireEvent.click(button)
    await waitFor(() => { expect(runDownstream).toHaveBeenCalledWith({ nodeId: start, until: node.id }) })
    expect(run).not.toHaveBeenCalled()
  })

  it('names the source it waits for and locates it', () => {
    const onLocateNode = vi.fn()
    render(card({ continuationBusy: true, continuationStart: sourceNodeId, onLocateNode }))
    expect(screen.queryByTestId('video-continuation-run-together')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '等 镜头 1' }))
    expect(onLocateNode).toHaveBeenCalledWith(sourceNodeId)
  })
})

function prices(video: 'cloud' | 'byok' = 'cloud') {
  const listeners = new Set<() => void>()
  const cloud = { summary: 'Pro', blocked: undefined, revision: 1 }
  let state: ReturnType<import('@hua/ui-settings-models/client').ModelBilling['get']> = {
    failed: false, sources: { image: 'cloud', video }, cloud,
  }
  const billing = {
    get: () => state, DraftNotice: () => null, openModels: vi.fn(), openAccount: vi.fn(),
    subscribe: (notify: () => void) => { listeners.add(notify); return () => { listeners.delete(notify) } },
  }
  const quoteNode = vi.fn(async (_id: NodeId, _signal: AbortSignal, _predecessors?: readonly NodeId[]) => ({ amount: 12, expiresAt: Date.now() + 60_000 }))
  function offline(source: 'cloud' | 'byok') {
    act(() => {
      state = { ...state, sources: { image: source, video: source }, cloud: { ...cloud, blocked: '离线' } }
      for (const notify of listeners) notify()
    })
  }
  return { billing, quoteNode, offline }
}

describe('Cloud prices before submission', () => {
  it.each(['group', 'section'])('prices a single selected %s from its toolbar and blocks only cloud runs offline', async kind => {
    const group = makeFlowGroup(newNodeId(), 'Group')
    const section: CanvasNode = {
      ...group, id: newNodeId(), data: { nodeType: 'node_group', title: 'Section', config: {
        section: { kind: 'episode_shots', episodeId: { scriptId: ScriptIdSchema.parse(newNodeId()), episode: 1 } },
      } },
    }
    const nested = { ...group, frame: { ...group.frame, parentId: section.id } }
    const a = makeImageNode({ title: 'A', parentId: group.id })
    const b = makeImageNode({ title: 'B', parentId: group.id })
    const target = kind === 'group' ? nested : section
    const Card = kind === 'group' ? FlowGroupNodeCard : NodeGroupNodeCard
    const toolbar = document.createElement('span')
    const { billing, quoteNode, offline } = prices()
    const runGroup = vi.fn(async () => ({ id: 'group' }))
    const view = render(<RunSlot.Provider value={{ id: target.id, element: toolbar, disabled: false, changeMode: vi.fn(), fit: vi.fn() }}>
      <Card id={target.id} node={target} selected urlFor={defaultMediaUrlFor} t={t}
        nodes={[section, nested, a, b, makeImageNode({ title: 'Other' })]} groupMembers={kind === 'group' ? [a, b] : [nested]}
        flows={{ run: vi.fn(), cancel: vi.fn(), runGroup }} billing={billing} quoteNode={quoteNode} />
    </RunSlot.Provider>)
    view.container.append(toolbar)
    const button = screen.getByRole('button', { name: '运行整组' })
    expect(button).toHaveProperty('disabled', true)
    expect(await screen.findByText('预计 24 额度')).toBeTruthy()
    expect(quoteNode.mock.calls.map(([id]) => id)).toEqual([a.id, b.id])
    await act(async () => { fireEvent.click(button) })
    expect(runGroup).toHaveBeenCalledExactlyOnceWith({ groupId: target.id })
    runGroup.mockClear()
    offline('cloud')
    expect(button).toHaveProperty('disabled', true)
    fireEvent.click(button)
    expect(runGroup).not.toHaveBeenCalled()
    offline('byok')
    await act(async () => { fireEvent.click(button) })
    expect(runGroup).toHaveBeenCalledExactlyOnceWith({ groupId: target.id })
    expect(quoteNode).toHaveBeenCalledTimes(2)
  })

  it('prices the missing continuation through the requested shot and excludes other branches', async () => {
    const doc = new Y.Doc()
    const a = makeVideoNode({ title: 'A' })
    const b = makeVideoNode({ title: 'B' })
    const other = makeVideoNode({ title: 'Other' })
    for (const node of [a, b, other]) writeVideoNodeToDoc(doc, node)
    for (const target of [b.id, other.id]) writeEdgeToDoc(doc, { id: newEdgeId(), source: a.id, target, kind: 'continuation' })
    const mirror = new Mirror()
    mirror.receive({ seq: 1, update: Y.encodeStateAsUpdate(doc) }, true)
    const { billing, quoteNode, offline } = prices()
    quoteNode.mockResolvedValue({ amount: 24, expiresAt: Date.now() + 60_000 })
    const runDownstream = vi.fn(async () => ({ id: 'chain' }))
    render(<ReactFlowProvider><CanvasNodeProvider value={{
      mirror, registry: createDefaultNodeUiRegistry(), urlFor: defaultMediaUrlFor, t, billing, quoteNode,
      models: [{ key: 'seedance-2.0-mini' as ModelKey, kind: 'video', displayName: 'Mini', ui: { defaults: {}, fields: [] }, hasConnection: true }],
      flows: { run: vi.fn(), cancel: vi.fn(), runDownstream },
    }}>
      <RegisteredNodeView id={b.id} type="video_generation" data={{ nodeId: b.id, nodeType: 'video_generation', title: 'B' }}
        selected={false} dragging={false} draggable selectable deletable zIndex={0} isConnectable positionAbsoluteX={0} positionAbsoluteY={0} />
    </CanvasNodeProvider></ReactFlowProvider>)
    const button = screen.getByTestId('video-continuation-run-together')
    expect(button).toHaveProperty('disabled', true)
    expect(await screen.findByText('预计 48 额度')).toBeTruthy()
    expect(quoteNode.mock.calls.map(([id, , predecessors]) => [id, predecessors])).toEqual([[a.id, undefined], [b.id, [a.id]]])
    await act(async () => { fireEvent.click(button) })
    expect(runDownstream).toHaveBeenCalledExactlyOnceWith({ nodeId: a.id, until: b.id })
    runDownstream.mockClear()
    offline('cloud')
    expect(button).toHaveProperty('disabled', true)
    fireEvent.click(button)
    expect(runDownstream).not.toHaveBeenCalled()
    offline('byok')
    await act(async () => { fireEvent.click(button) })
    expect(runDownstream).toHaveBeenCalledExactlyOnceWith({ nodeId: a.id, until: b.id })
    expect(quoteNode).toHaveBeenCalledTimes(2)
  })

  it.each(['free', 'group'])('blocks the whole %s selection until the affected member is resolved', kind => {
    const group = makeFlowGroup(newNodeId(), 'Group')
    const parent = kind === 'group' ? { parentId: group.id } : {}
    const a = makeImageNode({ title: 'A', ...parent })
    const b = makeImageNode({ title: 'B', ...parent })
    const edits = createPendingNodeEditStore()
    const run = vi.fn()
    const runGroup = vi.fn()
    render(<CanvasEdits.Provider value={edits}>
      <SelectionRun t={t} nodes={[group, a, b]} edges={[]} disabled={false}
        selected={kind === 'group' ? [group.id] : [a.id, b.id]} flows={{ run, runGroup, cancel: vi.fn() }}
        subscribe={() => vi.fn()} runtime={() => undefined} />
    </CanvasEdits.Provider>)
    const button = screen.getByRole('button', { name: 'runSelected' })
    act(() => { edits.setConflict(b.id, { stored: 'draft' }) })
    expect(button).toHaveProperty('disabled', true)
    fireEvent.click(button)
    expect(run).not.toHaveBeenCalled()
    expect(runGroup).not.toHaveBeenCalled()
    act(() => { edits.setConflict(b.id, undefined) })
    expect(button).toHaveProperty('disabled', false)
  })

  it.each(['free', 'group'])('prices selected images and keeps %s submissions disabled offline until BYOK', async kind => {
    const group = makeFlowGroup(newNodeId(), 'Group')
    const parent = kind === 'group' ? { parentId: group.id } : {}
    const a = makeImageNode({ title: 'A', ...parent })
    const b = makeImageNode({ title: 'B', ...parent })
    const unrelated = makeImageNode({ title: 'Other' })
    const { billing, quoteNode, offline } = prices()
    const run = vi.fn()
    const runGroup = vi.fn()
    render(<SelectionRun t={t} nodes={[group, a, b, unrelated]} edges={[]} disabled={false}
      selected={kind === 'group' ? [group.id, a.id] : [a.id, b.id]} flows={{ run, runGroup, cancel: vi.fn() }}
      billing={billing} quoteNode={quoteNode} subscribe={() => vi.fn()} runtime={() => undefined} />)
    const button = screen.getByRole('button', { name: 'runSelected' })
    expect(button).toHaveProperty('disabled', true)
    expect(await screen.findByText('预计 24 额度')).toBeTruthy()
    expect(quoteNode.mock.calls.map(([id]) => id)).toEqual([a.id, b.id])
    expect(button).toHaveProperty('disabled', false)
    offline('cloud')
    expect(button).toHaveProperty('disabled', true)
    fireEvent.click(button)
    expect(run).not.toHaveBeenCalled()
    expect(runGroup).not.toHaveBeenCalled()
    offline('byok')
    fireEvent.click(button)
    await waitFor(() => {
      if (kind === 'group') expect(runGroup).toHaveBeenCalledWith({ groupId: group.id })
      else expect(run.mock.calls).toEqual([[{ nodeId: a.id }], [{ nodeId: b.id }]])
    })
    expect(quoteNode).toHaveBeenCalledTimes(2)
  })

  it('quotes only the cloud nodes on the selected group path and requires a complete estimate', async () => {
    const group = makeFlowGroup(newNodeId(), 'Group')
    const a = makeImageNode({ title: 'A', parentId: group.id })
    const b = makeImageNode({ title: 'B', parentId: group.id })
    const c = makeVideoNode({ title: 'C', parentId: group.id })
    const { billing, quoteNode } = prices('byok')
    quoteNode.mockRejectedValueOnce(new Error('No quote'))
    const runGroup = vi.fn()
    render(<SelectionRun t={t} nodes={[group, a, b, c]} selected={[a.id, c.id]} disabled={false}
      edges={[{ id: newEdgeId(), source: a.id, target: b.id, kind: 'media', targetSlot: 'inputImages', targetSlotItemId: newSlotItemId() },
        { id: newEdgeId(), source: b.id, target: c.id, kind: 'media', targetSlot: 'referenceImages', targetSlotItemId: newSlotItemId() }]}
      flows={{ run: vi.fn(), runGroup, cancel: vi.fn() }} billing={billing} quoteNode={quoteNode}
      subscribe={() => vi.fn()} runtime={() => undefined} />)
    const retry = await screen.findByRole('button', { name: 'retryPrice' })
    const submit = screen.getByRole('button', { name: 'runSelected' })
    expect(submit).toHaveProperty('disabled', true)
    fireEvent.click(retry)
    expect(await screen.findByText('预计 24 额度')).toBeTruthy()
    expect(quoteNode.mock.calls.map(([id]) => id)).toEqual([a.id, b.id, a.id, b.id])
    expect(runGroup).not.toHaveBeenCalled()
    fireEvent.click(submit)
    await waitFor(() => { expect(runGroup).toHaveBeenCalledWith({ groupId: group.id, memberIds: [a.id, c.id, b.id] }) })
  })

  it('shows separate single and downstream totals and blocks both stale reruns offline until BYOK', async () => {
    const first = makeVideoNode({ title: 'A' })
    const next = makeVideoNode({ title: 'B' })
    const { billing, quoteNode, offline } = prices()
    const run = vi.fn()
    const runDownstream = vi.fn()
    render(<NodeRunOverlay nodeId={first.id} nodeType="video_generation" hasDownstream
      nodes={[first, next, makeVideoNode({ title: 'Other' })]}
      edges={[{ kind: 'continuation', id: newEdgeId(), source: first.id, target: next.id }]}
      runtime={{ stale: true, status: 'succeeded' }} t={t} flows={{ run, runDownstream, cancel: vi.fn() }}
      billing={billing} quoteNode={quoteNode} />)
    const single = screen.getByTestId('node-stale-rerun-button')
    const downstream = screen.getByTestId('node-stale-rerun-downstream-button')
    await waitFor(() => {
      expect(single.parentElement?.textContent).toContain('预计 12 额度')
      expect(downstream.parentElement?.textContent).toContain('预计 24 额度')
    })
    expect(single).toHaveProperty('disabled', false)
    expect(downstream).toHaveProperty('disabled', false)
    offline('cloud')
    for (const button of [single, downstream]) {
      expect(button).toHaveProperty('disabled', true)
      fireEvent.click(button)
    }
    expect(run).not.toHaveBeenCalled()
    expect(runDownstream).not.toHaveBeenCalled()
    offline('byok')
    fireEvent.click(single)
    await waitFor(() => { expect(run).toHaveBeenCalledWith({ nodeId: first.id }) })
    await waitFor(() => { expect(downstream).toHaveProperty('disabled', false) })
    fireEvent.click(downstream)
    await waitFor(() => { expect(runDownstream).toHaveBeenCalledWith({ nodeId: first.id }) })
  })
})

describe('NodeRunOverlay stale badge, clearing, and one-click rerun actions', () => {
  it('keeps the badge, tooltip and explanation in sync when a more distant upload changes', () => {
    const nodeId = newNodeId()
    const run = vi.fn()
    const runDownstream = vi.fn()
    const flows = { run, runDownstream, cancel: vi.fn() }
    const overlay = (runtime: CanvasNodeRuntimeState) => (
      <NodeRunOverlay nodeId={nodeId} nodeType="video_generation" continuedTitle="镜头 1"
        runtime={runtime} t={t} flows={flows} />
    )
    const { rerender } = render(overlay({ status: 'succeeded', stale: true, staleReason: 'upload' }))
    const badge = screen.getByTestId('node-stale-badge')
    const reason = screen.getByTestId('node-stale-reason')
    expect([badge.textContent, badge.title, reason.textContent, reason.title]).toEqual(Array(4).fill('素材已更新'))
    rerender(overlay({ status: 'succeeded', stale: true, staleReason: 'upstream' }))
    expect(badge.textContent).toBe('已过期')
    expect(reason.textContent).toBe('上游版本已更新')
    rerender(overlay({ status: 'succeeded', stale: false }))
    expect(screen.queryByTestId('node-stale-badge')).toBeNull()
    expect(screen.queryByTestId('node-stale-bar')).toBeNull()
    expect(run).not.toHaveBeenCalled()
    expect(runDownstream).not.toHaveBeenCalled()
  })

  it('renders stale badge, reason, and triggers single-node or downstream rerun and clears when fresh', async () => {
    const nodeId = newNodeId()
    const run = vi.fn().mockResolvedValue({ id: 'run-single' })
    const runDownstream = vi.fn().mockResolvedValue({ id: 'run-downstream' })
    const flows: CanvasFlowActions = {
      run,
      runDownstream,
      cancel: vi.fn(),
    }
    const staleRuntime: CanvasNodeRuntimeState = {
      runId: 'run-1',
      status: 'succeeded',
      stale: true,
    }

    const { rerender } = render(
      <NodeRunOverlay
        nodeId={nodeId}
        nodeType="video_generation"
        runtime={staleRuntime}
        t={t}
        flows={flows}
        hasDownstream
      />,
    )

    expect(screen.getByTestId('node-stale-badge').textContent).toContain('已过期')
    expect(screen.getByTestId('node-stale-reason').textContent).toBe('上游版本已更新')
    expect(screen.getByTestId('node-stale-rerun-button').textContent).toBe('重新运行')
    expect(screen.getByTestId('node-stale-rerun-downstream-button').textContent).toBe('从此处向下重跑')

    fireEvent.click(screen.getByTestId('node-stale-rerun-button'))
    await waitFor(() => {
      expect(run).toHaveBeenCalledWith({ nodeId })
    })

    fireEvent.click(screen.getByTestId('node-stale-rerun-downstream-button'))
    await waitFor(() => {
      expect(runDownstream).toHaveBeenCalledWith({ nodeId })
    })

    // Leaf node hides the downstream rerun button.
    rerender(
      <NodeRunOverlay
        nodeId={nodeId}
        nodeType="video_generation"
        runtime={staleRuntime}
        t={t}
        flows={flows}
        hasDownstream={false}
      />,
    )
    expect(screen.getByTestId('node-stale-rerun-button')).toBeTruthy()
    expect(screen.queryByTestId('node-stale-rerun-downstream-button')).toBeNull()

    // While actively running, stale indicators are hidden.
    rerender(
      <NodeRunOverlay
        nodeId={nodeId}
        nodeType="video_generation"
        runtime={{ runId: 'run-2', status: 'running', stale: true }}
        t={t}
        flows={flows}
        hasDownstream
      />,
    )
    expect(screen.queryByTestId('node-stale-badge')).toBeNull()
    expect(screen.queryByTestId('node-stale-bar')).toBeNull()

    // Once settled with stale: false, stale badge and bar are cleared.
    rerender(
      <NodeRunOverlay
        nodeId={nodeId}
        nodeType="video_generation"
        runtime={{ runId: 'run-2', status: 'succeeded', stale: false }}
        t={t}
        flows={flows}
        hasDownstream
      />,
    )
    expect(screen.queryByTestId('node-stale-badge')).toBeNull()
    expect(screen.queryByTestId('node-stale-bar')).toBeNull()
    expect(screen.getByTestId('node-run-badge').textContent).toBe('')
  })

  it.each(['local', 'mirror'])('withdraws the downstream total on a %s Surface edit and requires a new click after repricing', async origin => {
    const canvasId = newCanvasId()
    const doc = new Y.Doc()
    const t1 = newGenTaskId()
    const m1 = newMediaObjectId()
    const shot1 = makeVideoNode({ title: '镜头 1', versions: [{ taskId: t1, mediaIds: [m1] }] })
    const shot2 = makeVideoNode({ title: '镜头 2', versions: [{ taskId: newGenTaskId(), mediaIds: [newMediaObjectId()] }] })
    const shot3 = makeVideoNode({ title: '镜头 3' })
    writeVideoNodeToDoc(doc, shot1)
    writeVideoNodeToDoc(doc, shot2)
    writeVideoNodeToDoc(doc, shot3)
    writeEdgeToDoc(doc, { id: newEdgeId(), source: shot1.id, target: shot2.id, kind: 'continuation' })
    writeEdgeToDoc(doc, { id: newEdgeId(), source: shot2.id, target: shot3.id, kind: 'continuation' })

    const data = (id: NodeId) => doc.getMap<Y.Map<Y.Map<{ durationSeconds: number }>>>('nodes').get(id)!.get('data')!
    for (const shot of [shot1, shot2, shot3]) data(shot.id).set('params', { durationSeconds: 5 })
    const { billing } = prices()
    const delta = Promise.withResolvers<string>()
    const applied = Promise.withResolvers<number>()
    const saved = Promise.withResolvers<number>()
    const updateNode = vi.fn<CanvasGenerationBridge['updateNode']>(() => saved.promise)
    const quoteNode = vi.fn<NonNullable<CanvasGenerationBridge['quoteNode']>>(async (_canvasId, id) => ({
      amount: 12 * (data(id).get('params')!.durationSeconds / 5),
      expiresAt: Date.now() + 60_000,
    }))
    const initialUpdate = Y.encodeStateAsUpdate(doc)
    const yjsWrites = vi.fn()
    doc.on('update', yjsWrites)

    const queue: CanvasNodeRunStateUpdate[] = []
    let wake: (() => void) | undefined
    const pushUpdate = (update: CanvasNodeRunStateUpdate) => {
      queue.push(update)
      const resolve = wake
      wake = undefined
      resolve?.()
    }

    const runNode = vi.fn().mockResolvedValue({ id: 'run-single', createdAt: 2000 })
    const runDownstream = vi.fn().mockResolvedValue({ id: 'run-downstream', createdAt: 2001 })
    const videoModel: GenerationModelOption = {
      key: 'seedance-2.0-mini' as ModelKey,
      kind: 'video',
      displayName: 'Seedance 2.0 Mini',
      ui: {
        defaults: { durationSeconds: 5 },
        fields: [{ key: 'durationSeconds', label: 'Duration', kind: 'integer', section: 'basic', min: 5, max: 10, step: 5 }],
      },
      hasConnection: true,
    }
    const generation: CanvasGenerationBridge = {
      models: async () => [videoModel],
      reconcileParams: async (_m, p) => p as Record<string, string>,
      validateParams: async () => ({ valid: true, missingKeys: [], invalidKeys: [] }),
      updateNode,
      runNode,
      runDownstream,
      quoteNode,
      cancelRun: async () => {},
      nodeRunStates: async () => [
        { nodeId: shot2.id, runId: 'run-prev', status: 'succeeded', stale: true, staleReason: 'continuation', createdAt: 1000, updatedAt: 1000 },
      ],
      followRuns: async function* (_cid, signal) {
        while (!signal.aborted) {
          const item = queue.shift()
          if (item) {
            yield item
            continue
          }
          await new Promise<void>(resolve => {
            wake = resolve
            signal.addEventListener('abort', () => { resolve() }, { once: true })
          })
        }
      },
    }

    const store = createNodeRuntimeStore()
    expect(store).toBeDefined()

    render(
      <Surface
        canvasId={canvasId}
        t={t}
        billing={billing}
        actions={{
          changed: () => {},
          snapshot: async () => ({ ok: true, value: { seq: 1, update: initialUpdate } }),
          follow: (_cid, _seq, signal) => ({
            send: ack => { applied.resolve(ack.appliedSeq) },
            end: () => {},
            dispose: () => {},
            async *[Symbol.asyncIterator]() {
              yield { seq: 2, update: await delta.promise }
              await new Promise<void>(resolve => {
                if (signal.aborted) resolve()
                else signal.addEventListener('abort', () => { resolve() }, { once: true })
              })
            },
          }),
          edit: async () => ({ ok: true, value: 1 }),
          onReset: () => () => {},
        }}
        images={{
          models: async () => [],
          run: async () => { throw new Error('unused') },
          read: async () => { throw new Error('unused') },
        }}
        generation={generation}
        models={[videoModel]}
      />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('node-stale-badge').textContent).toContain('已过期')
    })
    expect(screen.getByTestId('node-stale-reason').textContent).toBe('镜头 1 已换了版本，这条视频接的还是旧版本的尾帧')
    expect(yjsWrites).not.toHaveBeenCalled()

    const downstream = screen.getByTestId('node-stale-rerun-downstream-button')
    await waitFor(() => { expect(downstream.parentElement?.textContent).toContain('预计 24 额度') })
    expect(downstream).toHaveProperty('disabled', false)

    if (origin === 'local') {
      fireEvent.click(document.querySelector(`.react-flow__node[data-id="${shot3.id}"]`)!)
      const duration = await screen.findByLabelText('durationSeconds')
      quoteNode.mockClear()
      fireEvent.change(duration, { target: { value: '10' } })
      await waitFor(() => {
        expect(updateNode).toHaveBeenCalledWith(canvasId, shot3.id, expect.objectContaining({
          params: { durationSeconds: 10 },
        }), expect.anything())
      })
      expect(downstream.parentElement?.textContent).not.toContain('预计 24 额度')
      expect(downstream).toHaveProperty('disabled', true)
      // The next quote cycle can price B, but C must wait for its save.
      await waitFor(() => { expect(quoteNode.mock.calls.some(([, id]) => id === shot2.id)).toBe(true) })
      expect(quoteNode.mock.calls.some(([, id]) => id === shot3.id)).toBe(false)
      expect(downstream).toHaveProperty('disabled', true)
      fireEvent.click(downstream)
    }

    const vector = Y.encodeStateVector(doc)
    data(shot3.id).set('params', { durationSeconds: 10 })
    yjsWrites.mockClear()
    await act(async () => {
      delta.resolve(Buffer.from(Y.encodeStateAsUpdate(doc, vector)).toString('base64'))
      expect(await applied.promise).toBe(2)
    })
    expect(screen.getByTestId('node-stale-rerun-button').parentElement?.textContent).toContain('预计 12 额度')
    expect(downstream.parentElement?.textContent).not.toContain('预计 24 额度')
    expect(downstream).toHaveProperty('disabled', true)
    fireEvent.click(downstream)
    expect(runDownstream).not.toHaveBeenCalled()

    await act(async () => { saved.resolve(2) })
    await waitFor(() => { expect(downstream.parentElement?.textContent).toContain('预计 36 额度') })
    expect(runDownstream).not.toHaveBeenCalled()
    expect(downstream).toHaveProperty('disabled', false)
    fireEvent.click(downstream)
    await waitFor(() => { expect(runDownstream).toHaveBeenCalledExactlyOnceWith(canvasId, shot2.id) })

    // Host emits settled fresh state -> stale badge clears.
    act(() => {
      pushUpdate({
        nodeId: shot2.id,
        runId: 'run-downstream',
        status: 'succeeded',
        stale: false,
        createdAt: 2001,
        updatedAt: 2050,
      })
    })
    await waitFor(() => {
      expect(screen.queryByTestId('node-stale-badge')).toBeNull()
    })
    expect(yjsWrites).not.toHaveBeenCalled()
  })
})
