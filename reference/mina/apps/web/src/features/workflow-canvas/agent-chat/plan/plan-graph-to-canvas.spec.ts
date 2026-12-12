import { describe, expect, test } from 'bun:test'
import type { PlanItem } from '@mina/contracts/modules/agent/plan-graph'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'

import { planItemsToCanvasInsert } from './plan-graph-to-canvas'
import { getWorkflowNodeSize } from '../../domain/canvas-node-geometry'
import { collectWorkflowCanvasGraphViolations } from '../../domain/canvas-graph-validation'

const taskDraft = (kind: 'image_generation' | 'video_generation') => ({
  kind,
  model: kind === 'image_generation' ? 'dev-image' : 'dev-video',
  params: kind === 'video_generation' ? { generateAudio: true } : {},
  prompt: 'Prompt text.',
  provider: 'dev',
})

const report = { adjustments: [], blockedRefs: [], issues: [] }

const groupedItem = (): PlanItem => ({
  edges: [{ fromNodeKey: 'shot-1-image', toNodeKey: 'shot-1-video' }],
  group: { containerType: 'flow_group', note: 'Manual note.', title: '1-Hook' },
  key: 'shot-1',
  nodes: [
    {
      key: 'shot-1-image',
      mediaSlots: [],
      nodeType: 'image_generation',
      prompt: 'Image prompt.',
      promptMentions: [],
      taskDraft: taskDraft('image_generation'),
      title: 'Shot 1 image',
    },
    {
      key: 'shot-1-video',
      mediaSlots: [
        {
          key: 'slot-image-generated',
          label: 'Shot 1',
          order: 0,
          required: true,
          slot: 'firstFrame',
          source: { nodeKey: 'shot-1-image', type: 'plan_node_output' },
        },
        {
          key: 'slot-image-1',
          label: 'Reference',
          order: 1,
          required: true,
          slot: 'referenceImages',
          source: { mediaObjectId: 'media_ref_1', type: 'media_object' },
        },
        {
          key: 'slot-image-2',
          label: 'Missing character',
          order: 2,
          required: true,
          slot: 'referenceImages',
          source: { expectedKind: 'image', label: '阿明', type: 'placeholder' },
        },
      ],
      nodeType: 'video_generation',
      prompt: 'Video prompt.',
      promptMentions: [],
      taskDraft: taskDraft('video_generation'),
      title: 'Shot 1',
    },
  ],
  report,
  status: 'blocked',
  title: '1-Hook',
})

const failedItem = (): PlanItem => ({
  edges: [],
  key: 'shot-2',
  nodes: [],
  report,
  status: 'failed',
  title: 'Shot 2',
})

const shotItem = (shotNumber: number, shotId: string): PlanItem => ({
  edges: [],
  group: {
    containerType: 'flow_group',
    title: `${shotNumber}-Shot`,
  },
  identity: { kind: 'shot', documentId: 'doc_1', shotId },
  key: `shot-${shotNumber}`,
  nodes: [
    {
      key: `shot-${shotNumber}-image`,
      mediaSlots: [],
      nodeType: 'image_generation',
      prompt: 'Image prompt.',
      promptMentions: [],
      taskDraft: taskDraft('image_generation'),
      title: `Shot ${shotNumber} image`,
    },
    {
      key: `shot-${shotNumber}-video`,
      mediaSlots: [],
      nodeType: 'video_generation',
      prompt: 'Video prompt.',
      promptMentions: [],
      taskDraft: taskDraft('video_generation'),
      title: `Shot ${shotNumber}`,
    },
  ],
  report,
  status: 'planned',
  title: `${shotNumber}-Shot`,
})

const assetItem = (index: number): PlanItem => ({
  edges: [],
  key: `asset-${index}`,
  nodes: [
    {
      key: `asset-${index}-image`,
      mediaSlots: [],
      nodeType: 'image_generation',
      prompt: 'Image prompt.',
      promptMentions: [],
      taskDraft: taskDraft('image_generation'),
      title: `Asset ${index}`,
    },
  ],
  report,
  status: 'planned',
  title: `Asset ${index}`,
})

