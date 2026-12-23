/** fake 和 Host 可共用的计划插入行为。 */
import type { InsertPlanInput, PlanCanvasService, PlanOrigin } from '@hua/canvas'
import {
  CanvasEdgeSchema, CanvasNodeSchema, InsertPlanResultSchema, PlanGraphSchema, ScriptIdSchema,
  type InsertPlanResult, type NodeFrame, type NodeMediaView,
} from '@hua/contracts'
import {
  newCanvasId, newGenTaskId, newMediaObjectId, newProjectId, uuidv7, type CanvasId, type NodeId, type ProjectId,
} from '@hua/ids'
import { expect, it } from 'vitest'

interface Fixture {
  readonly canvas: PlanCanvasService
  readonly id: CanvasId
  readonly origins: readonly PlanOrigin[]
  editNode(id: NodeId, edit: { frame?: NodeFrame; prompt?: string; mediaView?: NodeMediaView }): void
}

const origin = { author: 'plan', planRunId: 'run-1' } as const
const documentId = uuidv7()
const mediaObjectId = newMediaObjectId()
const report = { adjustments: [], issues: [{ severity: 'warning', code: 'adjusted' }], blockedRefs: [] }
const image = {
  key: 'still', nodeType: 'image_generation', title: '车站', prompt: '候车', model: 'image', params: {},
  bindings: [{ slot: 'inputImages', order: 0, required: true, refKeys: ['scene_station'], mediaObjectId }],
}
const video = {
  key: 'video', nodeType: 'video_generation', title: '上车', prompt: '乘客上车', model: 'video', params: {}, bindings: [],
}
const first = {
  identity: { kind: 'shot', documentId, shotId: 's01' }, inputFingerprint: 'a'.repeat(64), report,
  group: { containerType: 'flow_group', title: '站台' }, nodes: [image, video],
  edges: [{ kind: 'media', source: 'still', target: 'video', targetSlot: 'firstFrame', order: 0 }],
}
const second = {
  identity: { ...first.identity, shotId: 's02' }, inputFingerprint: 'b'.repeat(64), report,
  nodes: [{ ...video, key: 'next' }], edges: [{ kind: 'continuation', source: 'video', target: 'next' }],
}

function review({ canvas, id }: Fixture, items: object[] = [first, second], projectId?: ProjectId): InsertPlanInput {
  return {
    scope: projectId ? { kind: 'project', id: projectId } : { kind: 'canvas', id },
    canvasId: id, expectedFingerprint: canvas.fingerprint(id), graph: PlanGraphSchema.parse({ items }),
  }
}

function mapped(result: InsertPlanResult, key: string) {
  const node = result.items.flatMap(item => item.nodes).find(node => node.key === key)
  if (!node) throw new Error('Missing mapping for ' + key)
  return node
}

function reject(fixture: Fixture, input: InsertPlanInput, code: string, source: PlanOrigin = origin) {
  const { canvas, id } = fixture
  const before = canvas.read(id)
  const origins = [...fixture.origins]
  expect(() => canvas.insertPlan(id, input, source)).toThrow(expect.objectContaining({ code }))
  expect(canvas.read(id)).toEqual(before)
  expect(fixture.origins).toEqual(origins)
}

/**
 * @param setup - 每例创建一张空画布，提供可观察的计划来源以及人工作业和成功输出夹具。
 */
