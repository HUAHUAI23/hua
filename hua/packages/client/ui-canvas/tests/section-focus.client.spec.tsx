// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { Edge, Viewport } from '@xyflow/react'
import { ScriptIdSchema, type CanvasEdge, type CanvasNode, type CanvasSection } from '@hua/contracts'
import { collectSectionRunIds } from '@hua/canvas'
import { newCanvasId, newEdgeId, newNodeId, newSlotItemId, uuidv7, type NodeId } from '@hua/ids'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import {
  canGroupSelection,
  isSectionCard,
  projectGroupedGraph,
} from '../src/client/group-layout.ts'
import type { Card } from '../src/client/mirror.ts'
import type { CanvasTranslate } from '../src/client/node-registry.ts'
import { createNodeRuntimeStore } from '../src/client/node-runtime.ts'
import {
  SECTION_FOCUS_EXIT_DURATION_MS,
  SECTION_FOCUS_MAX_ZOOM,
  SECTION_FOCUS_MIN_ZOOM,
  SECTION_FOCUS_PADDING,
  createCanvasSectionFocusStore,
  fitViewportToFocusedSection,
  nodeFocusCenter,
  restoreSectionFocusViewport,
  type SectionFocusViewportAdapter,
} from '../src/client/section-focus.tsx'
import { selectionRunTargets } from '../src/client/selection-run.tsx'
import { Surface, type CanvasGenerationBridge } from '../src/client/surface.tsx'
import type { Actions, CanvasSectionFocusChange } from '../src/client/sync.ts'
import {
  canConvertCanvasGroupMode,
  canParentCanvasGroup,
  formatRunSectionLabel,
  isSectionNode,
  resolveSectionTitle,
} from '../src/sections.ts'

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    vi.stubGlobal('ResizeObserver', class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    })
  }
  if (typeof globalThis.DOMMatrixReadOnly === 'undefined') {
    vi.stubGlobal('DOMMatrixReadOnly', class {
      m22 = 1
    })
  }
  if (!HTMLElement.prototype.showPopover) {
    HTMLElement.prototype.showPopover = function showPopover() {
      this.setAttribute('data-popover-open', 'true')
    }
  }
  if (!HTMLElement.prototype.hidePopover) {
    HTMLElement.prototype.hidePopover = function hidePopover() {
      this.removeAttribute('data-popover-open')
    }
  }
})

afterEach(() => {
  cleanup()
})

const zhCopy: Partial<Record<Parameters<CanvasTranslate>[0], string>> = {
  enterSection: '进入分区',
  exitSection: '退出分区',
  sectionFocusRoot: '本集画布',
  sectionFocusFallback: '分区',
  sectionEpisodeAssets: '本集资产',
  sectionEpisodeShots: '本集分镜视频',
  runSection: '运行本组（{count}）',
  fitContents: '适应内容',
  runMode: '运行方式',
  flowMode: '按连线运行',
  manualMode: '单独运行',
  nestedMode: '当前可直接运行本组，不会运行外层分组里的其他节点。切换为「单独运行」前，请将本组移出外层普通分组；本组可以保留在资产或分镜分区内。',
  hasGroupsMode: '请先移出或解散内部的子分组，再切换为按连线运行。',
  ungroup: '解组',
  runGroup: '运行整组',
}

const t: CanvasTranslate = key => zhCopy[key] ?? key

const EPISODE_ID = { scriptId: ScriptIdSchema.parse(uuidv7()), episode: 1 }
const ASSETS_SECTION: CanvasSection = { kind: 'episode_assets', episodeId: EPISODE_ID }
const SHOTS_SECTION: CanvasSection = { kind: 'episode_shots', episodeId: EPISODE_ID }

function makeSectionNode(id: NodeId, title: string, section: CanvasSection): CanvasNode {
  return {
    id,
    createdBy: 'person',
    frame: { position: { x: 100, y: 120 }, size: { width: 920, height: 520 } },
    data: { nodeType: 'node_group', title, config: { section } },
  }
}