describe('planItemsToCanvasInsert', () => {
  test('places inserted plan items inside a section using relative coordinates', () => {
    const section: WorkflowCanvasNode = {
      data: {
        config: { section: { episodeId: 'ep_section', kind: 'episode_shots' } },
        nodeType: 'node_group',
        title: 'Shots',
      },
      height: 300,
      id: 'section_shots',
      position: { x: 100, y: 200 },
      type: 'node_group',
      width: 520,
    }
    const conversion = planItemsToCanvasInsert([shotItem(1, 'sh_a1b2')], [section], {
      sectionNodeId: section.id,
    })
    const group = conversion.nodes.find((node) => node.data.nodeType === 'flow_group')
    expect(group?.parentId).toBe(section.id)
    expect(group?.extent).toBe('parent')
    expect(group?.position.x).toBeGreaterThanOrEqual(0)
    expect(group?.position.y).toBeGreaterThanOrEqual(0)
    const groupIndex = conversion.nodes.findIndex((node) => node.id === group?.id)
    const childIndex = conversion.nodes.findIndex((node) => node.parentId === group?.id)
    expect(groupIndex).toBeGreaterThanOrEqual(0)
    expect(childIndex).toBeGreaterThan(groupIndex)
  })

  test('wraps section items into rows instead of one unreadable column', () => {
    const section: WorkflowCanvasNode = {
      data: {
        config: { section: { episodeId: 'ep_wrap', kind: 'episode_assets' } },
        nodeType: 'node_group',
        title: 'Assets',
      },
      id: 'section_wrap',
      position: { x: 0, y: 0 },
      type: 'node_group',
    }
    const items = Array.from({ length: 6 }, (_, index) => assetItem(index))
    const conversion = planItemsToCanvasInsert(items, [section], { sectionNodeId: section.id })
    const placed = conversion.nodes.filter((node) => node.parentId === section.id)
    expect(placed).toHaveLength(6)
    const rows = new Set(placed.map((node) => node.position.y))
    expect(rows.size).toBeGreaterThan(1)
    // Every row starts back at the section's left padding.
    const left = Math.min(...placed.map((node) => node.position.x))
    for (const y of rows) {
      expect(placed.some((node) => node.position.y === y && node.position.x === left)).toBe(true)
    }
    const height = Math.max(...placed.map((node) => node.position.y)) - Math.min(...placed.map((node) => node.position.y))
    const width = Math.max(...placed.map((node) => node.position.x)) - left
    expect(width).toBeGreaterThan(0)
    expect(height).toBeLessThan(6 * 388)
  })

  test('appends a later batch below what the section already holds', () => {
    const section: WorkflowCanvasNode = {
      data: {
        config: { section: { episodeId: 'ep_append', kind: 'episode_assets' } },
        nodeType: 'node_group',
        title: 'Assets',
      },
      id: 'section_append',
      position: { x: 0, y: 0 },
      type: 'node_group',
    }
    const existing: WorkflowCanvasNode = {
      data: { config: {}, mediaSlots: {}, nodeType: 'image_generation', title: 'Existing' },
      extent: 'parent',
      height: 292,
      id: 'existing_asset',
      parentId: section.id,
      position: { x: 32, y: 64 },
      type: 'image_generation',
      width: 390,
    }
    const conversion = planItemsToCanvasInsert([assetItem(9)], [section, existing], {
      sectionNodeId: section.id,
    })
    const inserted = conversion.nodes.find((node) => node.parentId === section.id)
    expect(inserted?.position.x).toBe(existing.position.x)
    expect(inserted?.position.y).toBeGreaterThan(existing.position.y + 292)
  })

  test('derives stable graph identities from the plan projection id', () => {
    const section: WorkflowCanvasNode = {
      data: {
        config: { section: { episodeId: 'ep_stable', kind: 'episode_shots' } },
        nodeType: 'node_group',
        title: 'Shots',
      },
      id: 'section_stable',
      position: { x: 0, y: 0 },
      type: 'node_group',
    }
    const options = { projectionId: 'plan_stable', sectionNodeId: section.id }
    // Without a domain identity, ids follow the projection; identities are covered below.
    const { identity: _identity, ...anonymous } = shotItem(1, 'sh_a1b2')
    const first = planItemsToCanvasInsert([anonymous], [section], options)
    const second = planItemsToCanvasInsert([anonymous], [section], options)
    const other = planItemsToCanvasInsert(
      [anonymous],
      [section],
      { ...options, projectionId: 'plan_other' },
    )

    expect(second.nodes.map((node) => node.id)).toEqual(first.nodes.map((node) => node.id))
    expect(second.edges.map((edge) => edge.id)).toEqual(first.edges.map((edge) => edge.id))
    expect(other.nodes.map((node) => node.id)).not.toEqual(first.nodes.map((node) => node.id))
  })

  test('derives the same node ids from domain identity across plan runs', () => {
    const item: PlanItem = {
      ...shotItem(1, 'sh_a1b2'),
      identity: { documentId: 'doc_1', kind: 'shot', shotId: 'sh_a1b2' },
    }
    const first = planItemsToCanvasInsert([item], [], { projectionId: 'plan_first' })
    const second = planItemsToCanvasInsert([item], [], { projectionId: 'plan_second' })

    expect(second.nodes.map((node) => node.id)).toEqual(first.nodes.map((node) => node.id))
    const firstMedia = first.nodes.find((node) => node.data.nodeType === 'video_generation')
    const secondMedia = second.nodes.find((node) => node.data.nodeType === 'video_generation')
    expect(firstMedia?.data.nodeType).toBe('video_generation')
    expect(secondMedia?.data.nodeType).toBe('video_generation')
    if (firstMedia?.data.nodeType === 'video_generation' && secondMedia?.data.nodeType === 'video_generation') {
      expect(firstMedia.data.config.planItemRef?.planId).toBe('plan_first')
      expect(secondMedia.data.config.planItemRef?.planId).toBe('plan_second')
      expect(secondMedia.data.config.planItemRef?.identityKey).toBe('shot:doc_1:sh_a1b2')
    }
  })

  test('domain identity stays stable when display item and plan-node keys change', () => {
    const firstItem: PlanItem = {
      ...shotItem(1, 'sh_a1b2'),
      identity: { documentId: 'doc_1', kind: 'shot', shotId: 'sh_a1b2' },
    }
    const secondItem: PlanItem = {
      ...firstItem,
      key: 'renumbered-shot-9',
      nodes: firstItem.nodes.map((node) => ({ ...node, key: `renamed-${node.key}` })),
    }
    const first = planItemsToCanvasInsert([firstItem], [], { projectionId: 'plan_first' })
    const second = planItemsToCanvasInsert([secondItem], [], { projectionId: 'plan_second' })
    expect(second.nodes.map((node) => node.id)).toEqual(first.nodes.map((node) => node.id))
  })

  test('stamps shot bindings onto groups and video nodes and lays shots out as a strip', () => {
    const conversion = planItemsToCanvasInsert(
      [shotItem(1, 'sh_a1b2'), shotItem(2, 'sh_c3d4')],
      [],
    )
    const groups = conversion.nodes.filter((node) => node.data.nodeType === 'flow_group')
    expect(groups).toHaveLength(2)
    expect(groups.map((node) => node.data.nodeType === 'flow_group' ? node.data.config.origin?.shotId : undefined))
      .toEqual(['sh_a1b2', 'sh_c3d4'])

    const videos = conversion.nodes.filter((node) => node.data.nodeType === 'video_generation')
    expect(videos.map((node) => node.data.nodeType === 'video_generation' ? node.data.config.origin?.shotId : undefined))
      .toEqual(['sh_a1b2', 'sh_c3d4'])
    expect(conversion.report.shotBindings).toEqual([
      { ref: { documentId: 'doc_1', shotId: 'sh_a1b2' }, binding: { video: videos[0]!.id, group: groups[0]!.id } },
      { ref: { documentId: 'doc_1', shotId: 'sh_c3d4' }, binding: { video: videos[1]!.id, group: groups[1]!.id } },
    ])

    // Film-strip layout: same row, advancing x in shot order.
    expect(groups[0]?.position.y).toBe(groups[1]?.position.y)
    expect((groups[1]?.position.x ?? 0)).toBeGreaterThan(groups[0]?.position.x ?? 0)
  })

  test('a shot that is already bound lands on its bound video and group instead of planting new ones', () => {
    const existing = planItemsToCanvasInsert([shotItem(1, 'sh_a1b2')], [])
    const video = existing.nodes.find((node) => node.data.nodeType === 'video_generation')!
    const group = existing.nodes.find((node) => node.data.nodeType === 'flow_group')!
    const again = planItemsToCanvasInsert([shotItem(1, 'sh_a1b2')], existing.nodes, {
      projectionId: 'plan_next',
      shotBindings: { 'doc_1:sh_a1b2': { video: video.id, group: group.id } },
    })
    expect(again.report.shotBindings).toEqual([{ ref: { documentId: 'doc_1', shotId: 'sh_a1b2' }, binding: { video: video.id, group: group.id } }])
    expect(again.nodes.filter((node) => node.data.nodeType === 'video_generation').map((node) => node.id)).toEqual([video.id])
  })

  test('portrait plan nodes fit their group and later rows clear the actual group height', () => {
    const items = Array.from({ length: 5 }, (_, index) => {
      const item = groupedItem()
      return { ...item, key: `portrait-${index}`, nodes: item.nodes.map((node) => node.nodeType === 'text' ? node : ({
        ...node, taskDraft: { ...node.taskDraft, params: { ...node.taskDraft.params, aspectRatio: '9:16' } },
      })) }
    })
    const conversion = planItemsToCanvasInsert(items, [])
    const groups = conversion.nodes.filter((node) => node.type === 'flow_group')
    for (const group of groups) {
      for (const child of conversion.nodes.filter((node) => node.parentId === group.id)) {
        expect(child.position.y + getWorkflowNodeSize(child).height).toBeLessThan(group.height!)
      }
    }
    expect(groups[2]!.position.y).toBeGreaterThan(groups[0]!.position.y + groups[0]!.height!)
    expect(groups[4]!.position.y).toBeGreaterThan(groups[2]!.position.y + groups[2]!.height!)
  })

  test('free canvas items share wrapped rows regardless of shot bindings', () => {
    const conversion = planItemsToCanvasInsert([groupedItem(), groupedItem()].map((item, index) => ({
      ...item,
      key: `item-${index}`,
    })), [])
    const groups = conversion.nodes.filter((node) => node.data.nodeType === 'flow_group')
    expect(groups[0]?.position.y).toBe(groups[1]?.position.y)
    expect((groups[1]?.position.x ?? 0)).toBeGreaterThan((groups[0]?.position.x ?? 0) + (groups[0]?.width ?? 0))
  })

  test('converts a grouped item into flow group, children, slots, and edges', () => {
    const result = planItemsToCanvasInsert([groupedItem(), failedItem()], [])

    expect(result.nodes).toHaveLength(3)
    const [group, imageNode, videoNode] = result.nodes
    expect(group?.type).toBe('flow_group')
    expect(group?.data.title).toBe('1-Hook')
    expect(imageNode?.type).toBe('image_generation')
    expect(videoNode?.type).toBe('video_generation')
    expect(imageNode?.parentId).toBe(group?.id ?? '')
    expect(videoNode?.parentId).toBe(group?.id ?? '')
    expect(imageNode?.extent).toBe('parent')

    if (videoNode?.data.nodeType !== 'video_generation') {
      throw new Error('expected video node data')
    }
    const firstFrameItems = videoNode.data.mediaSlots?.firstFrame ?? []
    const referenceItems = videoNode.data.mediaSlots?.referenceImages ?? []
    expect(videoNode.data.config.task?.params.generateAudio).toBe(true)
    expect(firstFrameItems).toHaveLength(1)
    const firstFrameSource = firstFrameItems[0]?.source
    if (firstFrameSource?.type !== 'node_output' || firstFrameSource.resolve !== 'run_output') {
      throw new Error('expected run_output node source')
    }
    expect(firstFrameSource.nodeId).toBe(imageNode?.id ?? '')
    expect(referenceItems).toHaveLength(1)
    expect(referenceItems[0]?.source).toEqual({
      mediaObjectId: 'media_ref_1',
      type: 'media_object',
    })

    expect(result.edges).toHaveLength(1)
    expect(result.edges[0]?.source).toBe(imageNode?.id ?? '')
    expect(result.edges[0]?.target).toBe(videoNode?.id ?? '')
    expect(result.edges[0]?.type).toBe('media')
    expect(result.edges[0]?.data.connection?.targetSlotItemId).toBe(firstFrameItems[0]?.id ?? '')

    expect(result.report.skippedPlaceholders).toEqual([{ itemKey: 'shot-1', label: '阿明' }])
    expect(result.report.skippedItems).toEqual([{ itemKey: 'shot-2', reason: 'failed_item' }])
    expect(result.report.insertedItemKeys).toEqual(['shot-1'])
  })

  test('places standalone items to the right of existing content without a group', () => {
    const existing: WorkflowCanvasNode[] = [{
      data: { config: { task: taskDraft('video_generation') }, mediaSlots: {}, nodeType: 'video_generation', title: 'Existing' },
      id: 'node_existing',
      position: { x: 100, y: 100 },
      type: 'video_generation',
      width: 390,
    }]
    const item: PlanItem = {
      edges: [],
      key: 'single',
      nodes: [{
        key: 'single-video',
        mediaSlots: [],
        nodeType: 'video_generation',
        prompt: 'Video prompt.',
        promptMentions: [],
        taskDraft: taskDraft('video_generation'),
        title: 'Single shot',
      }],
      report,
      status: 'planned',
      title: 'Single shot',
    }

    const result = planItemsToCanvasInsert([item], existing)

    expect(result.nodes).toHaveLength(1)
    const node = result.nodes[0]
    expect(node?.type).toBe('video_generation')
    expect(node?.parentId).toBeUndefined()
    expect(node?.position.x ?? 0).toBeGreaterThan(100 + 390)
    expect(result.edges).toHaveLength(0)
  })

  test('converts chained asset image nodes into a flow group and media edge', () => {
    const item: PlanItem = {
      edges: [{ fromNodeKey: 'asset-char_alian-identity_anchor', toNodeKey: 'asset-char_alian-rain_state' }],
      group: { containerType: 'flow_group', title: '阿莲' },
      key: 'asset-char_alian',
      nodes: [
        {
          assetBinding: {
            isPrimary: true,
            refKey: 'char_alian',
            storyAssetId: 'asset_alian',
            variantId: 'variant_alian_base',
          },
          key: 'asset-char_alian-identity_anchor',
          mediaSlots: [],
          nodeType: 'image_generation',
          prompt: '三视图',
          promptMentions: [],
          taskDraft: taskDraft('image_generation'),
          title: '三视图',
        },
        {
          assetBinding: {
            isPrimary: false,
            refKey: 'char_alian',
            storyAssetId: 'asset_alian',
            variantId: 'variant_alian_rain',
          },
          key: 'asset-char_alian-rain_state',
          mediaSlots: [{
            key: 'slot-image-previous-output',
            label: '阿莲',
            order: 0,
            required: true,
            slot: 'inputImages',
            source: { nodeKey: 'asset-char_alian-identity_anchor', type: 'plan_node_output' },
          }],
          nodeType: 'image_generation',
          prompt: '夜雨状态',
          promptMentions: [],
          taskDraft: taskDraft('image_generation'),
          title: '夜雨',
        },
      ],
      report,
      status: 'planned',
      title: '阿莲',
    }

    const result = planItemsToCanvasInsert([item], [])

    expect(result.nodes).toHaveLength(3)
    const [group, anchorNode, variantNode] = result.nodes
    expect(group?.type).toBe('flow_group')
    expect(group?.data.title).toBe('阿莲')
    expect(anchorNode?.parentId).toBe(group?.id ?? '')
    expect(variantNode?.parentId).toBe(group?.id ?? '')
    if (anchorNode?.data.nodeType !== 'image_generation' || variantNode?.data.nodeType !== 'image_generation') {
      throw new Error('expected image node data')
    }
    expect(anchorNode.data.config.assetBinding?.isPrimary).toBe(true)
    expect(variantNode.data.config.assetBinding?.isPrimary).toBe(false)
    const inputItems = variantNode.data.mediaSlots?.inputImages ?? []
    expect(inputItems).toHaveLength(1)
    const source = inputItems[0]?.source
    if (source?.type !== 'node_output') {
      throw new Error('expected node output source')
    }
    expect(source.nodeId).toBe(anchorNode.id)
    expect(source.resolve).toBe('run_output')
    expect(result.edges).toHaveLength(1)
    expect(result.edges[0]?.source).toBe(anchorNode.id)
    expect(result.edges[0]?.target).toBe(variantNode.id)
    expect(result.edges[0]?.data.connection?.targetSlot).toBe('inputImages')
  })

  for (const sourceLast of [false, true]) test(`resolves an inherited image dependency across plan items (source last: ${sourceLast})`, () => {
    const base = assetItem(1)
    const state: PlanItem = {
      edges: [{ fromNodeKey: 'asset-1-image', toNodeKey: 'asset-2-image' }],
      key: 'asset-2',
      nodes: [{
        key: 'asset-2-image',
        mediaSlots: [{
          key: 'slot-image-previous-output',
          label: '容黛',
          order: 0,
          required: true,
          slot: 'inputImages',
          source: { nodeKey: 'asset-1-image', type: 'plan_node_output' },
        }],
        nodeType: 'image_generation',
        prompt: '现代状态',
        promptMentions: [],
        taskDraft: taskDraft('image_generation'),
        title: '现代便装',
      }],
      report,
      status: 'planned',
      title: '容黛 · 现代便装',
    }

    const result = planItemsToCanvasInsert(sourceLast ? [state, base] : [base, state], [])
    const sourceNode = result.nodes.find((node) => node.data.title === 'Asset 1')
    const targetNode = result.nodes.find((node) => node.data.title === '现代便装')
    if (targetNode?.data.nodeType !== 'image_generation') throw new Error('expected image node')

    const source = targetNode.data.mediaSlots?.inputImages?.[0]?.source
    expect(source?.type).toBe('node_output')
    expect(source && 'nodeId' in source ? source.nodeId : undefined).toBe(sourceNode?.id)
    expect(source && 'resolve' in source ? source.resolve : undefined).toBe('current_media')
    const edge = result.edges.find((candidate) => candidate.target === targetNode.id)
    expect(edge?.source).toBe(sourceNode?.id)
    expect(edge?.type).toBe('media')
    expect(collectWorkflowCanvasGraphViolations(result.nodes, result.edges)).toEqual([])
  })
})

