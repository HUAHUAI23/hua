import { describe, expect, test } from 'bun:test'

import type { WorkflowFlowNode } from '../domain/flow-types'
import { resolveGroupAttachTargetForNode } from './group-attach-policy'

const section: WorkflowFlowNode = {
  data: { nodeId: 'section', nodeType: 'node_group', title: 'Section' },
  height: 500,
  id: 'section',
  position: { x: 0, y: 0 },
  type: 'node_group',
  width: 700,
}

describe('group attach policy', () => {
  test('shared assets can overlap a shot without joining it', () => {
    const shot: WorkflowFlowNode = { ...section, id: 'shot', type: 'flow_group',
      data: { nodeId: 'shot', nodeType: 'flow_group', title: 'Shot' } }
    const asset: WorkflowFlowNode = { id: 'asset', type: 'image_generation', position: { x: 50, y: 80 }, width: 200, height: 200,
      data: { nodeId: 'asset', nodeType: 'image_generation', title: 'Asset', aspectRatio: '1/1', assetVariant: true } }
    expect(resolveGroupAttachTargetForNode(asset, [shot, asset])).toBeUndefined()
    const assets: WorkflowFlowNode = { ...section, data: { ...section.data, nodeType: 'node_group', section: { kind: 'episode_assets', episodeId: 'ep' } } }
    expect(resolveGroupAttachTargetForNode(asset, [assets, asset])?.id).toBe(assets.id)
  })
  test('a shot video or shot group never joins the asset section; another video can', () => {
    const assets: WorkflowFlowNode = { ...section, data: { ...section.data, nodeType: 'node_group', section: { kind: 'episode_assets', episodeId: 'ep' } } }
    const shotVideo: WorkflowFlowNode = { id: 'video', type: 'video_generation', position: { x: 50, y: 80 }, width: 200, height: 200,
      data: { nodeId: 'video', nodeType: 'video_generation', title: 'Shot', aspectRatio: '16/9', shotVideo: true } }
    expect(resolveGroupAttachTargetForNode(shotVideo, [assets, shotVideo])).toBeUndefined()
    expect(resolveGroupAttachTargetForNode(shotVideo, [section, shotVideo])?.id).toBe(section.id)
    const loose: WorkflowFlowNode = { ...shotVideo, data: { ...shotVideo.data, nodeType: 'video_generation', aspectRatio: '16/9', shotVideo: false } }
    expect(resolveGroupAttachTargetForNode(loose, [assets, loose])?.id).toBe(assets.id)
    const shotGroup: WorkflowFlowNode = { id: 'group', type: 'flow_group', position: { x: 100, y: 100 }, width: 280, height: 180,
      data: { nodeId: 'group', nodeType: 'flow_group', title: 'Shot', shotGroup: true } }
    expect(resolveGroupAttachTargetForNode(shotGroup, [assets, shotGroup])).toBeUndefined()
  })
  test('moving a group inside its existing parent is a frame edit, not an attachment', () => {
    const flow: WorkflowFlowNode = {
      data: { nodeId: 'flow', nodeType: 'flow_group', title: 'Flow' },
      height: 180, id: 'flow', parentId: section.id,
      position: { x: 120, y: 120 }, type: 'flow_group', width: 280,
    }
    expect(resolveGroupAttachTargetForNode(flow, [section, flow])).toBeUndefined()
  })

  test('allows a flow group to enter a node group', () => {
    const flow: WorkflowFlowNode = {
      data: { nodeId: 'flow', nodeType: 'flow_group', title: 'Flow' },
      height: 180,
      id: 'flow',
      position: { x: 100, y: 100 },
      type: 'flow_group',
      width: 280,
    }
    expect(resolveGroupAttachTargetForNode(flow, [section, flow])?.id).toBe('section')
    expect(resolveGroupAttachTargetForNode(flow, [{ ...section, hidden: true }, flow])).toBeUndefined()
  })

  test('nested group and child moves retain their immediate parent instead of attaching to an ancestor', () => {
    const outer: WorkflowFlowNode = {
      ...section, width: 1200, height: 1000,
      data: { ...section.data, nodeType: 'node_group', section: { kind: 'episode_assets', episodeId: 'ep' } },
    }
    const inner: WorkflowFlowNode = {
      ...section, id: 'inner', parentId: 'section', position: { x: 50, y: 70 },
      data: { nodeId: 'inner', nodeType: 'node_group', title: 'Inner' },
    }
    const flow: WorkflowFlowNode = {
      id: 'flow', parentId: 'inner', position: { x: 50, y: 70 }, width: 400, height: 300,
      type: 'flow_group', data: { nodeId: 'flow', nodeType: 'flow_group', title: 'Flow' },
    }
    const child: WorkflowFlowNode = {
      id: 'child', parentId: 'flow', position: { x: 30, y: 60 }, width: 120, height: 80,
      type: 'text', data: { nodeId: 'child', nodeType: 'text', textPreview: '', title: 'Child' },
    }
    const nodes = [outer, inner, flow, child]
    expect(resolveGroupAttachTargetForNode(flow, nodes)).toBeUndefined()
    expect(resolveGroupAttachTargetForNode(child, nodes)).toBeUndefined()
  })

  test('does not nest one node group inside another', () => {
    const child: WorkflowFlowNode = {
      ...section,
      data: { nodeId: 'child', nodeType: 'node_group', title: 'Child' },
      id: 'child',
      position: { x: 100, y: 100 },
    }
    expect(resolveGroupAttachTargetForNode(child, [section, child])).toBeUndefined()
  })

  test('allows an ordinary node group to enter a production section while sections remain at the root', () => {
    const assets: WorkflowFlowNode = {
      ...section,
      data: { nodeId: 'section', nodeType: 'node_group', title: 'Assets', section: { episodeId: 'ep', kind: 'episode_assets' } },
    }
    const child: WorkflowFlowNode = {
      ...section,
      data: { nodeId: 'child', nodeType: 'node_group', title: 'Child' },
      id: 'child',
      position: { x: 100, y: 100 },
      width: 280,
      height: 180,
    }
    expect(resolveGroupAttachTargetForNode(child, [assets, child])?.id).toBe(assets.id)
    const otherSection: WorkflowFlowNode = {
      ...assets, id: 'other-section', width: 1400, height: 1000,
      data: { nodeId: 'other-section', nodeType: 'node_group', title: 'Shots', section: { episodeId: 'ep', kind: 'episode_shots' } },
    }
    expect(resolveGroupAttachTargetForNode(assets, [assets, otherSection])).toBeUndefined()
  })
})