function makeNode(
  id: NodeId,
  nodeType: CanvasNode['data']['nodeType'],
  title: string,
  parentId?: NodeId,
): CanvasNode {
  const frame = parentId ? { position: { x: 140, y: 200 }, parentId } : { position: { x: 140, y: 200 } }
  if (nodeType === 'flow_group' || nodeType === 'node_group') {
    return { id, createdBy: 'person', frame, data: { nodeType, title } }
  }
  if (nodeType === 'image_generation' || nodeType === 'video_generation') {
    return {
      id,
      createdBy: 'person',
      frame,
      data: {
        nodeType,
        title,
        prompt: `${title} prompt`,
        params: {},
        mediaSlots: {},
        mediaView: { versions: [] },
      },
    }
  }
  return { id, createdBy: 'person', frame, data: { nodeType: 'text', title, text: `${title} body` } }
}

function makeCard(
  id: NodeId,
  nodeType: CanvasNode['data']['nodeType'],
  x: number,
  y: number,
  options: {
    readonly parentId?: NodeId
    readonly section?: CanvasSection
    readonly width?: number
    readonly height?: number
  } = {},
): Card {
  return {
    id,
    type: nodeType,
    position: { x, y },
    width: options.width ?? 280,
    height: options.height ?? 160,
    data: {
      nodeId: id,
      nodeType,
      title: `${nodeType}-${id.slice(-4)}`,
      ...(options.parentId ? { parentId: options.parentId } : {}),
      ...(options.section ? { section: options.section } : {}),
    },
  }
}

function writeYjsNode(doc: Y.Doc, node: CanvasNode, position: { x: number; y: number }): void {
  const yNode = new Y.Map<unknown>()
  doc.getMap<Y.Map<unknown>>('nodes').set(node.id, yNode)
  yNode.set('id', node.id)
  yNode.set('createdBy', node.createdBy)
  const yData = new Y.Map<unknown>()
  yNode.set('data', yData)
  yData.set('nodeType', node.data.nodeType)
  yData.set('title', node.data.title)
  if (node.data.nodeType === 'node_group' && node.data.config) {
    yData.set('config', node.data.config)
  } else if (node.data.nodeType === 'text') {
    yData.set('text', new Y.Text(node.data.text))
  } else if (node.data.nodeType === 'video_generation' || node.data.nodeType === 'image_generation') {
    yData.set('prompt', new Y.Text(node.data.prompt))
    if (node.data.model) yData.set('model', node.data.model)
    yData.set('params', node.data.params)
    yData.set('mediaSlots', node.data.mediaSlots)
    yData.set('mediaView', node.data.mediaView)
  }
  const yFrame = new Y.Map<unknown>()
  doc.getMap<Y.Map<unknown>>('nodeFrames').set(node.id, yFrame)
  yFrame.set('position', position)
  if (node.frame.size) yFrame.set('size', node.frame.size)
  if (node.frame.parentId) yFrame.set('parentId', node.frame.parentId)
}

function writeYjsEdge(doc: Y.Doc, edge: CanvasEdge): void {
  const yEdge = new Y.Map<unknown>()
  doc.getMap<Y.Map<unknown>>('edges').set(edge.id, yEdge)
  for (const [key, value] of Object.entries(edge)) {
    if (value !== undefined) yEdge.set(key, value)
  }
}

