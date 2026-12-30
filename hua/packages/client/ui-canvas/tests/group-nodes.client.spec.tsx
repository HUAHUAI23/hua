// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ReactFlow, type Edge } from '@xyflow/react'
import type { CanvasNode } from '@hua/contracts'
import { newCanvasId, newEdgeId, newGenTaskId, newMediaObjectId, newNodeId, newSlotItemId, type CanvasId, type NodeId } from '@hua/ids'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import {
  applyGroupDragChanges,
  canGroupSelection,
  groupDropTarget,
  groupSelectionTarget,
  projectGroupedGraph,
  visibleGroupBounds,
} from '../src/client/group-layout.ts'
import {
  GroupNodeCard,
  summarizeGroupRun,
} from '../src/client/group-node.tsx'
import type { Card } from '../src/client/mirror.ts'
import { defaultMediaUrlFor, type CanvasNodeRuntimeState, type CanvasTranslate } from '../src/client/node-registry.ts'
import { Overview } from '../src/client/overview.tsx'
import { selectionRunTargets } from '../src/client/selection-run.tsx'
import { Surface, type CanvasGenerationBridge } from '../src/client/surface.tsx'
import type { Actions } from '../src/client/sync.ts'
import type { CanvasFlowActions, CanvasNodeRunStateUpdate } from '../src/types.ts'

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
})

afterEach(() => {
  cleanup()
})

const t: CanvasTranslate = key => key

function makeCard(
  id: NodeId,
  nodeType: CanvasNode['data']['nodeType'],
  x: number,
  y: number,
  parentId?: NodeId,
  width = 280,
  height = 160,
): Card {
  return {
    id,
    type: nodeType,
    position: { x, y },
    width,
    height,
    data: {
      nodeId: id,
      nodeType,
      title: `${nodeType}-${id.slice(-4)}`,
      ...(parentId ? { parentId } : {}),
    },
  }
}

it('reports only the visible group frame when folding hides a distant nested group', () => {
  const outer = newNodeId()
  const inner = newNodeId()
  const nodes = [
    makeCard(outer, 'node_group', 0, 0),
    makeCard(inner, 'node_group', 1200, 0, outer),
    makeCard(newNodeId(), 'text', 1200, 0, inner),
  ]
  const metrics = new Map([[outer, { collapsedHeight: 77 }]])
  const folded = projectGroupedGraph(nodes, [], new Set([outer]), metrics)
  expect(visibleGroupBounds(folded.nodes)).toEqual([{ x: 0, y: 0, width: 320, height: 77 }])
  const expanded = projectGroupedGraph(nodes, [], new Set([inner]))
  expect(visibleGroupBounds(expanded.nodes)).toContainEqual({ x: 1200, y: 0, width: 320, height: 84 })
})

function makeCanvasNode(
  id: NodeId,
  nodeType: CanvasNode['data']['nodeType'],
  title: string,
  parentId?: NodeId,
): CanvasNode {
  const frame = parentId ? { position: { x: 0, y: 0 }, parentId } : { position: { x: 0, y: 0 } }
  if (nodeType === 'node_group') {
    return { id, createdBy: 'person', frame, data: { nodeType, title } }
  }
  if (nodeType === 'video_generation') {
    return {
      id,
      createdBy: 'person',
      frame,
      data: {
        nodeType: 'video_generation',
        title,
        prompt: 'Rainy street tracking shot',
        params: {},
        mediaSlots: {},
        mediaView: { versions: [] },
      },
    }
  }
  return { id, createdBy: 'person', frame, data: { nodeType: 'text', title, text: 'Script note' } }
}

function writeYjsNode(
  doc: Y.Doc,
  node: CanvasNode,
  position: { x: number; y: number },
): void {
  const yNode = new Y.Map<unknown>()
  doc.getMap<Y.Map<unknown>>('nodes').set(node.id, yNode)
  yNode.set('id', node.id)
  yNode.set('createdBy', node.createdBy)
  const yData = new Y.Map<unknown>()
  yNode.set('data', yData)
  yData.set('nodeType', node.data.nodeType)
  yData.set('title', node.data.title)
  if (node.data.nodeType === 'text') {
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
  if (node.frame.parentId) yFrame.set('parentId', node.frame.parentId)
}

function encodeBase64(bytes: Uint8Array): string {
  return btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''))
}

