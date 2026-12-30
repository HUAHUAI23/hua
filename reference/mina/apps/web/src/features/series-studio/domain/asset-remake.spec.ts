import { describe, expect, test } from 'bun:test'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'

import { isMediaSlotAllowedForNodeType } from '../../workflow-canvas/domain/media-slot-policy'
import { assetRemakeNode, nextRemakePosition, remakeInputs } from './asset-remake'

let counter = 0
const createId = (prefix: string): string => `${prefix}_${counter += 1}`

const recipe = {
  referenceMediaObjectIds: ['media_1', 'media_2'],
  taskDraft: {
    kind: 'image_generation' as const,
    model: 'dev-image',
    params: {},
    prompt: 'Three-view sheet.',
    provider: 'dev',
  },
}

describe('assetRemakeNode', () => {
  test('persists the selected view and population on a remake so it cannot masquerade as another reference', () => {
    const profile = { renderKey: 'blackboard', sourceRevision: 'source-v1', population: { mode: 'extras' as const }, tags: ['blackboard'] }
    const node = assetRemakeNode({ asset: { id: 'class', name: '教室', refKey: 'scene_class' }, createId,
      position: { x: 0, y: 0 }, recipe, variantId: 'class-base', profile })
    expect(node.data.nodeType === 'image_generation' && node.data.config.assetBinding?.profile).toEqual(profile)
  })
  test('carries the recipe draft and an asset binding for the completion path', () => {
    counter = 0
    const node = assetRemakeNode({
      asset: { id: 'asset_1', name: 'Xiao Hong', refKey: 'char_xiao-hong' },
      createId,
      position: { x: 10, y: 20 },
      recipe,
      variantId: 'variant_base',
    })
    expect(node.type).toBe('image_generation')
    expect(node.data.nodeType === 'image_generation' && node.data.config.assetBinding).toEqual({
      refKey: 'char_xiao-hong',
      storyAssetId: 'asset_1',
      request: { operation: 'create', resultPolicy: 'primary' },
      variantId: 'variant_base',
    })
    expect(node.data.nodeType === 'image_generation' && node.data.config.task?.prompt)
      .toBe('Three-view sheet.')
    expect(node.data.title).toBe('Xiao Hong')
    expect(node.position).toEqual({ x: 10, y: 20 })
  })

  test('preserves section parent semantics when planted in an assets section', () => {
    const node = assetRemakeNode({
      asset: { id: 'asset_1', name: 'Xiao Hong', refKey: 'char_xiao-hong' },
      createId,
      parentId: 'section_assets',
      position: { x: 152, y: 64 },
      recipe,
      variantId: 'variant_base',
    })
    expect(node.parentId).toBe('section_assets')
    expect(node.extent).toBe('parent')
  })

  test('maps reference media into ordered inputImages slot items', () => {
    counter = 0
    const node = assetRemakeNode({
      asset: { id: 'asset_1', name: 'Xiao Hong', refKey: 'char_xiao-hong' },
      createId,
      position: { x: 0, y: 0 },
      recipe,
      variantId: 'variant_base',
    })
    const items = node.data.nodeType === 'image_generation' ? node.data.mediaSlots?.inputImages ?? [] : []
    expect(items.map((item) => item.source.type === 'media_object' ? item.source.mediaObjectId : ''))
      .toEqual(['media_1', 'media_2'])
    expect(items.map((item) => item.order)).toEqual([0, 1])
  })

  test('uses a slot the image node actually accepts', () => {
    counter = 0
    const node = assetRemakeNode({
      asset: { id: 'asset_1', name: 'Xiao Hong', refKey: 'char_xiao-hong' },
      createId,
      position: { x: 0, y: 0 },
      recipe,
      variantId: 'variant_base',
    })
    const slots = node.data.nodeType === 'image_generation' ? node.data.mediaSlots ?? {} : {}
    // Every image model rejects `referenceImages`, so a continuity base
    // in the wrong slot is silently dropped instead of steering the render.
    for (const slot of Object.keys(slots)) {
      expect(isMediaSlotAllowedForNodeType('image_generation', slot as 'inputImages')).toBe(true)
    }
  })

  test('omits the slot entirely when the recipe has no references', () => {
    counter = 0
    const node = assetRemakeNode({
      asset: { id: 'asset_1', name: 'Solo', refKey: 'char_solo' },
      createId,
      position: { x: 0, y: 0 },
      recipe: { referenceMediaObjectIds: [], taskDraft: recipe.taskDraft },
      variantId: 'variant_base',
    })
    expect(node.data.nodeType === 'image_generation' ? node.data.mediaSlots : undefined).toEqual({})
  })
})

describe('nextRemakePosition', () => {
  const node = (id: string, x: number, y: number, width?: number): WorkflowCanvasNode => ({
    data: { config: {}, mediaSlots: {}, nodeType: 'image_generation', title: id },
    id,
    position: { x, y },
    type: 'image_generation',
    ...(width ? { width } : {}),
  })

  test('starts at the canvas origin when empty', () => {
    expect(nextRemakePosition([])).toEqual({ x: 120, y: 120 })
  })

  test('avoids the actual visual bounds of every top-level node', () => {
    expect(nextRemakePosition([node('a', 0, 200, 390), node('b', 500, 100, 200)]))
      .toEqual({ x: 1130, y: 120 })
  })

  test('ignores nodes nested in a group', () => {
    const child = { ...node('child', 5_000, 5_000, 390), extent: 'parent' as const, parentId: 'group_1' }
    expect(nextRemakePosition([node('a', 0, 0, 390), child])).toEqual({ x: 630, y: 120 })
  })

  test('lays a remake beside siblings inside its section', () => {
    expect(nextRemakePosition([
      { ...node('existing', 32, 64, 390), parentId: 'section_assets', extent: 'parent' },
    ], 'section_assets')).toEqual({ x: 662, y: 64 })
  })
  test('wraps repeated remakes below a row of portrait siblings', () => {
    const task = { kind: 'image_generation' as const, model: 'dev-image', provider: 'dev', params: { aspectRatio: '9:16' }, prompt: '' }
    const nodes = Array.from({ length: 4 }, (_, index) => ({
      ...node(`portrait-${index}`, 32 + index * 630, 64), parentId: 'assets', extent: 'parent' as const,
      data: { config: { task }, mediaSlots: {}, nodeType: 'image_generation' as const, title: 'Portrait' },
    }))
    const position = nextRemakePosition(nodes, 'assets', task)
    expect(position.x).toBe(32)
    expect(position.y).toBeGreaterThan(64 + 693)
  })
})

test('twenty successive remakes keep only the current base and the chosen references', () => {
  let saved = ['identity', 'coat', 'identity']
  for (let i = 0; i < 20; i++) {
    const result = remakeInputs(saved, 'base' + i)
    expect(result.inputs).toEqual(['base' + i, 'identity', 'coat'])
    saved = result.references
  }
  expect(remakeInputs(saved, 'identity').inputs).toEqual(['identity', 'coat'])
})