describe('managed section domain rules & viewport focus helpers', () => {
  it('computes nodeFocusCenter from measured dimensions before persisted fallbacks', () => {
    expect(
      nodeFocusCenter({
        position: { x: 100, y: 200 },
        width: 400,
        height: 300,
        measured: { width: 500, height: 260 },
      }),
    ).toEqual({ x: 350, y: 330 })

    expect(
      nodeFocusCenter({
        position: { x: 40, y: 60 },
        width: 200,
        height: 100,
      }),
    ).toEqual({ x: 140, y: 110 })
  })

  it('tracks unpinned and pinned section focus state transitions and fits/restores viewports', () => {
    const sectionA = newNodeId()
    const sectionB = newNodeId()
    const store = createCanvasSectionFocusStore()
    expect(store.getSnapshot()).toEqual({ focusedSectionNodeId: undefined, sectionFocusPinned: false })

    let notifications = 0
    const unsub = store.subscribe(() => { notifications += 1 })
    store.enterSectionFocus(sectionA)
    expect(store.getSnapshot()).toEqual({ focusedSectionNodeId: sectionA, sectionFocusPinned: false })
    expect(notifications).toBe(1)

    // Pinned focus sets sectionFocusPinned: true.
    store.enterSectionFocus(sectionB, { pinned: true })
    expect(store.getSnapshot()).toEqual({ focusedSectionNodeId: sectionB, sectionFocusPinned: true })
    expect(notifications).toBe(2)

    store.exitSectionFocus()
    expect(store.getSnapshot()).toEqual({ focusedSectionNodeId: undefined, sectionFocusPinned: false })
    expect(notifications).toBe(3)
    unsub()

    let currentViewport: Viewport = { x: -120, y: 45, zoom: 0.72 }
    const fitView = vi.fn()
    const setViewport = vi.fn((next: Viewport) => { currentViewport = next })
    const adapter: SectionFocusViewportAdapter = {
      getViewport: () => currentViewport,
      setViewport,
      fitView,
    }

    const saved = fitViewportToFocusedSection(adapter, sectionA)
    expect(saved).toEqual({ x: -120, y: 45, zoom: 0.72 })
    expect(fitView).toHaveBeenCalledWith({
      duration: 0,
      minZoom: SECTION_FOCUS_MIN_ZOOM,
      maxZoom: SECTION_FOCUS_MAX_ZOOM,
      nodes: [{ id: sectionA }],
      padding: SECTION_FOCUS_PADDING,
    })

    const rafSpy = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(callback => {
      callback(0)
      return 1
    })
    try {
      restoreSectionFocusViewport(adapter, saved)
      expect(setViewport).toHaveBeenCalledWith(
        { x: -120, y: 45, zoom: 0.72 },
        { duration: SECTION_FOCUS_EXIT_DURATION_MS },
      )
    } finally {
      rafSpy.mockRestore()
    }
  })

  it('formats localized section titles and run-section counts, and enforces sub-group mode conversion rules', () => {
    expect(resolveSectionTitle(ASSETS_SECTION, { assets: '本集资产', shots: '本集分镜视频' })).toBe('本集资产')
    expect(resolveSectionTitle(SHOTS_SECTION, { assets: '本集资产', shots: '本集分镜视频' })).toBe('本集分镜视频')
    expect(formatRunSectionLabel('运行本组（{count}）', 3)).toBe('运行本组（3）')

    const section = makeSectionNode(newNodeId(), '本集分镜视频', SHOTS_SECTION)
    const ordinaryOuter = makeNode(newNodeId(), 'node_group', '普通外层组')
    const flowInSection = makeNode(newNodeId(), 'flow_group', '分区流程组', section.id)
    const manualInSection = makeNode(newNodeId(), 'node_group', '分区普通组', section.id)
    const flowInOrdinary = makeNode(newNodeId(), 'flow_group', '嵌套流程组', ordinaryOuter.id)
    const shot1 = makeNode(newNodeId(), 'video_generation', '镜 1', flowInSection.id)
    const shot2 = makeNode(newNodeId(), 'video_generation', '镜 2', manualInSection.id)
    const shot3 = makeNode(newNodeId(), 'video_generation', '镜 3', flowInOrdinary.id)
    const all = [section, ordinaryOuter, flowInSection, manualInSection, flowInOrdinary, shot1, shot2, shot3]

    expect(isSectionNode(section)).toBe(true)
    expect(isSectionNode(ordinaryOuter)).toBe(false)
    expect(canParentCanvasGroup('flow_group', 'node_group', true)).toBe(true)
    expect(canParentCanvasGroup('node_group', 'node_group', true)).toBe(true)
    expect(canParentCanvasGroup('flow_group', 'node_group', false)).toBe(true)
    expect(canParentCanvasGroup('node_group', 'node_group', false)).toBe(false)

    // Sub-groups inside a managed section can convert freely in both directions.
    expect(canConvertCanvasGroupMode(all, flowInSection.id, 'node_group')).toBe(true)
    expect(canConvertCanvasGroupMode(all, manualInSection.id, 'flow_group')).toBe(true)
    // Managed section itself can never convert.
    expect(canConvertCanvasGroupMode(all, section.id, 'flow_group')).toBe(false)
    // flow_group inside an ordinary node_group cannot convert to node_group.
    expect(canConvertCanvasGroupMode(all, flowInOrdinary.id, 'node_group')).toBe(false)
  })

  it('compiles a selected section into one target covering every nested generator', () => {
    const section = makeSectionNode(newNodeId(), '本集资产', ASSETS_SECTION)
    const flow = makeNode(newNodeId(), 'flow_group', '场景组', section.id)
    const scene = makeNode(newNodeId(), 'image_generation', '场景图', flow.id)
    const lead = makeNode(newNodeId(), 'image_generation', '主角图', section.id)
    const clip = makeNode(newNodeId(), 'video_generation', '误放的视频', section.id)
    const free = makeNode(newNodeId(), 'image_generation', '分区外的图')
    const empty = makeSectionNode(newNodeId(), '空分区', SHOTS_SECTION)
    const nodes = [section, flow, scene, lead, clip, free, empty]

    expect(collectSectionRunIds(nodes, section.id)).toEqual([scene.id, lead.id])
    expect(collectSectionRunIds(nodes, flow.id)).toEqual([])
    // Members selected together with their section are not submitted a second time.
    expect(selectionRunTargets(nodes, new Set([section.id, flow.id, lead.id, free.id, empty.id])))
      .toEqual([{ groupId: section.id }, { nodeId: free.id }])
  })

  it('lets a section rerun after its members are confirmed, although the container has no confirmation of its own', async () => {
    const sectionId = newNodeId()
    const memberId = newNodeId()
    const runtime = createNodeRuntimeStore()
    const runGroup = vi.fn(async () => ({ id: 'next' }))
    const actions = runtime.wrapFlows({ run: vi.fn(), cancel: vi.fn(), runGroup }, {
      getGroupRunnableMemberIds: () => [memberId], confirmsThroughMembers: id => id === sectionId,
    })
    for (const id of [sectionId, memberId]) runtime.setRemote(id, { runId: 'previous', status: 'unknown' })
    await expect(actions.runGroup?.({ groupId: sectionId })).rejects.toThrow('HUA_FLOW_UNKNOWN_CONFIRMATION_REQUIRED')
    actions.confirmUnknown?.({ nodeId: memberId, runId: 'previous' })
    await actions.runGroup?.({ groupId: sectionId })
    expect(runGroup).toHaveBeenCalledExactlyOnceWith({ groupId: sectionId })
  })

  it('isolates the focused section and descendants in projectGroupedGraph and layers sections behind inner groups', () => {
    const assetsId = newNodeId()
    const shotsId = newNodeId()
    const innerManualId = newNodeId()
    const innerFlowId = newNodeId()
    const assetCardA = newNodeId()
    const assetCardB = newNodeId()
    const shotCard = newNodeId()
    const freeNote = newNodeId()

    const cards: Card[] = [
      makeCard(assetsId, 'node_group', 80, 100, { section: ASSETS_SECTION, width: 800, height: 420 }),
      makeCard(innerManualId, 'node_group', 120, 170, { parentId: assetsId }),
      makeCard(assetCardA, 'image_generation', 140, 230, { parentId: innerManualId }),
      makeCard(innerFlowId, 'flow_group', 500, 170, { parentId: assetsId }),
      makeCard(assetCardB, 'image_generation', 520, 230, { parentId: innerFlowId }),
      makeCard(shotsId, 'node_group', 1100, 100, { section: SHOTS_SECTION, width: 640, height: 420 }),
      makeCard(shotCard, 'video_generation', 1140, 180, { parentId: shotsId }),
      makeCard(freeNote, 'text', 80, 680),
    ]
    const edges: Edge[] = [
      { id: 'internal-edge', source: assetCardA, target: assetCardB },
      { id: 'cross-section-edge', source: assetCardB, target: shotCard },
      { id: 'outside-edge', source: shotCard, target: freeNote },
    ]

    const nodeLookup = new Map<string, CanvasNode>([
      [assetsId, makeSectionNode(assetsId, '本集资产', ASSETS_SECTION)],
      [assetCardA, makeNode(assetCardA, 'image_generation', 'A', assetsId)],
      [assetCardB, makeNode(assetCardB, 'image_generation', 'B', assetsId)],
    ])
    // Grouping direct section children into an ordinary node_group is permitted inside a section.
    expect(
      canGroupSelection(
        [
          makeCard(assetCardA, 'image_generation', 140, 230, { parentId: assetsId }),
          makeCard(assetCardB, 'image_generation', 520, 230, { parentId: assetsId }),
        ],
        'node_group',
        id => nodeLookup.get(id),
      ),
    ).toBe(true)

    const focused = projectGroupedGraph(cards, edges, new Set(), undefined, assetsId)
    const byId = new Map(focused.nodes.map(node => [node.id, node]))
    expect(isSectionCard(byId.get(assetsId))).toBe(true)
    expect(byId.get(assetsId)?.zIndex).toBe(-30)
    expect(byId.get(innerManualId)?.zIndex).toBe(-20)
    expect(byId.get(innerFlowId)?.zIndex).toBe(-10)
    expect(byId.get(assetCardA)?.zIndex).toBe(1)

    expect(byId.get(assetsId)?.hidden).toBe(false)
    expect(byId.get(innerManualId)?.hidden).toBe(false)
    expect(byId.get(innerFlowId)?.hidden).toBe(false)
    expect(byId.get(assetCardA)?.hidden).toBe(false)
    expect(byId.get(assetCardB)?.hidden).toBe(false)
    expect(byId.get(shotsId)?.hidden).toBe(true)
    expect(byId.get(shotCard)?.hidden).toBe(true)
    expect(byId.get(freeNote)?.hidden).toBe(true)

    expect(focused.edges.find(edge => edge.id === 'internal-edge')?.hidden).toBe(false)
    expect(focused.edges.find(edge => edge.id === 'cross-section-edge')?.hidden).toBe(true)
    expect(focused.edges.find(edge => edge.id === 'outside-edge')?.hidden).toBe(true)

    // Non-existent focusedSectionNodeId falls back cleanly to showing the full canvas.
    const fallback = projectGroupedGraph(cards, edges, new Set(), undefined, newNodeId())
    expect(fallback.nodes.every(node => !node.hidden)).toBe(true)
    expect(fallback.edges.every(edge => !edge.hidden)).toBe(true)
  })
})