export function insertPlanContract(setup: (projectId?: ProjectId) => Fixture | Promise<Fixture>): void {
  it('requires both the project owner and the exact reviewed canvas', async () => {
    const project = newProjectId()
    const fixture = await setup(project)
    const input = review(fixture, [first], project)
    reject(fixture, { ...input, canvasId: newCanvasId() }, 'HUA_CANVAS_FORBIDDEN')
    reject(fixture, { ...input, scope: { kind: 'project', id: newProjectId() } }, 'HUA_CANVAS_FORBIDDEN')
    reject(fixture, review(fixture), 'HUA_CANVAS_FORBIDDEN')
    expect(fixture.canvas.insertPlan(fixture.id, input, origin).canvasId).toBe(fixture.id)
  })

  it('isolates standalone canvases and rejects an empty run identity', async () => {
    const fixture = await setup()
    const input = review(fixture)
    reject(fixture, { ...input, scope: { kind: 'canvas', id: newCanvasId() } }, 'HUA_CANVAS_FORBIDDEN')
    reject(fixture, review(fixture, [first], newProjectId()), 'HUA_CANVAS_FORBIDDEN')
    reject(fixture, input, 'HUA_CANVAS_OP_INVALID', { author: 'plan', planRunId: ' ' })
  })

  it.each([
    { blockedRefs: [{ refKey: 'scene_station', expectedKind: 'image', reason: 'missing' }] },
    { issues: [{ severity: 'error', code: 'unsupported_mode' }] },
  ])('rejects the entire graph when a later shot is blocked by %j', async problem => {
    const fixture = await setup()
    reject(fixture, review(fixture, [first, { ...second, report: { ...report, ...problem } }]), 'HUA_CANVAS_PLAN_BLOCKED')
  })

  it('rejects broken dependencies before recording any mapping', async () => {
    const fixture = await setup()
    const input = review(fixture)
    input.graph.items.shift()
    reject(fixture, input, 'HUA_CANVAS_GRAPH_INVALID')
  })

  it('maps grouped drafts, bindings and cross-shot edges in one transaction with no generated outputs', async () => {
    const f = await setup()
    const { id, canvas } = f
    const input = review(f)
    const result = InsertPlanResultSchema.parse(canvas.insertPlan(id, input, origin))
    const still = mapped(result, 'still').nodeId
    const clip = mapped(result, 'video').nodeId
    const next = mapped(result, 'next').nodeId
    const group = result.items[0]?.groupId
    expect(group).toBeDefined()
    expect(result.items.map(item => item.identity)).toEqual([first.identity, second.identity])
    expect(result.items.map(item => item.inputFingerprint)).toEqual([first.inputFingerprint, second.inputFingerprint])
    expect(result.items.flatMap(item => item.nodes.map(n => n.action))).toEqual(['created', 'created', 'created'])
    const snapshot = canvas.read(id)
    expect(result.seq).toBe(snapshot.seq)
    expect(f.origins).toEqual([origin])
    expect(snapshot.nodes).toHaveLength(4)
    for (const node of snapshot.nodes) {
      expect(CanvasNodeSchema.parse(node).createdBy).toBe('plan')
      if ('mediaView' in node.data) expect(node.data.mediaView).toEqual({ versions: [] })
    }
    const edges = snapshot.edges.map(edge => CanvasEdgeSchema.parse(edge))
    expect(edges).toHaveLength(2)
    expect(edges).toContainEqual(expect.objectContaining({ kind: 'continuation', source: clip, target: next }))
    const media = edges.find(edge => edge.kind === 'media')
    expect(media).toMatchObject({ source: still, target: clip, targetSlot: 'firstFrame' })
    expect(snapshot.nodes.find(n => n.id === still)).toMatchObject({
      frame: { parentId: group }, data: { mediaSlots: { inputImages: [{ source: { type: 'media_object', mediaObjectId } }] } },
    })
    expect(snapshot.nodes.find(n => n.id === clip)).toMatchObject({
      frame: { parentId: group }, data: { mediaSlots: { firstFrame: [{
        id: media?.targetSlotItemId, source: { type: 'node_output', nodeId: still },
      }] } },
    })

    const replay = canvas.insertPlan(id, review(f), { author: 'plan', planRunId: 'run-2' })
    expect(replay.seq).toBe(result.seq)
    expect(replay.items[0]?.groupId).toBe(group)
    for (const { key, nodeId } of result.items.flatMap(item => item.nodes)) {
      expect(mapped(replay, key)).toEqual({ key, nodeId, action: 'skipped', skipReason: 'unchanged', staleOutput: false })
    }
    expect(canvas.read(id)).toEqual(snapshot)
    expect(f.origins).toEqual([origin])
  })

  it('resolves forward references and reports added and removed incoming edges even without field edits', async () => {
    const f = await setup()
    const insert = (items: object[]) => f.canvas.insertPlan(f.id, review(f, items), origin)
    const initial = insert([first, second])
    const videoId = mapped(initial, 'video').nodeId
    const nextId = mapped(initial, 'next').nodeId
    const linked = {
      ...first, inputFingerprint: 'd'.repeat(64),
      edges: [...first.edges, { kind: 'reference', source: 'next', target: 'video' }],
    }
    const separate = { ...second, inputFingerprint: 'e'.repeat(64), edges: [] }
    const changed = insert([linked, separate])
    expect(mapped(changed, 'video')).toMatchObject({ nodeId: videoId, action: 'updated' })
    expect(mapped(changed, 'next')).toMatchObject({ nodeId: nextId, action: 'updated' })
    const { edges } = f.canvas.read(f.id)
    expect(edges).toContainEqual(expect.objectContaining({ kind: 'reference', source: nextId, target: videoId }))
    expect(edges.some(edge => edge.kind === 'continuation')).toBe(false)
    const replay = insert([linked, separate])
    expect(replay.seq).toBe(changed.seq)
    expect(mapped(replay, 'video')).toMatchObject({ action: 'skipped', skipReason: 'unchanged' })
  })

  it.each([
    { prompt: '新提示', skipReason: 'prompt_edited' },
    { prompt: video.prompt, skipReason: 'unchanged' },
  ])('reports a new input fingerprint without a canvas write when the video is $skipReason', async ({ prompt, skipReason }) => {
    const f = await setup()
    const { canvas, id } = f
    const initial = canvas.insertPlan(id, review(f, [first]), origin)
    const nodeId = mapped(initial, 'video').nodeId
    f.editNode(nodeId, { mediaView: { versions: [{ taskId: newGenTaskId(), mediaIds: [newMediaObjectId()] }] } })
    if (skipReason === 'prompt_edited') f.editNode(nodeId, { prompt: '人工修改' })

    const before = canvas.read(id)
    const inputFingerprint = 'c'.repeat(64)
    const input = review(f, [{ ...first, inputFingerprint, nodes: [image, { ...video, prompt }] }])
    const replay = canvas.insertPlan(id, input, { author: 'plan', planRunId: 'run-2' })
    expect(replay.items[0]?.inputFingerprint).toBe(inputFingerprint)
    expect(mapped(replay, 'still').action).toBe('skipped')
    expect(mapped(replay, 'video')).toMatchObject({ nodeId, action: 'skipped', skipReason, staleOutput: true })
    expect(replay.seq).toBe(before.seq)
    expect(canvas.read(id)).toEqual(before)
    expect(canvas.fingerprint(id)).toBe(input.expectedFingerprint)
    expect(f.origins).toEqual([origin])
  })

  it('rejects stale review, then preserves layout, edited prompt and selected output across recompiles', async () => {
    const f = await setup()
    const { canvas, id } = f
    const initial = canvas.insertPlan(id, review(f), origin)
    const nodeId = mapped(initial, 'video').nodeId
    const edited = {
      ...first, inputFingerprint: 'c'.repeat(64), nodes: [image, { ...video, prompt: '新提示', params: { duration: 6 } }],
    }
    const pending = review(f, [edited, second])
    const frame = { position: { x: 123, y: 456 }, size: { width: 260, height: 140 }, parentId: initial.items[0]?.groupId }
    const taskId = newGenTaskId()
    const mediaView = {
      versions: [{ taskId, mediaIds: [newMediaObjectId()] }, { taskId: newGenTaskId(), mediaIds: [newMediaObjectId()] }],
      selected: { taskId, index: 0 },
    }
    f.editNode(nodeId, { mediaView })
    expect(mapped(canvas.insertPlan(id, review(f), origin), 'video')).toMatchObject({ staleOutput: false })
    f.editNode(nodeId, { frame, prompt: '人工修改' })
    reject(f, pending, 'HUA_CANVAS_FINGERPRINT_CONFLICT')
    const recompile = () => canvas.insertPlan(id, review(f, [edited, second]), { author: 'plan', planRunId: 'run-2' })
    const update = recompile()
    expect(mapped(update, 'video')).toMatchObject({ nodeId, action: 'updated', skipReason: 'prompt_edited', staleOutput: true })
    const repeated = recompile()
    expect(mapped(repeated, 'video')).toMatchObject({ nodeId, action: 'skipped', skipReason: 'prompt_edited', staleOutput: true })
    expect(repeated.seq).toBe(update.seq)
    expect(canvas.read(id).nodes.find(n => n.id === nodeId)).toMatchObject({
      frame, data: { prompt: '人工修改', params: { duration: 6 }, mediaView },
    })
  })

  it('collects an episode plan in one managed section and reuses it for later plans', async () => {
    const f = await setup()
    const { canvas, id } = f
    const episodeId = { scriptId: ScriptIdSchema.parse(uuidv7()), episode: 2 }
    const target = { kind: 'episode_shots', episodeId } as const
    const insert = (items: object[], section = { target, title: '第 2 集' }) =>
      canvas.insertPlan(id, { ...review(f, items), section }, origin)
    const parent = (nodeId: NodeId | undefined) => canvas.read(id).nodes.find(node => node.id === nodeId)?.frame.parentId

    const initial = InsertPlanResultSchema.parse(insert([first, second]))
    const { sectionNodeId } = initial
    expect(canvas.read(id).nodes.find(node => node.id === sectionNodeId)?.data)
      .toEqual({ nodeType: 'node_group', title: '第 2 集', config: { section: target } })
    expect(parent(initial.items[0]?.groupId)).toBe(sectionNodeId)
    expect(parent(mapped(initial, 'video').nodeId)).toBe(initial.items[0]?.groupId)
    expect(parent(mapped(initial, 'next').nodeId)).toBe(sectionNodeId)

    const before = canvas.read(id)
    expect(insert([first, second])).toMatchObject({ seq: before.seq, sectionNodeId })
    expect(canvas.read(id)).toEqual(before)
    const added = insert([{ ...second, identity: { ...second.identity, shotId: 's03' }, edges: [] }])
    expect(added.sectionNodeId).toBe(sectionNodeId)
    expect(parent(mapped(added, 'next').nodeId)).toBe(sectionNodeId)
    const other = insert([{ ...first, identity: { ...first.identity, documentId: uuidv7() } }], {
      target: { ...target, episodeId: { ...episodeId, episode: 3 } }, title: '第 3 集',
    })
    expect(other.sectionNodeId).not.toBe(sectionNodeId)
    expect(canvas.read(id).nodes.filter(node => node.data.nodeType === 'node_group')).toHaveLength(2)
  })

  it('leaves nodes projected before the plan had an episode where the author put them', async () => {
    const f = await setup()
    const initial = f.canvas.insertPlan(f.id, review(f), origin)
    const before = f.canvas.read(f.id)
    const target = { kind: 'episode_shots', episodeId: { scriptId: ScriptIdSchema.parse(uuidv7()), episode: 1 } } as const
    const replay = f.canvas.insertPlan(f.id, { ...review(f), section: { target, title: '第 1 集' } }, origin)
    expect(replay.seq).toBe(initial.seq)
    expect(replay.sectionNodeId).toBeUndefined()
    expect(f.canvas.read(f.id)).toEqual(before)
  })

  it('reports missing shots only within projected documents and reuses retained orphans', async () => {
    const f = await setup()
    const insert = (items: object[]) => f.canvas.insertPlan(f.id, review(f, items), origin)
    const initial = insert([first, second])
    const other = insert([{ ...first, identity: { ...first.identity, documentId: uuidv7() } }])
    expect(mapped(other, 'video').nodeId).not.toBe(mapped(initial, 'video').nodeId)
    expect(other.orphanNodeIds).toEqual([])
    const orphan = mapped(initial, 'next').nodeId
    expect(insert([first]).orphanNodeIds).toEqual([orphan])
    expect(f.canvas.read(f.id).nodes.some(n => n.id === orphan)).toBe(true)
    const restored = insert([first, second])
    expect(restored.orphanNodeIds).toEqual([])
    expect(mapped(restored, 'next').nodeId).toBe(orphan)
  })
}