describe('group-layout pure helpers', () => {
  it('chooses the smallest expanded sibling under the center and keeps existing members out of the join request', () => {
    const large = makeCard(newNodeId(), 'node_group', 0, 0, undefined, 800, 400)
    const small = makeCard(newNodeId(), 'node_group', 100, 0)
    const child = makeCard(newNodeId(), 'text', 100, 0, small.data.nodeId)
    const leaf = makeCard(newNodeId(), 'text', -10, 10)
    const cards = [large, small, child, leaf]
    expect(groupDropTarget(leaf, cards, new Set())).toBe(small.id)
    expect(groupDropTarget(leaf, cards, new Set([small.id]))).toBe(large.id)
    expect(groupDropTarget(small, cards, new Set())).toBe(large.id)
    expect(groupDropTarget(child, cards, new Set())).toBeUndefined()
    expect(groupDropTarget(leaf, [{ ...small, hidden: true }], new Set())).toBeUndefined()
    expect(groupSelectionTarget([small, child, leaf])).toEqual({ groupId: small.id, nodeIds: [leaf.id] })
    expect(groupSelectionTarget([large, child])).toBeUndefined()
    expect(groupSelectionTarget([small, child])).toBeUndefined()
    expect(groupSelectionTarget(cards)).toBeUndefined()
  })

  it('groups siblings of any kind except episode sections', () => {
    const outerId = newNodeId()
    const inner = makeCard(newNodeId(), 'node_group', 20, 20)
    const a = makeCard(newNodeId(), 'text', 0, 0)
    const nested = makeCard(newNodeId(), 'text', 20, 80, outerId)
    const nestedGroup = makeCard(newNodeId(), 'node_group', 320, 80, outerId)
    const root = makeCard(newNodeId(), 'node_group', 800, 0)
    const section = { ...root, data: { ...root.data, section: true as const } }

    expect(canGroupSelection([])).toBe(false)
    expect(canGroupSelection([a])).toBe(true)
    expect(canGroupSelection([inner, a])).toBe(true)
    expect(canGroupSelection([nested, nestedGroup])).toBe(true)
    expect(canGroupSelection([a, nested])).toBe(false)
    expect(canGroupSelection([section, a])).toBe(false)
  })

  it('layers and folds groups nested three levels deep', () => {
    const ids = [newNodeId(), newNodeId(), newNodeId()] as const
    const leaf = makeCard(newNodeId(), 'text', 400, 400, ids[2])
    const cards = [leaf, makeCard(ids[2], 'node_group', 0, 0, ids[1]), makeCard(ids[1], 'node_group', 0, 0, ids[0]), makeCard(ids[0], 'node_group', 0, 0)]
    const { nodes } = projectGroupedGraph(cards, [], new Set())
    expect(nodes.map(node => [node.id, node.zIndex])).toEqual([[ids[0], -3], [ids[1], -2], [ids[2], -1], [leaf.id, 1]])
    // Every level encloses the next one, computed from the leaf outwards.
    expect(nodes.map(node => node.position.x)).toEqual([328, 352, 376, 400])
    const folded = projectGroupedGraph(cards, [], new Set([ids[1]]))
    expect(folded.nodes.filter(node => node.hidden).map(node => node.id)).toEqual([ids[2], leaf.id])
  })

  it('computes nested group bounds, zIndex layering and hides descendants when collapsed', () => {
    const outerId = newNodeId()
    const flowId = newNodeId()
    const childA = newNodeId()
    const childB = newNodeId()

    const cards: Card[] = [
      makeCard(childA, 'video_generation', 100, 120, flowId, 300, 260),
      makeCard(childB, 'video_generation', 460, 140, flowId, 300, 260),
      makeCard(flowId, 'node_group', 100, 120, outerId, 360, 220),
      makeCard(outerId, 'node_group', 100, 120, undefined, 360, 220),
    ]
    const edges: Edge[] = [
      { id: 'edge-1', source: childA, target: childB },
    ]

    const expanded = projectGroupedGraph(cards, edges, new Set())
    expect(expanded.nodes.map(node => node.id)).toEqual([outerId, flowId, childA, childB])
    expect(expanded.nodes[0]?.zIndex).toBe(-2)
    expect(expanded.nodes[1]?.zIndex).toBe(-1)
    expect(expanded.nodes[2]?.zIndex).toBe(1)

    const flowCard = expanded.nodes.find(node => node.id === flowId)
    expect(flowCard).toBeDefined()
    expect(flowCard?.position).toEqual({ x: 76, y: 56 })
    expect(flowCard?.width).toBe(708)
    expect(flowCard?.height).toBe(368)

    const outerCard = expanded.nodes.find(node => node.id === outerId)
    expect(outerCard).toBeDefined()
    expect(outerCard?.position.x).toBeLessThan(flowCard?.position.x ?? 0)
    expect(outerCard?.position.y).toBeLessThan(flowCard?.position.y ?? 0)
    expect(outerCard?.width).toBeGreaterThan(flowCard?.width ?? 0)
    expect(Boolean(expanded.edges[0]?.hidden)).toBe(false)

    // Collapsing flowId hides its children and incident edge.
    const collapsed = projectGroupedGraph(cards, edges, new Set([flowId]))
    expect(collapsed.nodes.find(node => node.id === childA)?.hidden).toBe(true)
    expect(collapsed.nodes.find(node => node.id === childB)?.hidden).toBe(true)
    expect(collapsed.nodes.find(node => node.id === flowId)?.height).toBe(84)
    expect(collapsed.edges[0]?.hidden).toBe(true)

    // Expanded topInset shifts the group container upward above children and expands outer container bottom-up.
    const withTopInset = projectGroupedGraph(
      cards,
      edges,
      new Set(),
      new Map([[flowId, { topInset: 112 }]]),
    )
    const shiftedFlow = withTopInset.nodes.find(node => node.id === flowId)
    const shiftedOuter = withTopInset.nodes.find(node => node.id === outerId)
    expect(shiftedFlow?.position).toEqual({ x: 76, y: 8 })
    expect(shiftedFlow?.height).toBe(416)
    expect(withTopInset.nodes.find(node => node.id === childA)?.position).toEqual({ x: 100, y: 120 })
    expect(shiftedOuter?.position.y).toBe(8 - 64)

    // Collapsed height measurement expands the collapsed group height so outer containers wrap multi-line notices.
    const collapsedTall = projectGroupedGraph(
      cards,
      edges,
      new Set([flowId]),
      new Map([[flowId, { collapsedHeight: 168 }]]),
    )
    expect(collapsedTall.nodes.find(node => node.id === flowId)?.height).toBe(168)
    expect(collapsedTall.nodes.find(node => node.id === flowId)?.style).toMatchObject({
      width: 320,
      minHeight: 168,
      height: 'auto',
    })
    const selected = projectGroupedGraph(cards, edges, new Set([flowId]), new Map([[flowId, { collapsedHeight: 74 }]]))
    expect(selected.nodes.find(node => node.id === flowId)).toMatchObject({ height: 74, style: { minHeight: 74 } })
  })

  it('propagates group drag deltas to descendants and collects all final positions on drag end', () => {
    const groupId = newNodeId()
    const childA = newNodeId()
    const childB = newNodeId()

    const prevGroup = makeCard(groupId, 'node_group', 76, 56)
    const prevChildA = makeCard(childA, 'text', 100, 120, groupId)
    const prevChildB = makeCard(childB, 'text', 420, 120, groupId)
    const prev: Card[] = [prevGroup, prevChildA, prevChildB]
    const applied: Card[] = [
      { ...prevGroup, position: { x: 176, y: 106 } },
      prevChildA,
      prevChildB,
    ]

    const { nodes, movedPositions } = applyGroupDragChanges(prev, applied, [
      { id: groupId, type: 'position', position: { x: 176, y: 106 }, dragging: false },
    ])

    expect(nodes.find(node => node.id === childA)?.position).toEqual({ x: 200, y: 170 })
    expect(nodes.find(node => node.id === childB)?.position).toEqual({ x: 520, y: 170 })
    expect(movedPositions).toEqual([
      { id: groupId, x: 176, y: 106 },
      { id: childA, x: 200, y: 170 },
      { id: childB, x: 520, y: 170 },
    ])
  })
})