describe('shared storyboard image dependencies', () => {
  test('a compiled group reads an outside reference as current media while retaining internal run dependencies', () => {
    const external = planItemsToCanvasInsert([assetItem(1)], [], { projectionId: 'asset-plan' }).nodes[0]!
    const item = groupedItem()
    item.nodes.find(node => node.nodeType === 'image_generation')!.mediaSlots = [{
      key: 'outside-reference', order: 0, required: true, slot: 'inputImages',
      source: { type: 'canvas_node_output', nodeId: external.id },
    }]
    const result = planItemsToCanvasInsert([item], [external], { projectionId: 'shot-plan' })
    const image = result.nodes.find(node => node.data.nodeType === 'image_generation')!
    const video = result.nodes.find(node => node.data.nodeType === 'video_generation')!
    if (image.data.nodeType !== 'image_generation' || video.data.nodeType !== 'video_generation') throw new Error('expected media nodes')
    expect(image.data.mediaSlots?.inputImages?.[0]?.source).toEqual({ type: 'node_output', nodeId: external.id, resolve: 'current_media' })
    expect(video.data.mediaSlots?.firstFrame?.[0]?.source).toEqual({ type: 'node_output', nodeId: image.id, resolve: 'run_output',
      selector: { resourceKind: 'image', role: 'first_frame', index: 0 } })
    expect(image.parentId).toBe(video.parentId)
    expect(result.nodes.find(node => node.id === image.parentId)?.data.nodeType).toBe('flow_group')
  })

  const sharedItems = (): PlanItem[] => {
    const first = shotItem(1, 'sh_0001')
    const second = shotItem(2, 'sh_0002')
    const third = shotItem(3, 'sh_0003')
    for (const [index, item] of [first, second, third].entries()) {
      item.identity = { kind: 'shot', documentId: 'doc_1', shotId: `sh_000${index + 1}` }
      const video = item.nodes.find(node => node.nodeType === 'video_generation')!
      video.mediaSlots = [{
        key: `${item.key}-reference`, label: 'Shared scene', order: 0, required: true,
        slot: 'referenceImages', source: { type: 'plan_node_output', nodeKey: 'shot-3-image' },
      }]
      item.edges = [{ fromNodeKey: 'shot-3-image', toNodeKey: video.key }]
      if (item !== third) item.nodes = [video]
    }
    return [first, second, third]
  }

  test('connects earlier shots to a later shared image without reordering or duplicating it', () => {
    const result = planItemsToCanvasInsert(sharedItems(), [], { projectionId: 'plan_1' })
    expect(result.report.insertedItemKeys).toEqual(['shot-1', 'shot-2', 'shot-3'])
    expect(result.nodes.filter(node => node.data.nodeType === 'image_generation')).toHaveLength(1)
    expect(result.nodes.filter(node => node.data.nodeType === 'video_generation').map(node => node.data.title))
      .toEqual(['Shot 1', 'Shot 2', 'Shot 3'])
    expect(result.edges).toHaveLength(3)
    expect(collectWorkflowCanvasGraphViolations(result.nodes, result.edges)).toEqual([])
  })

  test('inserts only the requested shot and its shared image with stable IDs', () => {
    const items = sharedItems()
    const full = planItemsToCanvasInsert(items, [], { projectionId: 'plan_1' })
    const result = planItemsToCanvasInsert(items, [], { projectionId: 'plan_1', itemKeys: ['shot-1'] })
    expect(result.report.insertedItemKeys).toEqual(['shot-1'])
    expect(result.nodes.filter(node => node.data.nodeType === 'video_generation').map(node => node.data.title))
      .toEqual(['Shot 1'])
    expect(result.nodes.filter(node => node.data.nodeType === 'image_generation')).toHaveLength(1)
    expect([...result.report.nodeIdByPlanKey.keys()].sort()).toEqual(['shot-1-video', 'shot-3-image'])
    for (const node of result.nodes) expect(full.nodes.some(candidate => candidate.id === node.id)).toBe(true)
    expect(result.edges).toHaveLength(1)
    expect(collectWorkflowCanvasGraphViolations(result.nodes, result.edges)).toEqual([])
  })

  test('reuses an existing dependency without overwriting it or inserting its other shot', () => {
    const items = sharedItems()
    const existing = planItemsToCanvasInsert(items, [], { projectionId: 'plan_1', itemKeys: ['shot-3'] })
    const image = existing.nodes.find(node => node.data.nodeType === 'image_generation')!
    image.data.title = 'Manually edited image'
    const before = structuredClone(existing)
    const result = planItemsToCanvasInsert(items, existing.nodes, { projectionId: 'plan_1', itemKeys: ['shot-1'] })
    expect(result.nodes.map(node => node.data.title)).toEqual(['Shot 1'])
    expect(result.edges[0]?.source).toBe(image.id)
    expect(existing).toEqual(before)
    expect(collectWorkflowCanvasGraphViolations([...existing.nodes, ...result.nodes], [...existing.edges, ...result.edges])).toEqual([])
  })

  test('includes transitive image dependencies while omitting unrelated video nodes', () => {
    const items = sharedItems()
    const base = assetItem(4)
    items[2]!.nodes[0]!.mediaSlots = [{
      key: 'base-image', label: 'Base', order: 0, required: true, slot: 'inputImages',
      source: { type: 'plan_node_output', nodeKey: 'asset-4-image' },
    }]
    const result = planItemsToCanvasInsert([...items, base], [], { projectionId: 'plan_1', itemKeys: ['shot-1'] })
    expect(result.nodes.filter(node => node.data.nodeType === 'image_generation')).toHaveLength(2)
    expect(result.nodes.filter(node => node.data.nodeType === 'video_generation')).toHaveLength(1)
    expect(result.edges).toHaveLength(2)
    expect(collectWorkflowCanvasGraphViolations(result.nodes, result.edges)).toEqual([])
  })

  for (const kind of ['missing', 'failed']) test(`rejects a ${kind} dependency before returning an insertable graph`, () => {
    const items = sharedItems()
    if (kind === 'missing') items.pop()
    else items[2]!.status = 'failed'
    const before = structuredClone(items)
    expect(() => planItemsToCanvasInsert(items, [], { projectionId: 'plan_1', itemKeys: ['shot-1'] }))
      .toThrow('shot-3-image')
    expect(items).toEqual(before)
  })
})