describe('Surface managed section UI, breadcrumb, Escape, pinned mode & run-section', () => {
  function setupSectionSurface(options?: {
    readonly sectionFocus?: { readonly sectionNodeId: NodeId; readonly pinned?: boolean }
  }) {
    const canvasId = newCanvasId()
    const assetsId = newNodeId()
    const shotsId = newNodeId()
    const flowInAssetsId = newNodeId()
    const flowShotA = newNodeId()
    const flowShotB = newNodeId()
    const standaloneAssetId = newNodeId()
    const shotInOtherSectionId = newNodeId()
    const outsideTextId = newNodeId()

    const doc = new Y.Doc()
    writeYjsNode(doc, makeSectionNode(assetsId, '本集资产', ASSETS_SECTION), { x: 80, y: 100 })
    writeYjsNode(doc, makeNode(standaloneAssetId, 'image_generation', '主角定妆图', assetsId), { x: 120, y: 180 })
    writeYjsNode(doc, makeNode(flowInAssetsId, 'flow_group', '场景三视图组', assetsId), { x: 540, y: 170 })
    writeYjsNode(doc, makeNode(flowShotA, 'image_generation', '正视图', flowInAssetsId), { x: 564, y: 234 })
    writeYjsNode(doc, makeNode(flowShotB, 'image_generation', '侧视图', flowInAssetsId), { x: 880, y: 234 })
    writeYjsNode(doc, makeSectionNode(shotsId, '本集分镜视频', SHOTS_SECTION), { x: 1400, y: 100 })
    writeYjsNode(doc, makeNode(shotInOtherSectionId, 'video_generation', '第一镜视频', shotsId), { x: 1440, y: 180 })
    writeYjsNode(doc, makeNode(outsideTextId, 'text', '自由画布笔记'), { x: 80, y: 760 })
    writeYjsEdge(doc, {
      id: newEdgeId(),
      kind: 'media',
      source: standaloneAssetId,
      target: flowShotA,
      targetSlot: 'inputImages',
      targetSlotItemId: newSlotItemId(),
    })

    const edits: unknown[] = []
    const sectionFocusListeners = new Set<(change: CanvasSectionFocusChange) => void>()
    const actions: Actions = {
      changed: () => {},
      snapshot: async () => ({ ok: true, value: { seq: 1, update: Y.encodeStateAsUpdate(doc) } }),
      follow: (_cid, _fromSeq, signal) => {
        const iterable = (async function* () {
          await new Promise<void>(resolve => {
            signal.addEventListener('abort', () => { resolve() }, { once: true })
          })
        })()
        return Object.assign(iterable, { send: () => {}, end: () => {}, dispose: () => {} })
      },
      edit: async (_cid, operation) => {
        edits.push(operation)
        return { ok: true, value: 2 }
      },
      onReset: () => () => {},
      onSectionFocus: listener => {
        sectionFocusListeners.add(listener)
        return () => { sectionFocusListeners.delete(listener) }
      },
    }

    const callOrder: string[] = []
    const runNodeSpy = vi.fn(async (_cid, nodeId: NodeId) => {
      callOrder.push(`node:${nodeId}`)
      return { id: `run-${nodeId}`, createdAt: 1000 }
    })
    const runGroupSpy = vi.fn(async (_cid, groupId: NodeId) => {
      callOrder.push(`group:${groupId}`)
      return { id: `run-${groupId}`, createdAt: 1000 }
    })
    const changeGroupModeSpy = vi.fn(async (_cid, groupId: NodeId) => ({ seq: 2, nodeId: groupId }))
    const ungroupSpy = vi.fn(async () => 2)

    const generation: CanvasGenerationBridge = {
      models: async () => [],
      updateNode: async () => 2,
      runNode: runNodeSpy,
      runGroup: runGroupSpy,
      changeGroupMode: changeGroupModeSpy,
      ungroupNode: ungroupSpy,
      cancelRun: async () => {},
      nodeRunStates: async () => [],
    }

    const view = render(
      <div style={{ width: 1440, height: 900 }}>
        <Surface
          canvasId={canvasId}
          {...(options?.sectionFocus ? { sectionFocus: options.sectionFocus } : {})}
          actions={actions}
          images={{
            models: async () => [],
            run: async () => { throw new Error('unused') },
            read: async () => { throw new Error('unused') },
          }}
          generation={generation}
          t={t}
        />
      </div>,
    )

    return {
      ...view,
      canvasId,
      assetsId,
      shotsId,
      flowInAssetsId,
      standaloneAssetId,
      outsideTextId,
      edits,
      callOrder,
      runNodeSpy,
      runGroupSpy,
      changeGroupModeSpy,
      ungroupSpy,
      emitSectionFocus: (change: CanvasSectionFocusChange) => {
        for (const listener of sectionFocusListeners) listener(change)
      },
    }
  }

  it('renders structural section header, enters/exits section via toolbar, breadcrumb & Escape, switches sub-group mode, and runs section targets', async () => {
    const {
      container,
      canvasId,
      assetsId,
      shotsId,
      flowInAssetsId,
      standaloneAssetId,
      outsideTextId,
      edits,
      callOrder,
      changeGroupModeSpy,
    } = setupSectionSurface()

    const assetsShell = await waitFor(() => {
      const el = container.querySelector(`[data-group-id="${assetsId}"]`)
      expect(el).toBeTruthy()
      return el as HTMLElement
    })

    // 1. Structural section shell: Move grip + title, no collapse toggle, no ungroup button, no kind badge.
    expect(assetsShell.getAttribute('data-section-kind')).toBe('episode_assets')
    expect(assetsShell.textContent).toContain('本集资产')
    expect(assetsShell.querySelector('[data-action="toggle-collapse"]')).toBeNull()
    expect(assetsShell.querySelector('[data-action="ungroup"]')).toBeNull()
    expect(container.querySelector(`[data-node-id="${shotsId}"]`)).toBeTruthy()
    expect(container.querySelector(`[data-node-id="${outsideTextId}"]`)).toBeTruthy()

    // 2. Select the section node -> toolbar renders「运行本组（3）」「进入分区」「适应内容」, without「运行方式」or「解组」.
    const assetsRfNode = container.querySelector(`.react-flow__node[data-id="${assetsId}"]`) as HTMLElement
    fireEvent.click(assetsRfNode)
    const sectionToolbar = await waitFor(() => {
      const bar = document.querySelector(`[data-node-toolbar="${assetsId}"]`)
      expect(bar).toBeTruthy()
      return bar as HTMLElement
    })
    expect(await within(sectionToolbar).findByRole('button', { name: '运行本组（3）' })).toBeTruthy()
    const enterSectionBtn = await within(sectionToolbar).findByRole('button', { name: '进入分区' })
    expect(within(sectionToolbar).getByRole('button', { name: '适应内容' })).toBeTruthy()
    expect(within(sectionToolbar).queryByRole('button', { name: '解组' })).toBeNull()
    expect(sectionToolbar.querySelector('[data-mode="true"]')).toBeNull()

    // 3. Click「进入分区」 -> outside section & outside free node become hidden; breadcrumb「本集画布 › 本集资产」appears.
    fireEvent.click(enterSectionBtn)
    const breadcrumb = await waitFor(() => {
      const nav = container.querySelector('[data-canvas-section-breadcrumb="true"]')
      expect(nav).toBeTruthy()
      return nav as HTMLElement
    })
    expect(breadcrumb.textContent).toContain('本集画布')
    expect(breadcrumb.textContent).toContain('本集资产')
    expect(container.querySelector(`.react-flow__node[data-id="${shotsId}"]`)).toBeNull()
    expect(container.querySelector(`.react-flow__node[data-id="${outsideTextId}"]`)).toBeNull()
    expect(container.querySelector(`.react-flow__node[data-id="${standaloneAssetId}"]`)).toBeTruthy()

    // Sub-group inside section CAN switch run mode while idle (not blocked by nestedMode).
    fireEvent.click(container.querySelector(`.react-flow__node[data-id="${flowInAssetsId}"]`) as HTMLElement)
    const modeTrigger = await waitFor(() => {
      const btn = document.querySelector('button[data-mode="true"]')
      expect(btn).toBeInstanceOf(HTMLButtonElement)
      return btn as HTMLButtonElement
    })
    fireEvent.click(modeTrigger)
    const manualOption = screen.getByRole('menuitemradio', { name: /单独运行/, hidden: true })
    expect((manualOption as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(manualOption)
    await waitFor(() => {
      expect(changeGroupModeSpy).toHaveBeenCalledWith(canvasId, flowInAssetsId, 'node_group')
    })

    // Selecting the already-focused section hides「进入分区」from its toolbar, and clicking「运行本组（3）」submits the whole section as one Host plan.
    fireEvent.click(container.querySelector(`.react-flow__node[data-id="${assetsId}"]`) as HTMLElement)
    const focusedRunBtn = await screen.findByRole('button', { name: '运行本组（3）' })
    expect(screen.queryByRole('button', { name: '进入分区' })).toBeNull()
    fireEvent.click(focusedRunBtn)
    await waitFor(() => {
      expect(callOrder).toEqual([`group:${assetsId}`])
    })
    // The running section keeps its title uncovered by a node status bar.
    await waitFor(() => { expect(assetsShell.getAttribute('data-group-status')).toBe('running') })
    expect(container.querySelector(`.react-flow__node[data-id="${assetsId}"] [data-testid="node-run-badge"]`)).toBeNull()

    // Creating a text note while focused attaches sectionId to the edit.
    const draftInput = screen.getByPlaceholderText('input')
    fireEvent.change(draftInput, { target: { value: '分区内新增备注' } })
    fireEvent.submit(draftInput.closest('form')!)
    await waitFor(() => {
      expect(edits).toContainEqual({
        op: 'add',
        title: 'title',
        text: '分区内新增备注',
        sectionId: assetsId,
      })
    })

    // 5. Return via breadcrumb「本集画布」button -> outside nodes reappear and breadcrumb disappears.
    fireEvent.click(screen.getByRole('button', { name: '本集画布' }))
    await waitFor(() => {
      expect(container.querySelector('[data-canvas-section-breadcrumb="true"]')).toBeNull()
      expect(container.querySelector(`.react-flow__node[data-id="${shotsId}"]`)).toBeTruthy()
      expect(container.querySelector(`.react-flow__node[data-id="${outsideTextId}"]`)).toBeTruthy()
    })

    // 6. Re-enter section, select a member node, press Escape once to clear selection, then Escape again to exit section focus.
    fireEvent.click(container.querySelector(`.react-flow__node[data-id="${assetsId}"]`) as HTMLElement)
    fireEvent.click(await screen.findByRole('button', { name: '进入分区' }))
    await waitFor(() => {
      expect(container.querySelector('[data-canvas-section-breadcrumb="true"]')).toBeTruthy()
    })
    fireEvent.click(container.querySelector(`.react-flow__node[data-id="${standaloneAssetId}"]`) as HTMLElement)
    await waitFor(() => {
      expect(container.querySelector(`.react-flow__node.selected[data-id="${standaloneAssetId}"]`)).toBeTruthy()
    })
    const surface = container.querySelector('[data-canvas-surface="true"]') as HTMLElement
    fireEvent.keyDown(surface, { key: 'Escape' })
    await waitFor(() => {
      expect(container.querySelector('.react-flow__node.selected')).toBeNull()
    })
    // Still inside section focus after first Escape cleared selection.
    expect(container.querySelector('[data-canvas-section-breadcrumb="true"]')).toBeTruthy()

    // Second Escape exits section focus back to the full canvas.
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => {
      expect(container.querySelector('[data-canvas-section-breadcrumb="true"]')).toBeNull()
      expect(container.querySelector(`.react-flow__node[data-id="${shotsId}"]`)).toBeTruthy()
    })
  })

  it('hides breadcrumb and ignores Escape exit when sectionFocus is pinned', async () => {
    const pre = setupSectionSurface()
    const targetAssetsId = pre.assetsId
    cleanup()

    // Render with pinned sectionFocus targeting the section ID directly.
    const canvasId = newCanvasId()
    const shotsId = newNodeId()
    const assetMember = newNodeId()
    const doc = new Y.Doc()
    writeYjsNode(doc, makeSectionNode(targetAssetsId, '本集资产', ASSETS_SECTION), { x: 80, y: 100 })
    writeYjsNode(doc, makeNode(assetMember, 'image_generation', '主角图', targetAssetsId), { x: 120, y: 180 })
    writeYjsNode(doc, makeSectionNode(shotsId, '本集分镜视频', SHOTS_SECTION), { x: 1000, y: 100 })

    const actions: Actions = {
      changed: () => {},
      snapshot: async () => ({ ok: true, value: { seq: 1, update: Y.encodeStateAsUpdate(doc) } }),
      follow: (_cid, _fromSeq, signal) => {
        const iterable = (async function* () {
          await new Promise<void>(resolve => {
            signal.addEventListener('abort', () => { resolve() }, { once: true })
          })
        })()
        return Object.assign(iterable, { send: () => {}, end: () => {}, dispose: () => {} })
      },
      edit: async () => ({ ok: true, value: 2 }),
      onReset: () => () => {},
    }

    const { container } = render(
      <div style={{ width: 1440, height: 900 }}>
        <Surface
          canvasId={canvasId}
          sectionFocus={{ sectionNodeId: targetAssetsId, pinned: true }}
          renderSlot={(name, owner) => <output data-testid="stage">{JSON.stringify([name, owner])}</output>}
          actions={actions}
          images={{
            models: async () => [],
            run: async () => { throw new Error('unused') },
            read: async () => { throw new Error('unused') },
          }}
          t={t}
        />
      </div>,
    )

    await waitFor(() => {
      expect(container.querySelector(`[data-group-id="${targetAssetsId}"]`)).toBeTruthy()
    })
    // Outside section is hidden.
    expect(container.querySelector(`.react-flow__node[data-id="${shotsId}"]`)).toBeNull()
    // The host that pinned the section supplies its own way out.
    expect(container.querySelector('[data-testid="stage"]')?.textContent).toBe(JSON.stringify(['hua.canvas.stage', { canvasId, sectionNodeId: targetAssetsId }]))
    // Breadcrumb is NOT rendered in pinned mode.
    expect(container.querySelector('[data-canvas-section-breadcrumb="true"]')).toBeNull()

    // Pressing Escape does NOT exit pinned section focus.
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' })
    })
    expect(container.querySelector(`.react-flow__node[data-id="${shotsId}"]`)).toBeNull()
  })
})
