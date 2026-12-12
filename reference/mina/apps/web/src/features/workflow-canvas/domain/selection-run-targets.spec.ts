import { describe, expect, test } from 'bun:test'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'

import { compileSelectionRunTargets } from './selection-run-targets'

const imageNode = (id: string, parentId?: string, dependencyId?: string): WorkflowCanvasNode => ({
  id,
  type: 'image_generation',
  position: { x: 0, y: 0 },
  ...(parentId ? { extent: 'parent' as const, parentId } : {}),
  data: {
    nodeType: 'image_generation',
    title: id,
    config: {},
    mediaSlots: dependencyId
      ? {
          inputImages: [{
            id: `slot_${id}`,
            order: 0,
            required: true,
            slot: 'inputImages',
            source: { type: 'node_output', nodeId: dependencyId, resolve: 'current_media' },
          }],
        }
      : {},
  },
})

const groupNode = (id: string, type: 'flow_group' | 'node_group'): WorkflowCanvasNode => ({
  id,
  type,
  position: { x: 0, y: 0 },
  data: { nodeType: type, title: id, config: {} },
})

describe('compileSelectionRunTargets', () => {
  test('keeps a selected flow group and removes its selected children', () => {
    const nodes = [groupNode('flow', 'flow_group'), imageNode('a', 'flow'), imageNode('b', 'flow', 'a')]
    expect(compileSelectionRunTargets(nodes, ['flow', 'a', 'b'])).toEqual(['flow'])
  })

  test('keeps only the furthest selected downstream target in one flow group', () => {
    const nodes = [groupNode('flow', 'flow_group'), imageNode('a', 'flow'), imageNode('b', 'flow', 'a')]
    expect(compileSelectionRunTargets(nodes, ['a', 'b'])).toEqual(['b'])
  })

  test('expands a node group and ignores local/text nodes', () => {
    const nodes: WorkflowCanvasNode[] = [
      groupNode('group', 'node_group'),
      imageNode('a', 'group'),
      {
        id: 'upload',
        type: 'local_upload',
        position: { x: 0, y: 0 },
        parentId: 'group',
        extent: 'parent',
        data: { nodeType: 'local_upload', title: 'Upload', config: { kind: 'image', mediaObjectId: 'media_1' } },
      },
    ]
    expect(compileSelectionRunTargets(nodes, ['group', 'upload'])).toEqual(['a'])
  })

  test('compiles mixed structural groups without duplicating covered children', () => {
    const nodes = [
      groupNode('flow', 'flow_group'),
      imageNode('flow-a', 'flow'),
      imageNode('flow-b', 'flow', 'flow-a'),
      groupNode('visual', 'node_group'),
      imageNode('visual-a', 'visual'),
    ]

    expect(compileSelectionRunTargets(
      nodes,
      ['flow', 'flow-a', 'flow-b', 'visual', 'visual-a'],
    )).toEqual(['flow', 'visual-a'])
  })

})

test('whole asset section runs once rather than scheduling shared upstream images in multiple runs', () => {
  const section = groupNode('assets', 'node_group')
  if (section.data.nodeType !== 'node_group') throw new Error('Expected section')
  section.data.config.section = { episodeId: 'episode', kind: 'episode_assets' }
  const first = { ...groupNode('hero', 'flow_group'), parentId: 'assets' }
  const second = { ...groupNode('classroom', 'flow_group'), parentId: 'assets' }
  expect(compileSelectionRunTargets([section, first, second, imageNode('base', 'hero'), imageNode('scene', 'classroom', 'base')], ['assets']))
    .toEqual(['assets'])
})
