import { expect, test } from 'bun:test'
import type { WorkflowCanvasNode } from '../src/modules/canvas/canvas.schemas'
import { repairShotParents } from '../src/modules/canvas/shot-parent-invariant'

const section = (id: string, kind: 'episode_assets' | 'episode_shots'): WorkflowCanvasNode => ({ id, type: 'node_group', position: { x: 0, y: 0 }, width: 800, height: 600,
  data: { nodeType: 'node_group', title: id, config: { section: { kind, episodeId: 'ep' } } } })
const shotVideo = (id: string, parentId?: string): WorkflowCanvasNode => ({ id, type: 'video_generation', position: { x: 62, y: 444 }, ...(parentId ? { parentId, extent: 'parent' as const } : {}),
  data: { nodeType: 'video_generation', title: id, config: { origin: { kind: 'shot', documentId: 'doc', shotId: 'sh_1' } } } })

test('a shot video inside the asset section moves to the shot section; elsewhere it stays', () => {
  const nodes = [section('assets', 'episode_assets'), section('shots', 'episode_shots'), shotVideo('in-assets', 'assets'), shotVideo('free')]
  const repaired = repairShotParents(nodes)
  expect(repaired.repairedNodeIds).toEqual(['in-assets'])
  expect(repaired.nodes.find(node => node.id === 'in-assets')?.parentId).toBe('shots')
  expect(repaired.nodes.find(node => node.id === 'free')?.parentId).toBeUndefined()
  expect(repairShotParents(repaired.nodes).repairedNodeIds).toEqual([])
})

test('a missing shot section is created for the episode', () => {
  const repaired = repairShotParents([section('assets', 'episode_assets'), shotVideo('in-assets', 'assets')])
  const created = repaired.nodes.find(node => node.data.nodeType === 'node_group' && node.data.config.section?.kind === 'episode_shots')
  expect(created?.id).toBe('shot_section_ep')
  expect(repaired.nodes.find(node => node.id === 'in-assets')?.parentId).toBe('shot_section_ep')
  expect(repaired.nodes.indexOf(created!)).toBeLessThan(repaired.nodes.findIndex(node => node.id === 'in-assets'))
})