describe('GroupContainerCard and summarizeGroupRun', () => {
  it('summarizes group and member run states accurately', () => {
    expect(summarizeGroupRun(undefined, [undefined, undefined])).toMatchObject({
      status: 'idle',
      runnableTotal: 2,
      succeeded: 0,
    })

    expect(
      summarizeGroupRun(
        { runId: 'run-1', status: 'running' },
        [{ runId: 'run-1', status: 'succeeded' }, { runId: 'run-1', status: 'running' }],
      ),
    ).toMatchObject({
      status: 'running',
      runId: 'run-1',
      runnableTotal: 2,
      succeeded: 1,
      running: 1,
    })

    expect(
      summarizeGroupRun(
        { runId: 'run-2', status: 'failed', error: 'quota exceeded' },
        [{ runId: 'run-2', status: 'failed', error: 'quota exceeded' }, { runId: 'run-2', status: 'cancelled' }],
      ),
    ).toMatchObject({
      status: 'failed',
      failed: 1,
      cancelled: 1,
      error: 'quota exceeded',
    })
  })

  it('does not borrow solo member runs or leak solo failures into group summary', () => {
    // Only one member has an independent solo run: group stays idle and has no cancellable runId.
    const soloOnly = summarizeGroupRun(undefined, [
      { runId: 'solo-1', status: 'running' },
      undefined,
    ])
    expect(soloOnly).toMatchObject({
      status: 'idle',
      runnableTotal: 2,
      succeeded: 0,
      running: 0,
    })
    expect(soloOnly.runId).toBeUndefined()

    // Succeeded 2-member group run stays 2/2 even after one member re-runs solo and fails.
    const succeededWithSoloFailure = summarizeGroupRun(
      {
        runId: 'group-run-1',
        status: 'succeeded',
        groupProgress: {
          total: 2,
          succeeded: 2,
          running: 0,
          queued: 0,
          failed: 0,
          cancelled: 0,
          unknown: 0,
        },
      },
      [
        { runId: 'solo-2', status: 'failed', error: 'solo failure' },
        { runId: 'group-run-1', status: 'succeeded' },
      ],
    )
    expect(succeededWithSoloFailure).toMatchObject({
      status: 'succeeded',
      runId: 'group-run-1',
      runnableTotal: 2,
      succeeded: 2,
      failed: 0,
    })
    expect(succeededWithSoloFailure.error).toBeUndefined()
  })

  it('drops a settled result once every member has run again elsewhere', () => {
    const failed: CanvasNodeRuntimeState = { runId: 'group', status: 'failed', error: 'quota exceeded' }
    expect(summarizeGroupRun(failed, [{ runId: 'outer', status: 'succeeded' }, { runId: 'group', status: 'skipped' }]))
      .toMatchObject({ status: 'failed', error: 'quota exceeded' })
    const rerun = summarizeGroupRun(failed, [{ runId: 'outer', status: 'succeeded' }, { runId: 'outer', status: 'succeeded' }])
    expect(rerun).toMatchObject({ status: 'idle', runnableTotal: 2 })
    expect(rerun.error).toBeUndefined()
    expect(summarizeGroupRun({ runId: 'group', status: 'running' }, [{ runId: 'outer', status: 'succeeded' }]).status).toBe('running')
  })

  it('names the upstream outside the group before running and enables the run once it has output', async () => {
    const outer = makeCanvasNode(newNodeId(), 'node_group', 'Sequence')
    const inner = makeCanvasNode(newNodeId(), 'node_group', 'Shots', outer.id)
    const shot = makeCanvasNode(newNodeId(), 'video_generation', 'Shot', inner.id)
    const opening = makeCanvasNode(newNodeId(), 'video_generation', 'Opening')
    const edges = [{ id: newEdgeId(), kind: 'continuation' as const, source: opening.id, target: shot.id }]
    const runGroup = vi.fn(async () => ({ id: 'run' }))
    const card = (upstream: CanvasNode, runtime?: CanvasNodeRuntimeState) => <GroupNodeCard id={outer.id} node={outer} selected={false}
      urlFor={defaultMediaUrlFor} t={(key, params) => params ? `${key}:${JSON.stringify(params)}` : key}
      nodes={[outer, inner, shot, upstream]} edges={edges} groupMembers={[inner]} {...(runtime && { runtime })}
      flows={{ run: vi.fn(), cancel: vi.fn(), runGroup }} />
    const { rerender } = render(card(opening))
    const button = () => screen.getByRole<HTMLButtonElement>('button', { name: 'runGroup' })
    expect(screen.getByRole('status').textContent).toContain('Opening')
    expect(button().disabled).toBe(true)

    if (!('mediaView' in opening.data)) throw new Error('Expected a generator')
    const ready = { ...opening, data: { ...opening.data, mediaView: { versions: [{ taskId: newGenTaskId(), mediaIds: [newMediaObjectId()] }] } } }
    rerender(card(ready))
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent.click(button())
    await waitFor(() => { expect(runGroup).toHaveBeenCalledWith({ groupId: outer.id }) })

    rerender(card(ready, { runId: 'run', status: 'failed', error: 'quota exceeded', groupProgress: { total: 1, succeeded: 0, running: 0, queued: 0, failed: 1, cancelled: 0, unknown: 0 } }))
    expect(screen.getByRole('alert').textContent).toBe('quota exceeded')
    expect(screen.getByText('groupFailed · 1/1')).toBeTruthy()
  })

  it('requires explicit confirmation before retrying when group or any runnable member is unknown', async () => {
    const groupId = newNodeId()
    const memberA = newNodeId()
    const memberB = newNodeId()
    const group = makeCanvasNode(groupId, 'node_group', '待确认组')
    const shotA = makeCanvasNode(memberA, 'video_generation', '镜头 A', groupId)
    const shotB = makeCanvasNode(memberB, 'video_generation', '镜头 B', groupId)

    const runGroup = vi.fn(async () => ({ id: 'group-run-retry' }))
    const confirmUnknown = vi.fn()
    const flows: CanvasFlowActions = {
      run: vi.fn(async () => ({ id: 'solo' })),
      runGroup,
      cancel: vi.fn(async () => {}),
      confirmUnknown,
    }

    // Case 1: Only a member is unknown while group itself is idle.
    const { rerender } = render(
      <GroupNodeCard
        id={groupId}
        node={group}
        selected={false}
        urlFor={defaultMediaUrlFor}
        t={t}
        flows={flows}
        groupMembers={[shotA, shotB]}
        getMemberRuntime={id => (id === memberA ? { runId: 'solo-unk', status: 'unknown' } : undefined)}
      />,
    )

    const runBtn = screen.getByRole('button', { name: 'runGroup' }) as HTMLButtonElement
    expect(runBtn.disabled).toBe(true)
    const confirmBtn = screen.getByRole('button', { name: 'confirmUnknownRetry' }) as HTMLButtonElement
    fireEvent.click(confirmBtn)
    expect(confirmUnknown).toHaveBeenCalledWith({ nodeId: memberA, runId: 'solo-unk' })
    expect(runBtn.disabled).toBe(false)
    fireEvent.click(runBtn)
    await waitFor(() => { expect(runGroup).toHaveBeenCalledWith({ groupId }) })

    // Case 2: Group itself is unknown.
    confirmUnknown.mockClear()
    runGroup.mockClear()
    rerender(
      <GroupNodeCard
        id={groupId}
        node={group}
        selected={false}
        urlFor={defaultMediaUrlFor}
        t={t}
        flows={flows}
        runtime={{ runId: 'group-unk', status: 'unknown' }}
        groupMembers={[shotA, shotB]}
        getMemberRuntime={() => undefined}
      />,
    )

    const runBtn2 = screen.getByRole('button', { name: 'runGroup' }) as HTMLButtonElement
    expect(runBtn2.disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'confirmUnknownRetry' }))
    expect(confirmUnknown).toHaveBeenCalledWith({ nodeId: groupId, runId: 'group-unk' })
    expect(runBtn2.disabled).toBe(false)
    fireEvent.click(runBtn2)
    await waitFor(() => { expect(runGroup).toHaveBeenCalledWith({ groupId }) })
  })

  it('triggers runGroup, cancel, collapse and ungroup, and offers no run button without generators', async () => {
    const groupId = newNodeId()
    const nodeGroupId = newNodeId()
    const videoId = newNodeId()
    const textId = newNodeId()
    const group = makeCanvasNode(groupId, 'node_group', '分镜组')
    const nodeGroup = makeCanvasNode(nodeGroupId, 'node_group', '视觉参考组')
    const videoMember = makeCanvasNode(videoId, 'video_generation', '镜头 1', groupId)
    const textMember = makeCanvasNode(textId, 'text', '说明', nodeGroupId)

    const runGroup = vi.fn(async () => ({ id: 'run-group-1' }))
    const cancel = vi.fn(async () => {})
    const onToggleGroupCollapse = vi.fn()
    const onUngroup = vi.fn()
    const flows: CanvasFlowActions = {
      run: vi.fn(async () => ({ id: 'single-run' })),
      runGroup,
      cancel,
    }

    const { rerender } = render(
      <GroupNodeCard
        id={groupId}
        node={group}
        selected={false}
        urlFor={defaultMediaUrlFor}
        t={t}
        flows={flows}
        groupMembers={[videoMember]}
        onToggleGroupCollapse={onToggleGroupCollapse}
        onUngroup={onUngroup}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'runGroup' }))
    await waitFor(() => { expect(runGroup).toHaveBeenCalledWith({ groupId }) })

    fireEvent.click(screen.getByRole('button', { name: 'collapseGroup' }))
    expect(onToggleGroupCollapse).toHaveBeenCalledWith(groupId)

    fireEvent.click(screen.getByRole('button', { name: 'ungroup' }))
    expect(onUngroup).toHaveBeenCalledWith(groupId)

    const runningState: CanvasNodeRuntimeState = { runId: 'run-group-1', status: 'running' }
    rerender(
      <GroupNodeCard
        id={groupId}
        node={group}
        selected={true}
        urlFor={defaultMediaUrlFor}
        t={t}
        flows={flows}
        runtime={runningState}
        groupMembers={[videoMember]}
        onToggleGroupCollapse={onToggleGroupCollapse}
        onUngroup={onUngroup}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'cancelGroupRun' }))
    await waitFor(() => { expect(cancel).toHaveBeenCalledWith('run-group-1') })

    render(
      <GroupNodeCard
        id={nodeGroupId}
        node={nodeGroup}
        selected={false}
        urlFor={defaultMediaUrlFor}
        t={t}
        flows={flows}
        groupMembers={[textMember]}
        onToggleGroupCollapse={onToggleGroupCollapse}
        onUngroup={onUngroup}
      />,
    )
    expect(screen.getByText('视觉参考组')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'runGroup' })).toBeNull()
  })
})

