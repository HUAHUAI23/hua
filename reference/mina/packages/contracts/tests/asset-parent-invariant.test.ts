import { expect, test } from 'bun:test'
import type { WorkflowCanvasNode } from '../src/modules/canvas/canvas.schemas'
import { repairAssetParents } from '../src/modules/canvas/asset-parent-invariant'

const section = (id: string, kind: 'episode_assets' | 'episode_shots'): WorkflowCanvasNode => ({ id, type: 'node_group', position: { x: 0, y: 0 }, width: 1600, height: 900,
  data: { nodeType: 'node_group', title: id, config: { section: { kind, episodeId: 'ep' } } } })
const flowGroup = (id: string, parentId: string, shot = false): WorkflowCanvasNode => ({ id, type: 'flow_group', position: { x: 40, y: 80 }, parentId, extent: 'parent',
  data: { nodeType: 'flow_group', title: id, config: shot ? { origin: { kind: 'shot', documentId: 'doc', shotId: 'sh_1' } } : { assetIds: ['char-1'] } } })
const assetImage = (id: string, parentId: string, position = { x: 24, y: 64 }): WorkflowCanvasNode => ({ id, type: 'image_generation', position, parentId, extent: 'parent',
  data: { nodeType: 'image_generation', title: id, config: { planItemRef: { identityKey: `asset_variant:${id}`, planId: 'plan', storyAssetId: 'char-1' } } } })

test('asset images inside an asset flow group of the asset section stay where they are', () => {
  const nodes = [section('assets', 'episode_assets'), flowGroup('asset_flow_char-1', 'assets'),
    assetImage('base', 'asset_flow_char-1'), assetImage('wet', 'asset_flow_char-1', { x: 420, y: 64 }), assetImage('alone', 'assets')]
  const repaired = repairAssetParents(nodes)
  expect(repaired.repairedNodeIds).toEqual([])
  expect(repaired.nodes).toEqual(nodes)
})

test('an asset image in a shot group still moves back to the asset section', () => {
  const nodes = [section('assets', 'episode_assets'), section('shots', 'episode_shots'), flowGroup('shot-1', 'shots', true), assetImage('stray', 'shot-1')]
  const repaired = repairAssetParents(nodes)
  expect(repaired.repairedNodeIds).toEqual(['stray'])
  expect(repaired.nodes.find(node => node.id === 'stray')?.parentId).toBe('assets')
})

test('an asset flow group placed in the shot section does not make its images valid', () => {
  const nodes = [section('assets', 'episode_assets'), section('shots', 'episode_shots'), flowGroup('misplaced', 'shots'), assetImage('stray', 'misplaced')]
  expect(repairAssetParents(nodes).repairedNodeIds).toEqual(['stray'])
})