test('reference view links an existing canvas producer and fails safely if it was deleted', () => {
  const existing: WorkflowCanvasNode = { id: 'old_classroom', type: 'image_generation', position: { x: 0, y: 0 },
    data: { nodeType: 'image_generation', title: '教室主图', config: { task: taskDraft('image_generation') } } }
  const item: PlanItem = { key: 'blackboard', identity: { kind: 'asset_variant', variantId: 'class_base', renderKey: 'blackboard' },
    title: '黑板正面', status: 'planned', edges: [], report,
    nodes: [{ key: 'board', nodeType: 'image_generation', prompt: '黑板正面', promptMentions: [], taskDraft: taskDraft('image_generation'), title: '黑板',
      mediaSlots: [{ key: 'base', slot: 'inputImages', order: 0, required: true, source: { type: 'canvas_node_output', nodeId: existing.id } }] }] }
  const output = planItemsToCanvasInsert([item], [existing], { projectionId: 'plan_1' })
  expect(output.nodes).toHaveLength(1)
  expect(output.edges[0]?.source).toBe(existing.id)
  expect(output.edges[0]?.target).toBe(output.nodes[0]?.id)
  const source = output.nodes[0]?.data.nodeType === 'image_generation' ? output.nodes[0].data.mediaSlots?.inputImages?.[0]?.source : undefined
  expect(source).toEqual({ type: 'node_output', nodeId: existing.id, resolve: 'current_media' })
  expect(() => planItemsToCanvasInsert([item], [])).toThrow('Missing existing reference node')
  const remake = planItemsToCanvasInsert([{ ...item, identity: { ...item.identity!, kind: 'asset_variant', variantId: 'class_base', revision: 'run_2' } }], [existing])
  expect(remake.nodes[0]?.id).not.toBe(output.nodes[0]?.id)
})