describe('Surface group / ungroup / collapse / group run integration', () => {
  it('groups selected nodes via Remote groupNodes, collapses/expands, runs, cancels and ungroups', async () => {
    const canvasId = newCanvasId()
    const nodeA = newNodeId()
    const nodeB = newNodeId()
    const createdGroupId = newNodeId()

    const doc = new Y.Doc()
    writeYjsNode(doc, makeCanvasNode(nodeA, 'video_generation', '镜头 A'), { x: 40, y: 100 })
    writeYjsNode(doc, makeCanvasNode(nodeB, 'video_generation', '镜头 B'), { x: 400, y: 100 })

    let seq = 0
    let pushFrame: ((update: Uint8Array) => void) | undefined
    const runUpdates: CanvasNodeRunStateUpdate[] = []
    let wakeRunStream: (() => void) | undefined

    const actions: Actions = {
      changed: () => {},
      snapshot: async () => ({
        ok: true,
        value: { seq, update: Y.encodeStateAsUpdate(doc) },
      }),
      follow: (_cid, _fromSeq, signal) => {
        const frames: Array<{ seq: number; update: string }> = []
        let wake: (() => void) | undefined
        pushFrame = (update: Uint8Array) => {
          seq += 1
          frames.push({ seq, update: encodeBase64(update) })
          wake?.()
          wake = undefined
        }
        const iterable = (async function* () {
          while (!signal.aborted) {
            const next = frames.shift()
            if (next) {
              yield next
              continue
            }
            await new Promise<void>(resolve => {
              wake = resolve
              signal.addEventListener('abort', () => { resolve() }, { once: true })
            })
          }
        })()
        return Object.assign(iterable, {
          send: () => {},
          end: () => {},
          dispose: () => {},
        })
      },
      edit: async () => ({ ok: true, value: seq + 1 }),
      onReset: () => () => {},
    }

    const groupNodesSpy = vi.fn(async (_cid, ids: readonly NodeId[]) => {
      const sv = Y.encodeStateVector(doc)
      doc.transact(() => {
        writeYjsNode(doc, makeCanvasNode(createdGroupId, 'node_group', '组'), { x: 40, y: 100 })
        for (const id of ids) {
          doc.getMap<Y.Map<unknown>>('nodeFrames').get(id)?.set('parentId', createdGroupId)
        }
      })
      pushFrame?.(Y.encodeStateAsUpdate(doc, sv))
      return seq
    })

    const ungroupNodeSpy = vi.fn(async (_cid, gid: NodeId) => {
      const sv = Y.encodeStateVector(doc)
      doc.transact(() => {
        for (const id of [nodeA, nodeB]) {
          doc.getMap<Y.Map<unknown>>('nodeFrames').get(id)?.delete('parentId')
        }
        doc.getMap('nodes').delete(gid)
        doc.getMap('nodeFrames').delete(gid)
      })
      pushFrame?.(Y.encodeStateAsUpdate(doc, sv))
      return seq
    })

    const runGroupSpy = vi.fn(async () => ({ id: 'flow-run-99', createdAt: 1000 }))
    const cancelRunSpy = vi.fn(async () => {})

    const generation: CanvasGenerationBridge = {
      models: async () => [],
      updateNode: async () => seq,
      groupNodes: groupNodesSpy,
      ungroupNode: ungroupNodeSpy,
      runNode: async () => ({ id: 'single-run-1' }),
      runGroup: runGroupSpy,
      cancelRun: cancelRunSpy,
      nodeRunStates: async () => [],
      followRuns: async function* (_cid, signal) {
        while (!signal.aborted) {
          const next = runUpdates.shift()
          if (next) {
            yield next
            continue
          }
          await new Promise<void>(resolve => {
            wakeRunStream = resolve
            signal.addEventListener('abort', () => { resolve() }, { once: true })
          })
        }
      },
    }

    const { container } = render(
      <div style={{ width: 1200, height: 800 }}>
        <Surface
          canvasId={canvasId}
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

    await screen.findByRole('status', { name: 'synced' })
    await waitFor(() => {
      expect(container.querySelector(`[data-node-id="${nodeA}"]`)).toBeTruthy()
      expect(container.querySelector(`[data-node-id="${nodeB}"]`)).toBeTruthy()
    })

    const rfNodeA = container.querySelector(`.react-flow__node[data-id="${nodeA}"]`) as HTMLElement
    const rfNodeB = container.querySelector(`.react-flow__node[data-id="${nodeB}"]`) as HTMLElement
    fireEvent.click(rfNodeA)
    await waitFor(() => { expect(rfNodeA.querySelector('[data-selected="true"]')).toBeTruthy() })
    fireEvent.keyDown(window, { key: 'Shift', shiftKey: true })
    fireEvent.click(rfNodeB, { shiftKey: true })
    fireEvent.keyUp(window, { key: 'Shift' })

    const toolbar = await screen.findByRole('toolbar', { name: 'selectionActions' })
    expect(toolbar.getAttribute('data-selected-count')).toBe('2')
    const groupBtn = toolbar.querySelector('[data-action="group"]')
    expect(groupBtn).toBeInstanceOf(HTMLButtonElement)
    fireEvent.click(groupBtn as HTMLButtonElement)

    await waitFor(() => {
      expect(groupNodesSpy).toHaveBeenCalledWith(canvasId, [nodeA, nodeB])
      expect(container.querySelector(`[data-group-id="${createdGroupId}"]`)).toBeTruthy()
    })

    // Trigger the run from the group header.
    const runGroupBtn = container.querySelector(`[data-group-id="${createdGroupId}"] [data-action="run-group"]`) as HTMLButtonElement
    expect(runGroupBtn).toBeTruthy()
    expect(runGroupBtn.disabled).toBe(false)
    fireEvent.click(runGroupBtn)

    await waitFor(() => {
      expect(runGroupSpy).toHaveBeenCalledWith(canvasId, createdGroupId)
      expect(container.querySelector(`[data-group-id="${createdGroupId}"] [data-action="cancel-group-run"]`)).toBeTruthy()
    })

    // Stream member progress and verify cancel button invokes cancelRun.
    act(() => {
      runUpdates.push(
        { nodeId: createdGroupId, runId: 'flow-run-99', status: 'running', createdAt: 1000, updatedAt: 1010 },
        { nodeId: nodeA, runId: 'flow-run-99', status: 'succeeded', createdAt: 1000, updatedAt: 1010 },
        { nodeId: nodeB, runId: 'flow-run-99', status: 'running', createdAt: 1000, updatedAt: 1010 },
      )
      wakeRunStream?.()
    })

    await waitFor(() => {
      const badge = container.querySelector(`[data-group-id="${createdGroupId}"] [data-group-run-status="running"]`)
      expect(badge?.textContent).toContain('1/2')
    })

    const cancelBtn = container.querySelector(`[data-group-id="${createdGroupId}"] [data-action="cancel-group-run"]`) as HTMLButtonElement
    fireEvent.click(cancelBtn)
    await waitFor(() => {
      expect(cancelRunSpy).toHaveBeenCalledWith('flow-run-99')
    })

    // Collapse and expand the group.
    const toggleCollapseBtn = container.querySelector(`[data-group-id="${createdGroupId}"] [data-action="toggle-collapse"]`) as HTMLButtonElement
    fireEvent.click(toggleCollapseBtn)
    await waitFor(() => {
      expect(container.querySelector(`[data-group-id="${createdGroupId}"]`)?.getAttribute('data-group-collapsed')).toBe('true')
    })
    fireEvent.click(toggleCollapseBtn)
    await waitFor(() => {
      expect(container.querySelector(`[data-group-id="${createdGroupId}"]`)?.getAttribute('data-group-collapsed')).toBe('false')
    })

    // The selected group's toolbar waits for cancellation of both the run and its members.
    const ungroupBtn = screen.getByRole('button', { name: 'ungroup' }) as HTMLButtonElement
    expect(ungroupBtn.disabled).toBe(true)
    act(() => {
      runUpdates.push(
        { nodeId: createdGroupId, runId: 'flow-run-99', status: 'cancelled', createdAt: 1000, updatedAt: 1020 },
        { nodeId: nodeB, runId: 'flow-run-99', status: 'cancelled', createdAt: 1000, updatedAt: 1020 },
      )
      wakeRunStream?.()
    })
    await waitFor(() => { expect(ungroupBtn.disabled).toBe(false) })
    fireEvent.click(ungroupBtn)
    await waitFor(() => {
      expect(ungroupNodeSpy).toHaveBeenCalledWith(canvasId, createdGroupId)
      expect(container.querySelector(`[data-group-id="${createdGroupId}"]`)).toBeNull()
    })
  })

  it.each(['group', 'members'])('flushes queued edits before running the selected %s once', async selection => {
    const canvasId = newCanvasId()
    const groupId = newNodeId()
    const nodeA = newNodeId()
    const nodeB = newNodeId()

    const doc = new Y.Doc()
    writeYjsNode(doc, makeCanvasNode(groupId, 'node_group', '待保存组'), { x: 20, y: 40 })
    writeYjsNode(doc, makeCanvasNode(nodeA, 'video_generation', '镜头 A', groupId), { x: 40, y: 110 })
    const consumer = makeCanvasNode(nodeB, 'video_generation', '镜头 B', groupId)
    const slotId = newSlotItemId()
    if (consumer.data.nodeType !== 'video_generation') throw new Error('Missing video fixture')
    consumer.data.mediaSlots.firstFrame = [{ id: slotId, order: 0, required: true, source: { type: 'node_output', nodeId: nodeA } }]
    writeYjsNode(doc, consumer, { x: 380, y: 110 })
    writeYjsNode(doc, makeCanvasNode(newNodeId(), 'video_generation', 'Unselected', groupId), { x: 720, y: 110 })
    const edgeId = newEdgeId()
    doc.getMap('edges').set(edgeId, new Y.Map<unknown>(Object.entries({
      id: edgeId, kind: 'media', source: nodeA, target: nodeB, targetSlot: 'firstFrame', targetSlotItemId: slotId,
    })))

    let seq = 1
    const actions: Actions = {
      changed: () => {},
      snapshot: async () => ({ ok: true, value: { seq, update: Y.encodeStateAsUpdate(doc) } }),
      follow: (_cid, _fromSeq, signal) => {
        const iterable = (async function* () {
          await new Promise<void>(resolve => {
            signal.addEventListener('abort', () => { resolve() }, { once: true })
          })
        })()
        return Object.assign(iterable, { send: () => {}, end: () => {}, dispose: () => {} })
      },
      edit: async () => ({ ok: true, value: seq + 1 }),
      onReset: () => () => {},
    }

    const persistedPrompts: string[] = []
    let releaseFirstUpdate: (() => void) | undefined
    const updateNodeSpy = vi.fn(async (_cid: CanvasId, _nid: NodeId, data: CanvasNode['data']) => {
      const prompt = data.nodeType === 'video_generation' ? data.prompt : ''
      if (persistedPrompts.length === 0) {
        await new Promise<void>(resolve => { releaseFirstUpdate = resolve })
      }
      persistedPrompts.push(prompt)
      seq += 1
      return seq
    })
    const runGroupSpy = vi.fn(async () => ({ id: 'flow-run-flushed', createdAt: 2000 }))
    const runNode = vi.fn(async () => ({ id: 'solo-unused' }))

    const generation: CanvasGenerationBridge = {
      models: async () => [],
      updateNode: updateNodeSpy,
      runNode,
      runGroup: runGroupSpy,
      cancelRun: async () => {},
      nodeRunStates: async () => [],
    }

    const { container } = render(
      <div style={{ width: 1200, height: 800 }}>
        <Surface
          canvasId={canvasId}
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

    await waitFor(() => {
      expect(container.querySelector(`[data-group-id="${groupId}"]`)).toBeTruthy()
      expect(container.querySelector(`[data-node-id="${nodeA}"]`)).toBeTruthy()
    })

    // Selecting the group must not elevate its z-index above its children.
    const rfGroup = container.querySelector(`.react-flow__node[data-id="${groupId}"]`) as HTMLElement
    const rfChildA = container.querySelector(`.react-flow__node[data-id="${nodeA}"]`) as HTMLElement
    fireEvent.click(rfGroup)
    await waitFor(() => {
      expect(Number(rfGroup.style.zIndex)).toBeLessThan(Number(rfChildA.style.zIndex))
    })

    // Select child A to open its inspector, queue two prompt edits A and B while first updateNode is blocked.
    fireEvent.click(rfChildA)
    const promptInput = await waitFor(() => {
      const textarea = container.querySelector('textarea')
      expect(textarea).toBeInstanceOf(HTMLTextAreaElement)
      return textarea as HTMLTextAreaElement
    })
    fireEvent.change(promptInput, { target: { value: 'Prompt A' } })
    fireEvent.change(promptInput, { target: { value: 'Prompt B' } })

    if (selection === 'members') {
      const childB = container.querySelector(`.react-flow__node[data-id="${nodeB}"]`)!
      fireEvent.keyDown(window, { key: 'Shift' })
      fireEvent.click(childB, { shiftKey: true })
      fireEvent.keyUp(window, { key: 'Shift' })
      fireEvent.click(await screen.findByRole('button', { name: 'runSelected' }))
    } else {
      fireEvent.click(container.querySelector(`[data-group-id="${groupId}"] [data-action="run-group"]`)!)
    }

    // runGroup must NOT fire before both queued edits finish persisting.
    await act(async () => { await Promise.resolve() })
    expect(runGroupSpy).not.toHaveBeenCalled()

    releaseFirstUpdate?.()
    await waitFor(() => {
      expect(persistedPrompts).toEqual(['Prompt A', 'Prompt B'])
      expect(runGroupSpy).toHaveBeenCalledTimes(1)
    })
    expect(runNode).not.toHaveBeenCalled()
    if (selection === 'members') expect(runGroupSpy).toHaveBeenCalledWith(canvasId, groupId, [nodeA, nodeB])
    else expect(runGroupSpy).toHaveBeenCalledWith(canvasId, groupId)
  })

  it('aborts runGroup when flushing a member edit fails', async () => {
    const canvasId = newCanvasId()
    const groupId = newNodeId()
    const nodeA = newNodeId()

    const doc = new Y.Doc()
    writeYjsNode(doc, makeCanvasNode(groupId, 'node_group', '保存失败组'), { x: 20, y: 40 })
    writeYjsNode(doc, makeCanvasNode(nodeA, 'video_generation', '镜头 A', groupId), { x: 40, y: 110 })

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

    let rejectUpdate: ((err: Error) => void) | undefined
    const runGroupSpy = vi.fn(async () => ({ id: 'should-not-run', createdAt: 3000 }))
    const generation: CanvasGenerationBridge = {
      models: async () => [],
      updateNode: () => new Promise<number>((_resolve, reject) => { rejectUpdate = reject }),
      runNode: async () => ({ id: 'solo-unused' }),
      runGroup: runGroupSpy,
      cancelRun: async () => {},
      nodeRunStates: async () => [],
    }

    const { container } = render(
      <div style={{ width: 1200, height: 800 }}>
        <Surface
          canvasId={canvasId}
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

    await waitFor(() => {
      expect(container.querySelector(`[data-node-id="${nodeA}"]`)).toBeTruthy()
    })

    const rfChildA = container.querySelector(`.react-flow__node[data-id="${nodeA}"]`) as HTMLElement
    fireEvent.click(rfChildA)
    const promptInput = await waitFor(() => {
      const textarea = container.querySelector('textarea')
      expect(textarea).toBeInstanceOf(HTMLTextAreaElement)
      return textarea as HTMLTextAreaElement
    })
    fireEvent.change(promptInput, { target: { value: 'Unsaved Prompt' } })

    const runGroupBtn = container.querySelector(`[data-group-id="${groupId}"] [data-action="run-group"]`) as HTMLButtonElement
    fireEvent.click(runGroupBtn)

    await waitFor(() => { expect(rejectUpdate).toBeDefined() })
    rejectUpdate?.(new Error('network down'))

    await waitFor(() => {
      expect(container.querySelector(`[data-group-id="${groupId}"] [data-group-error="true"]`)).toBeTruthy()
    })
    expect(runGroupSpy).not.toHaveBeenCalled()
  })

  it('blocks Surface runGroup when a member or group is unknown until confirmed, and never cancels solo member runs', async () => {
    const canvasId = newCanvasId()
    const groupId = newNodeId()
    const nodeA = newNodeId()
    const nodeB = newNodeId()

    const doc = new Y.Doc()
    writeYjsNode(doc, makeCanvasNode(groupId, 'node_group', '待确认与隔离组'), { x: 20, y: 40 })
    writeYjsNode(doc, makeCanvasNode(nodeA, 'video_generation', '镜头 A', groupId), { x: 40, y: 110 })
    writeYjsNode(doc, makeCanvasNode(nodeB, 'video_generation', '镜头 B', groupId), { x: 380, y: 110 })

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

    const runUpdates: CanvasNodeRunStateUpdate[] = []
    let wakeRunStream: (() => void) | undefined
    const runGroupSpy = vi.fn(async () => ({ id: 'group-run-after-confirm', createdAt: 5000 }))
    const cancelRunSpy = vi.fn(async () => {})

    const generation: CanvasGenerationBridge = {
      models: async () => [],
      updateNode: async () => 2,
      runNode: async () => ({ id: 'solo-1', createdAt: 1000 }),
      runGroup: runGroupSpy,
      cancelRun: cancelRunSpy,
      nodeRunStates: async () => [
        { nodeId: nodeA, runId: 'solo-1', status: 'running', createdAt: 1000, updatedAt: 1000 },
      ],
      followRuns: async function* (_cid, signal) {
        while (!signal.aborted) {
          const next = runUpdates.shift()
          if (next) {
            yield next
            continue
          }
          await new Promise<void>(resolve => {
            wakeRunStream = resolve
            signal.addEventListener('abort', () => { resolve() }, { once: true })
          })
        }
      },
    }

    const { container } = render(
      <div style={{ width: 1200, height: 800 }}>
        <Surface
          canvasId={canvasId}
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

    await waitFor(() => {
      expect(container.querySelector(`[data-group-id="${groupId}"]`)).toBeTruthy()
    })

    // Member A has an independent solo run `solo-1`: group header must stay idle and MUST NOT show a cancel button.
    expect(container.querySelector(`[data-group-id="${groupId}"] [data-action="cancel-group-run"]`)).toBeNull()
    expect(container.querySelector(`[data-group-id="${groupId}"]`)?.getAttribute('data-group-status')).toBe('idle')

    // Transition member A to unknown; group run button must be disabled until explicitly confirmed.
    act(() => {
      runUpdates.push({ nodeId: nodeA, runId: 'solo-1', status: 'unknown', createdAt: 1000, updatedAt: 1020 })
      wakeRunStream?.()
    })

    const confirmBtn = await waitFor(() => {
      const btn = container.querySelector(`[data-group-id="${groupId}"] [data-action="confirm-group-unknown"]`)
      expect(btn).toBeInstanceOf(HTMLButtonElement)
      return btn as HTMLButtonElement
    })
    const runBtn = container.querySelector(`[data-group-id="${groupId}"] [data-action="run-group"]`) as HTMLButtonElement
    expect(runBtn.disabled).toBe(true)

    fireEvent.click(confirmBtn)
    const toolbarRun = await screen.findByRole('button', { name: 'runGroup' })
    await waitFor(() => { expect(toolbarRun.hasAttribute('disabled')).toBe(false) })
    fireEvent.click(toolbarRun)
    await waitFor(() => {
      expect(runGroupSpy).toHaveBeenCalledWith(canvasId, groupId)
    })
    expect(cancelRunSpy).not.toHaveBeenCalled()
  })

  it('excludes collapsed hidden group members and their edges from Overview', async () => {
    const groupId = newNodeId()
    const memberA = newNodeId()
    const memberB = newNodeId()

    const rawNodes: Card[] = [
      makeCard(groupId, 'node_group', 0, 0),
      makeCard(memberA, 'video_generation', 20, 80, groupId),
      makeCard(memberB, 'video_generation', 340, 80, groupId),
    ]
    for (let i = 0; i < 99; i += 1) {
      rawNodes.push(makeCard(newNodeId(), 'text', (i % 10) * 320, 400 + Math.floor(i / 10) * 180))
    }
    const rawEdges: Edge[] = [
      { id: 'edge-ab', source: memberA, target: memberB },
    ]

    const projected = projectGroupedGraph(rawNodes, rawEdges, new Set([groupId]))
    expect(projected.nodes).toHaveLength(102)
    expect(projected.nodes.filter(node => node.hidden)).toHaveLength(2)
    expect(projected.edges[0]?.hidden).toBe(true)

    const fakeCtx: Partial<CanvasRenderingContext2D> = {
      resetTransform: () => {},
      clearRect: () => {},
      setTransform: () => {},
      stroke: () => {},
      fillRect: () => {},
      strokeStyle: '',
      lineWidth: 1,
      fillStyle: '',
    }
    const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () => fakeCtx as CanvasRenderingContext2D,
    )
    const originalPath2D = globalThis.Path2D
    if (typeof globalThis.Path2D === 'undefined') {
      class FakePath2D {
        moveTo(): void {}
        lineTo(): void {}
      }
      Object.defineProperty(globalThis, 'Path2D', { value: FakePath2D, configurable: true, writable: true })
    }

    try {
      const { container } = render(
        <div style={{ width: 800, height: 600 }}>
          <ReactFlow nodes={[]} edges={[]} defaultViewport={{ x: 0, y: 0, zoom: 0.39 }}>
            <Overview onSelect={vi.fn()} nodes={projected.nodes} edges={projected.edges} />
          </ReactFlow>
        </div>,
      )

      const canvas = await waitFor(() => {
        const el = container.querySelector('canvas[aria-hidden]')
        expect(el).toBeInstanceOf(HTMLCanvasElement)
        return el as HTMLCanvasElement
      })
      // 102 total nodes minus 2 collapsed members = 100 drawn; incident edge between hidden members excluded.
      expect(canvas.dataset.nodes).toBe('100')
      expect(canvas.dataset.edges).toBe('0')
    } finally {
      getContextSpy.mockRestore()
      Object.defineProperty(globalThis, 'Path2D', { value: originalPath2D, configurable: true, writable: true })
    }
  })
})

it('submits a selected group once and joins nested selections into one plan', () => {
  const outer = makeCanvasNode(newNodeId(), 'node_group', 'Sequence')
  const inner = makeCanvasNode(newNodeId(), 'node_group', 'Shots', outer.id)
  const deep = makeCanvasNode(newNodeId(), 'node_group', 'Close-ups', inner.id)
  const a = makeCanvasNode(newNodeId(), 'video_generation', 'A', deep.id)
  const b = makeCanvasNode(newNodeId(), 'video_generation', 'B', inner.id)
  const c = makeCanvasNode(newNodeId(), 'video_generation', 'C', outer.id)
  const free = makeCanvasNode(newNodeId(), 'video_generation', 'Free')
  const note = makeCanvasNode(newNodeId(), 'text', 'Note')
  const nodes = [outer, inner, deep, a, b, c, free, note]
  const targets = (...selected: CanvasNode[]) => selectionRunTargets(nodes, new Set(selected.map(node => node.id)))
  expect(targets(outer, note)).toEqual([{ groupId: outer.id }])
  expect(targets(...nodes)).toEqual([{ groupId: outer.id }, { nodeId: free.id }])
  expect(targets(note)).toEqual([])
  // One node or one group runs alone at any depth.
  expect(targets(a)).toEqual([{ nodeId: a.id }])
  expect(targets(deep)).toEqual([{ groupId: deep.id }])
  // Several members use the innermost group that contains all of them.
  expect(targets(a, b)).toEqual([{ groupId: inner.id, memberIds: [a.id, b.id] }])
  expect(targets(deep, b)).toEqual([{ groupId: inner.id, memberIds: [a.id, b.id] }])
  expect(targets(a, c, free)).toEqual([{ groupId: outer.id, memberIds: [a.id, c.id] }, { nodeId: free.id }])
})

it('keeps intermediate dependencies between selected members without running a sibling branch', () => {
  const group = makeCanvasNode(newNodeId(), 'node_group', 'Shots')
  const a = makeCanvasNode(newNodeId(), 'video_generation', 'A', group.id)
  const b = makeCanvasNode(newNodeId(), 'video_generation', 'B', group.id)
  const c = makeCanvasNode(newNodeId(), 'video_generation', 'C', group.id)
  const other = makeCanvasNode(newNodeId(), 'video_generation', 'Other', group.id)
  const edges = [
    { id: newEdgeId(), kind: 'continuation' as const, source: a.id, target: b.id },
    { id: newEdgeId(), kind: 'continuation' as const, source: b.id, target: c.id },
    { id: newEdgeId(), kind: 'continuation' as const, source: a.id, target: other.id },
    { id: newEdgeId(), kind: 'reference' as const, source: other.id, target: c.id },
  ]
  expect(selectionRunTargets([group, c, b, a, other], new Set([a.id, c.id]), edges)).toEqual([
    { groupId: group.id, memberIds: [c.id, a.id, b.id] },
  ])
})
