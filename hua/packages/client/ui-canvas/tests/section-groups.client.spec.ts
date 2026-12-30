import { ScriptIdSchema, type CanvasNode, type CanvasSection } from '@hua/contracts'
import { collectGroupRunIds } from '@hua/canvas'
import { newNodeId, uuidv7, type NodeId } from '@hua/ids'
import { describe, expect, it, vi } from 'vitest'
import { createNodeRuntimeStore } from '../src/client/node-runtime.ts'
import { selectionRunTargets } from '../src/client/selection-run.tsx'
import {
  canConvertCanvasGroupMode,
  canParentCanvasGroup,
} from '../src/sections.ts'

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
  if (nodeType === 'node_group' || nodeType === 'node_group') {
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

describe('legacy canvas groups', () => {
  it('keeps subgroup mode conversion within nesting limits', () => {
    const section = makeSectionNode(newNodeId(), '本集分镜视频', SHOTS_SECTION)
    const ordinaryOuter = makeNode(newNodeId(), 'node_group', '普通外层组')
    const flowInSection = makeNode(newNodeId(), 'node_group', '分区流程组', section.id)
    const manualInSection = makeNode(newNodeId(), 'node_group', '分区普通组', section.id)
    const flowInOrdinary = makeNode(newNodeId(), 'node_group', '嵌套流程组', ordinaryOuter.id)
    const shot1 = makeNode(newNodeId(), 'video_generation', '镜 1', flowInSection.id)
    const shot2 = makeNode(newNodeId(), 'video_generation', '镜 2', manualInSection.id)
    const shot3 = makeNode(newNodeId(), 'video_generation', '镜 3', flowInOrdinary.id)
    const all = [section, ordinaryOuter, flowInSection, manualInSection, flowInOrdinary, shot1, shot2, shot3]

    expect(canParentCanvasGroup('node_group', 'node_group', true)).toBe(true)
    expect(canParentCanvasGroup('node_group', 'node_group', true)).toBe(true)
    expect(canParentCanvasGroup('node_group', 'node_group', false)).toBe(true)
    expect(canParentCanvasGroup('node_group', 'node_group', false)).toBe(false)

    // Sub-groups inside a managed section can convert freely in both directions.
    expect(canConvertCanvasGroupMode(all, flowInSection.id, 'node_group')).toBe(true)
    expect(canConvertCanvasGroupMode(all, manualInSection.id, 'node_group')).toBe(true)
    // A group containing other groups cannot become a flow.
    expect(canConvertCanvasGroupMode(all, section.id, 'node_group')).toBe(false)
    expect(canConvertCanvasGroupMode(all, flowInOrdinary.id, 'node_group')).toBe(true)
  })

  it('compiles a selected section into one target covering every nested generator', () => {
    const section = makeSectionNode(newNodeId(), '本集资产', ASSETS_SECTION)
    const flow = makeNode(newNodeId(), 'node_group', '场景组', section.id)
    const scene = makeNode(newNodeId(), 'image_generation', '场景图', flow.id)
    const lead = makeNode(newNodeId(), 'image_generation', '主角图', section.id)
    const clip = makeNode(newNodeId(), 'video_generation', '视频', section.id)
    const free = makeNode(newNodeId(), 'image_generation', '分区外的图')
    const empty = makeSectionNode(newNodeId(), '空分区', SHOTS_SECTION)
    const nodes = [section, flow, scene, lead, clip, free, empty]

    expect(collectGroupRunIds(nodes, section.id)).toEqual([scene.id, lead.id, clip.id])
    expect(collectGroupRunIds(nodes, flow.id)).toEqual([])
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

})
