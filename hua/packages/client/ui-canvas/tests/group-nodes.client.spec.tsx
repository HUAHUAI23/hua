// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Edge } from '@xyflow/react'
import type { CanvasNode } from '@hua/contracts'
import { newCanvasId, newNodeId, type NodeId } from '@hua/ids'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import {
  applyGroupDragChanges,
  canGroupSelection,
  projectGroupedGraph,
} from '../src/client/group-layout.ts'
import {
  FlowGroupNodeCard,
  NodeGroupNodeCard,
  summarizeGroupRun,
} from '../src/client/group-node.tsx'
import type { Card } from '../src/client/mirror.ts'
import { defaultMediaUrlFor, type CanvasNodeRuntimeState, type CanvasTranslate } from '../src/client/node-registry.ts'
import { Surface, type CanvasGenerationBridge } from '../src/client/surface.tsx'
import type { Actions } from '../src/client/sync.ts'
import type { CanvasFlowActions, CanvasNodeRunStateUpdate } from '../src/types.ts'

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
  }
})

afterEach(() => {
  cleanup()
})

const t: CanvasTranslate = (key => String(key)) as CanvasTranslate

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

function makeCanvasNode(
  id: NodeId,
  nodeType: CanvasNode['data']['nodeType'],
  title: string,
  parentId?: NodeId,
): CanvasNode {
  const frame = parentId ? { position: { x: 0, y: 0 }, parentId } : { position: { x: 0, y: 0 } }
  if (nodeType === 'flow_group' || nodeType === 'node_group') {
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
  it('enforces Host nesting rules in canGroupSelection', () => {
    const outerId = newNodeId()
    const flowId = newNodeId()
    const leafA = newNodeId()
    const leafB = newNodeId()

    const nodeMap = new Map<string, CanvasNode>([
      [outerId, makeCanvasNode(outerId, 'node_group', 'Outer')],
      [flowId, makeCanvasNode(flowId, 'flow_group', 'Flow', outerId)],
      [leafA, makeCanvasNode(leafA, 'text', 'A')],
      [leafB, makeCanvasNode(leafB, 'text', 'B')],
    ])
    const getNode = (id: string) => nodeMap.get(id)

    const cardOuter = makeCard(outerId, 'node_group', 0, 0)
    const cardFlowTop = makeCard(flowId, 'flow_group', 20, 20)
    const cardA = makeCard(leafA, 'text', 0, 0)
    const cardB = makeCard(leafB, 'text', 320, 0)
    const cardAInOuter = makeCard(leafA, 'text', 20, 80, outerId)
    const cardBInOuter = makeCard(leafB, 'text', 320, 80, outerId)

    expect(canGroupSelection([], 'flow_group', getNode)).toBe(false)
    expect(canGroupSelection([cardA, cardB], 'flow_group', getNode)).toBe(true)
    expect(canGroupSelection([cardA, cardB], 'node_group', getNode)).toBe(true)

    // Mixed parents are rejected.
    expect(canGroupSelection([cardA, cardBInOuter], 'flow_group', getNode)).toBe(false)

    // flow_group inside node_group is allowed; node_group inside node_group is rejected.
    expect(canGroupSelection([cardAInOuter, cardBInOuter], 'flow_group', getNode)).toBe(true)
    expect(canGroupSelection([cardAInOuter, cardBInOuter], 'node_group', getNode)).toBe(false)

    // node_group may wrap a top-level flow_group, but flow_group may not wrap another flow_group or node_group.
    expect(canGroupSelection([cardFlowTop, cardA], 'node_group', getNode)).toBe(true)
    expect(canGroupSelection([cardFlowTop, cardA], 'flow_group', getNode)).toBe(false)
    expect(canGroupSelection([cardOuter, cardA], 'node_group', getNode)).toBe(false)
  })

  it('computes nested group bounds, zIndex layering and hides descendants when collapsed', () => {
    const outerId = newNodeId()
    const flowId = newNodeId()
    const childA = newNodeId()
    const childB = newNodeId()

    const cards: Card[] = [
      makeCard(childA, 'video_generation', 100, 120, flowId, 300, 260),
      makeCard(childB, 'video_generation', 460, 140, flowId, 300, 260),
      makeCard(flowId, 'flow_group', 100, 120, outerId, 360, 220),
      makeCard(outerId, 'node_group', 100, 120, undefined, 360, 220),
    ]
    const edges: Edge[] = [
      { id: 'edge-1', source: childA, target: childB },
    ]

    const expanded = projectGroupedGraph(cards, edges, new Set())
    expect(expanded.nodes.map(node => node.id)).toEqual([outerId, flowId, childA, childB])
    expect(expanded.nodes[0]?.zIndex).toBe(-20)
    expect(expanded.nodes[1]?.zIndex).toBe(-10)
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
  })

  it('propagates group drag deltas to descendants and collects all final positions on drag end', () => {
    const groupId = newNodeId()
    const childA = newNodeId()
    const childB = newNodeId()

    const prevGroup = makeCard(groupId, 'flow_group', 76, 56)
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

  it('triggers runGroup, cancel, collapse and ungroup from FlowGroupNodeCard and NodeGroupNodeCard', async () => {
    const groupId = newNodeId()
    const nodeGroupId = newNodeId()
    const videoId = newNodeId()
    const textId = newNodeId()
    const flowGroup = makeCanvasNode(groupId, 'flow_group', '分镜流程组')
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
      <FlowGroupNodeCard
        id={groupId}
        node={flowGroup}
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
      <FlowGroupNodeCard
        id={groupId}
        node={flowGroup}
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
      <NodeGroupNodeCard
        id={nodeGroupId}
        node={nodeGroup}
        selected={false}
        urlFor={defaultMediaUrlFor}
        t={t}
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
  it('groups selected nodes via Remote groupNodes, collapses/expands, runs & cancels flow_group, and ungroups', async () => {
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
              signal.addEventListener('abort', () => resolve(), { once: true })
            })
          }
        })()
        return Object.assign(iterable, {
          send: () => {},
          dispose: () => {},
        })
      },
      edit: async () => ({ ok: true, value: seq + 1 }),
      onReset: () => () => {},
    }

    const groupNodesSpy = vi.fn(async (_cid, ids: readonly NodeId[], kind: 'flow_group' | 'node_group') => {
      const sv = Y.encodeStateVector(doc)
      doc.transact(() => {
        writeYjsNode(doc, makeCanvasNode(createdGroupId, kind, '流程组'), { x: 40, y: 100 })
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
            signal.addEventListener('abort', () => resolve(), { once: true })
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
      expect(container.querySelector(`[data-node-id="${nodeA}"]`)).toBeTruthy()
      expect(container.querySelector(`[data-node-id="${nodeB}"]`)).toBeTruthy()
    })

    // Select nodeA and shift-select nodeB to reveal the grouping selection toolbar.
    const rfNodeA = container.querySelector(`.react-flow__node[data-id="${nodeA}"]`) as HTMLElement
    const rfNodeB = container.querySelector(`.react-flow__node[data-id="${nodeB}"]`) as HTMLElement
    fireEvent.click(rfNodeA)
    fireEvent.keyDown(window, { key: 'Shift' })
    fireEvent.click(rfNodeB, { shiftKey: true })
    fireEvent.keyUp(window, { key: 'Shift' })

    const groupFlowBtn = await waitFor(() => {
      const btn = container.querySelector('[data-action="group-flow"]')
      expect(btn).toBeInstanceOf(HTMLButtonElement)
      return btn as HTMLButtonElement
    })
    fireEvent.click(groupFlowBtn)

    await waitFor(() => {
      expect(groupNodesSpy).toHaveBeenCalledWith(canvasId, [nodeA, nodeB], 'flow_group')
      expect(container.querySelector(`[data-group-id="${createdGroupId}"]`)).toBeTruthy()
    })

    // Trigger flow_group run from the group header.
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

    // Ungroup from the group header.
    const ungroupBtn = container.querySelector(`[data-group-id="${createdGroupId}"] [data-action="ungroup"]`) as HTMLButtonElement
    fireEvent.click(ungroupBtn)
    await waitFor(() => {
      expect(ungroupNodeSpy).toHaveBeenCalledWith(canvasId, createdGroupId)
      expect(container.querySelector(`[data-group-id="${createdGroupId}"]`)).toBeNull()
    })
  })
})
