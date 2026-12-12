import { describe, expect, test } from 'bun:test'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'

import {
  collectSectionMemberIds,
  findRedundantSectionGroupIds,
  findSectionGroup,
  sectionTitle,
} from './canvas-sections'

const nodes: WorkflowCanvasNode[] = [
  {
    data: { config: { section: { episodeId: 'ep_1', kind: 'episode_shots' } }, nodeType: 'node_group', title: 'Shots' },
    id: 'section',
    position: { x: 0, y: 0 },
    type: 'node_group',
  },
  {
    data: { config: {}, nodeType: 'flow_group', title: 'Shot 1' },
    extent: 'parent',
    id: 'flow',
    parentId: 'section',
    position: { x: 20, y: 20 },
    type: 'flow_group',
  },
  {
    data: { config: { text: '' }, nodeType: 'text', title: 'Prompt' },
    extent: 'parent',
    id: 'leaf',
    parentId: 'flow',
    position: { x: 20, y: 20 },
    type: 'text',
  },
]

describe('canvas sections', () => {
  test('finds a section by stable episode identity and collects all descendants', () => {
    expect(findSectionGroup(nodes, { episodeId: 'ep_1', kind: 'episode_shots' })?.id).toBe('section')
    expect(collectSectionMemberIds(nodes, 'section')).toEqual(['section', 'flow', 'leaf'])
  })

  test('prefers the populated group when a stale client planted a second one', () => {
    const section = { episodeId: 'ep_1', kind: 'episode_shots' } as const
    const empty: WorkflowCanvasNode = {
      data: { config: { section }, nodeType: 'node_group', title: 'Shots' },
      id: 'section_empty',
      position: { x: 0, y: 0 },
      type: 'node_group',
    }
    // The duplicate comes first in node order, so order alone would pick it.
    const withDuplicate = [empty, ...nodes]
    expect(findSectionGroup(withDuplicate, section)?.id).toBe('section')
    expect(findRedundantSectionGroupIds(withDuplicate, section)).toEqual(['section_empty'])
  })

  test('never reports a duplicate that holds nodes as redundant', () => {
    const section = { episodeId: 'ep_1', kind: 'episode_shots' } as const
    const other: WorkflowCanvasNode = {
      data: { config: { section }, nodeType: 'node_group', title: 'Shots' },
      id: 'section_other',
      position: { x: 0, y: 0 },
      type: 'node_group',
    }
    const child: WorkflowCanvasNode = {
      data: { config: { text: '' }, nodeType: 'text', title: 'Kept' },
      extent: 'parent',
      id: 'other_leaf',
      parentId: 'section_other',
      position: { x: 0, y: 0 },
      type: 'text',
    }
    expect(findRedundantSectionGroupIds([...nodes, other, child], section)).toEqual([])
  })

  test('uses the provided localized title', () => {
    expect(sectionTitle({ episodeId: 'ep_1', kind: 'episode_assets' }, { assets: 'Assets', shots: 'Shots' })).toBe('Assets')
  })
})
