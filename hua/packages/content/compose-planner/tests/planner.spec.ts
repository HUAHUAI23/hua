/** 成片规划服务测试：选版优先、缺镜定位、歧义停下、接缝确认、上游换版隔离与 Cordis 插件接入。 */
import { Context } from '@deepseek-ai/cordis'
import { CanvasError, createFakePlanCanvas, type CanvasMeta, type CanvasService, type CanvasSnapshot } from '@hua/canvas'
import { createFakeCompose, type ComposeMediaInfo } from '@hua/compose'
import {
  ModelKeySchema, PlanNodeKeySchema, ShotIdSchema,
  type CanvasEdge, type CanvasNode, type NodeMediaView, type PlanGraph, type ShotId,
} from '@hua/contracts'
import { openTestDatabase } from '@hua/db'
import { createFakeDocuments, type DocumentScope } from '@hua/documents'
import { createFakeFlows } from '@hua/flows'
import {
  newCanvasId, newEdgeId, newGenTaskId, newMediaObjectId, newNodeId, newProjectId,
  type CanvasId, type MediaObjectId, type NodeId, type ProjectId,
} from '@hua/ids'
import { describe, expect, it, onTestFinished } from 'vitest'
import {
  ComposePlannerError,
  composePlannerPlugin,
  createComposePlanner,
  disambiguateShotTitles,
  orderCanvasComposeNodes,
  planCut,
  readCanvasPlanShotBindings,
  type ComposePlannerMediaInfo,
} from '../src/index.ts'

const shotId = (value: string): ShotId => ShotIdSchema.parse(value)
const modelKey = ModelKeySchema.parse('seedance-1-pro')
const personOrigin = { author: 'person' as const, clientId: 'client-1' }

const TWO_SHOT_STORYBOARD = [
  '#shot 1 [sh_0001] - 街角开场',
  'duration: 5s',
  '---',
  '主角推门走入雨夜街道。',
  '',
  '#shot 2 [sh_0002] - 接续转身',
  'duration: 4s',
  'continues: sh_0001 | 承接上一镜雨夜步伐',
  '---',
  '镜头跟随主角转身望向巷口。',
].join('\n')

const THREE_SHOT_STORYBOARD = [
  TWO_SHOT_STORYBOARD,
  '',
  '#shot 3 [sh_0003] - 霓虹定格',
  'duration: 6s',
  '---',
  '远处霓虹灯牌在积水中倒映。',
].join('\n')

interface MemoryCanvas {
  readonly meta: CanvasMeta
  seq: number
  nodes: CanvasNode[]
  edges: CanvasEdge[]
}

function createCanvasHarness() {
  const canvases = new Map<CanvasId, MemoryCanvas>()
  const service: Pick<CanvasService, 'list' | 'get' | 'read'> = {
    list(filter) {
      const items = Array.from(canvases.values()).map(item => item.meta)
      return filter?.projectId ? items.filter(meta => meta.projectId === filter.projectId) : items
    },
    get(id) {
      const found = canvases.get(id)
      if (!found) throw new CanvasError('Canvas not found', 'HUA_CANVAS_NOT_FOUND')
      return structuredClone(found.meta)
    },
    read(id): CanvasSnapshot {
      const found = canvases.get(id)
      if (!found) throw new CanvasError('Canvas not found', 'HUA_CANVAS_NOT_FOUND')
      return structuredClone({ id, seq: found.seq, nodes: found.nodes, edges: found.edges })
    },
  }

  function addCanvas(projectId?: ProjectId, title = '主画布'): MemoryCanvas {
    const id = newCanvasId()
    const now = Date.now()
    const entry: MemoryCanvas = {
      meta: { id, title, ...(projectId && { projectId }), createdAt: now, updatedAt: now },
      seq: 1,
      nodes: [],
      edges: [],
    }
    canvases.set(id, entry)
    return entry
  }

  function addVideoNode(
    canvas: MemoryCanvas,
    title: string,
    mediaView: NodeMediaView = { versions: [] },
  ): NodeId {
    const id = newNodeId()
    canvas.nodes.push({
      id,
      createdBy: 'plan',
      data: {
        nodeType: 'video_generation',
        title,
        prompt: title,
        model: modelKey,
        params: {},
        mediaSlots: {},
        mediaView,
      },
      frame: { position: { x: 0, y: 0 } },
    })
    canvas.seq += 1
    return id
  }

  function addImageNode(canvas: MemoryCanvas, title: string): NodeId {
    const id = newNodeId()
    canvas.nodes.push({
      id,
      createdBy: 'plan',
      data: {
        nodeType: 'image_generation',
        title,
        prompt: title,
        model: modelKey,
        params: {},
        mediaSlots: {},
        mediaView: { versions: [] },
      },
      frame: { position: { x: 0, y: 0 } },
    })
    canvas.seq += 1
    return id
  }

  function connectContinuation(canvas: MemoryCanvas, source: NodeId, target: NodeId): void {
    canvas.edges.push({ id: newEdgeId(), kind: 'continuation', source, target })
    canvas.seq += 1
  }

  function mediaViewFor(canvasId: CanvasId, nodeId: NodeId): NodeMediaView | undefined {
    const node = canvases.get(canvasId)?.nodes.find(item => item.id === nodeId)
    return node && 'mediaView' in node.data ? node.data.mediaView : undefined
  }

  return { canvases, service, addCanvas, addVideoNode, addImageNode, connectContinuation, mediaViewFor }
}

function videoMedia(
  durationMs: number,
  extra: Partial<ComposePlannerMediaInfo> = {},
): ComposePlannerMediaInfo {
  return {
    status: 'ready',
    mime: 'video/mp4',
    durationMs,
    fps: 30,
    width: 1920,
    height: 1080,
    ...extra,
  }
}

function audioMedia(
  durationMs: number,
  extra: Partial<ComposePlannerMediaInfo> = {},
): ComposePlannerMediaInfo {
  return {
    status: 'ready',
    mime: 'audio/mpeg',
    durationMs,
    fps: null,
    width: null,
    height: null,
    ...extra,
  }
}

function captureError(action: () => unknown): ComposePlannerError {
  try {
    action()
  } catch (error) {
    expect(error).toBeInstanceOf(ComposePlannerError)
    return error as ComposePlannerError
  }
  throw new Error('Expected ComposePlannerError to be thrown')
}

describe('composePlanner', () => {
  it('prefers selected output over latest version and reverts when selection is cleared', () => {
    const projectId = newProjectId()
    const scope: DocumentScope = { kind: 'project', id: projectId }
    const documents = createFakeDocuments()
    const doc = documents.create(scope, {
      kind: 'storyboard',
      title: '分镜 v1',
      content: TWO_SHOT_STORYBOARD,
      author: 'person',
    })

    const canvasHarness = createCanvasHarness()
    const canvas = canvasHarness.addCanvas(projectId)
    const task1a = newGenTaskId()
    const task1b = newGenTaskId()
    const task2 = newGenTaskId()
    const m1Old = newMediaObjectId()
    const m1Latest = newMediaObjectId()
    const m2Only = newMediaObjectId()

    const node1 = canvasHarness.addVideoNode(canvas, 'sh_0001 街角开场', {
      versions: [
        { taskId: task1a, mediaIds: [m1Old] },
        { taskId: task1b, mediaIds: [m1Latest] },
      ],
    })
    const node2 = canvasHarness.addVideoNode(canvas, 'sh_0002 接续转身', {
      versions: [{ taskId: task2, mediaIds: [m2Only] }],
    })

    const flows = createFakeFlows({ mediaView: canvasHarness.mediaViewFor })
    const media = new Map<MediaObjectId, ComposePlannerMediaInfo>([
      [m1Old, videoMedia(5000, { fps: 24 })],
      [m1Latest, videoMedia(5200, { fps: 30 })],
      [m2Only, videoMedia(4000, { fps: 30 })],
    ])
    const planner = createComposePlanner({
      documents,
      canvas: canvasHarness.service,
      flows,
      media: id => media.get(id),
    })

    // 未选版时取最新成功版本的唯一视频。
    const latestPlan = planner.plan({ scope, documentId: doc.id, canvasId: canvas.meta.id })
    expect(latestPlan.edl.clips.map(clip => clip.mediaId)).toEqual([m1Latest, m2Only])
    expect(latestPlan.shots[0]).toMatchObject({ selected: false, taskId: task1b, mediaId: m1Latest, sourceDurationMs: 5200 })

    // 显式选定旧版后，选版优先于最新成功版本。
    flows.selectOutput(canvas.meta.id, node1, { taskId: task1a, index: 0 }, personOrigin)
    const selectedPlan = planner.plan({ scope, documentId: doc.id, canvasId: canvas.meta.id })
    expect(selectedPlan.edl.clips.map(clip => clip.mediaId)).toEqual([m1Old, m2Only])
    expect(selectedPlan.edl.clips[0]).toEqual({ mediaId: m1Old, inMs: 0, outMs: 5000, audio: 'keep', dissolveMs: 0 })
    expect(selectedPlan.shots[0]).toMatchObject({ selected: true, taskId: task1a, nodeId: node1, mediaId: m1Old })
    expect(selectedPlan.shots[1]).toMatchObject({ selected: false, taskId: task2, nodeId: node2, mediaId: m2Only })

    // 清除选版后恢复跟随最新成功版本。
    flows.selectOutput(canvas.meta.id, node1, null, personOrigin)
    const revertedPlan = planner.plan({ scope, documentId: doc.id, canvasId: canvas.meta.id })
    expect(revertedPlan.edl.clips.map(clip => clip.mediaId)).toEqual([m1Latest, m2Only])
  })

  it('locates missing nodes, missing outputs, unavailable media, and unknown shotIds without skipping or replacing', () => {
    const projectId = newProjectId()
    const scope: DocumentScope = { kind: 'project', id: projectId }
    const documents = createFakeDocuments()
    const doc = documents.create(scope, {
      kind: 'storyboard',
      title: '三镜分镜',
      content: THREE_SHOT_STORYBOARD,
      author: 'person',
    })

    const canvasHarness = createCanvasHarness()
    const canvas = canvasHarness.addCanvas(projectId)
    const m1 = newMediaObjectId()
    canvasHarness.addVideoNode(canvas, 'sh_0001 开场', {
      versions: [{ taskId: newGenTaskId(), mediaIds: [m1] }],
    })
    // sh_0002 有节点但尚未产出视频；sh_0003 压根没有画布节点。
    const node2 = canvasHarness.addVideoNode(canvas, 'sh_0002 空节点', { versions: [] })

    const flows = createFakeFlows({ mediaView: canvasHarness.mediaViewFor })
    const media = new Map<MediaObjectId, ComposePlannerMediaInfo>([
      [m1, videoMedia(5000)],
    ])
    const planner = createComposePlanner({
      documents,
      canvas: canvasHarness.service,
      flows,
      media: id => media.get(id),
    })

    const missingError = captureError(() => planner.plan({ scope, documentId: doc.id, canvasId: canvas.meta.id }))
    expect(missingError.code).toBe('HUA_COMPOSE_PLANNER_MISSING_SHOTS')
    expect(missingError.itemIndex).toBe(1)
    expect(missingError.issues).toMatchObject([
      { reason: 'missing_output', itemIndex: 1, shotIndex: 2, shotId: shotId('sh_0002'), nodeId: node2 },
      { reason: 'missing_node', itemIndex: 2, shotIndex: 3, shotId: shotId('sh_0003') },
    ])

    // 指定不存在的 shotId 必须定位到请求中的位置。
    const unknownError = captureError(() => planner.plan({
      scope,
      documentId: doc.id,
      canvasId: canvas.meta.id,
      shotIds: [shotId('sh_0001'), shotId('sh_9999')],
    }))
    expect(unknownError.code).toBe('HUA_COMPOSE_PLANNER_MISSING_SHOTS')
    expect(unknownError.itemIndex).toBe(1)
    expect(unknownError.issues).toMatchObject([
      { reason: 'unknown_shot', itemIndex: 1, shotId: shotId('sh_9999') },
    ])

    // 显式绑定到图片节点而非视频节点必须报错。
    const imageNode = canvasHarness.addImageNode(canvas, 'sh_0003 首帧图')
    const wrongTypeError = captureError(() => planner.plan({
      scope,
      documentId: doc.id,
      canvasId: canvas.meta.id,
      shotIds: [shotId('sh_0001'), shotId('sh_0003')],
      shotNodes: { sh_0003: imageNode },
    }))
    expect(wrongTypeError.code).toBe('HUA_COMPOSE_PLANNER_MISSING_SHOTS')
    expect(wrongTypeError.issues).toMatchObject([
      { reason: 'invalid_node_type', itemIndex: 1, shotId: shotId('sh_0003'), nodeId: imageNode },
    ])

    // 媒体已回收、非视频或无时长时定位到对应片段位置。
    const trashedMedia = newMediaObjectId()
    const stillMedia = newMediaObjectId()
    const node3 = canvasHarness.addVideoNode(canvas, 'sh_0003 霓虹定格', {
      versions: [{ taskId: newGenTaskId(), mediaIds: [stillMedia] }],
    })
    canvasHarness.mediaViewFor(canvas.meta.id, node2)!.versions.push({ taskId: newGenTaskId(), mediaIds: [trashedMedia] })
    media.set(trashedMedia, videoMedia(4000, { status: 'trashed' }))
    media.set(stillMedia, videoMedia(4000, { mime: 'image/png' }))

    const mediaError = captureError(() => planner.plan({
      scope,
      documentId: doc.id,
      canvasId: canvas.meta.id,
      shotNodes: { sh_0003: node3 },
    }))
    expect(mediaError.code).toBe('HUA_COMPOSE_PLANNER_MEDIA_UNAVAILABLE')
    expect(mediaError.itemIndex).toBe(1)
    expect(mediaError.issues).toMatchObject([
      { reason: 'media_not_ready', itemIndex: 1, shotId: shotId('sh_0002'), mediaId: trashedMedia },
      { reason: 'media_wrong_kind', itemIndex: 2, shotId: shotId('sh_0003'), mediaId: stillMedia },
    ])
  })

  it('stops on ambiguity: unselected multi-output node, duplicate shot nodes, multiple docs/canvases, seam conflicts, and unread continuation', () => {
    const projectId = newProjectId()
    const scope: DocumentScope = { kind: 'project', id: projectId }
    const documents = createFakeDocuments()
    const doc1 = documents.create(scope, {
      kind: 'storyboard',
      title: '分镜 A',
      content: TWO_SHOT_STORYBOARD,
      author: 'person',
    })
    const doc2 = documents.create(scope, {
      kind: 'storyboard',
      title: '分镜 B',
      content: TWO_SHOT_STORYBOARD,
      author: 'person',
    })

    const canvasHarness = createCanvasHarness()
    const canvas1 = canvasHarness.addCanvas(projectId, '画布 1')
    const canvas2 = canvasHarness.addCanvas(projectId, '画布 2')

    const batchTask = newGenTaskId()
    const m1a = newMediaObjectId()
    const m1b = newMediaObjectId()
    const m2 = newMediaObjectId()
    const node1 = canvasHarness.addVideoNode(canvas1, 'sh_0001 开场', {
      versions: [{ taskId: batchTask, mediaIds: [m1a, m1b] }],
    })
    const node2 = canvasHarness.addVideoNode(canvas1, 'sh_0002 转身', {
      versions: [{ taskId: newGenTaskId(), mediaIds: [m2] }],
    })

    const flows = createFakeFlows({ mediaView: canvasHarness.mediaViewFor })
    const media = new Map<MediaObjectId, ComposePlannerMediaInfo>([
      [m1a, videoMedia(5000)],
      [m1b, videoMedia(5100)],
      [m2, videoMedia(4000)],
    ])
    const planner = createComposePlanner({
      documents,
      canvas: canvasHarness.service,
      flows,
      media: id => media.get(id),
    })

    // 1. 未指定 documentId 且作用域内有多份分镜 -> 歧义停下。
    const multiDocError = captureError(() => planner.plan({ scope, canvasId: canvas1.meta.id }))
    expect(multiDocError.code).toBe('HUA_COMPOSE_PLANNER_AMBIGUOUS')
    expect(multiDocError.issues[0]?.reason).toBe('multiple_storyboards')
    expect(multiDocError.issues[0]?.candidateDocumentIds).toHaveLength(2)
    expect(multiDocError.issues[0]?.candidateDocumentIds).toContain(doc1.id)
    expect(multiDocError.issues[0]?.candidateDocumentIds).toContain(doc2.id)

    // 2. 未指定 canvasId 且项目内有多张画布 -> 歧义停下。
    const multiCanvasError = captureError(() => planner.plan({ scope, documentId: doc1.id }))
    expect(multiCanvasError.code).toBe('HUA_COMPOSE_PLANNER_AMBIGUOUS')
    expect(multiCanvasError.issues[0]?.reason).toBe('multiple_canvases')
    expect(multiCanvasError.issues[0]?.candidateCanvasIds).toHaveLength(2)
    expect(multiCanvasError.issues[0]?.candidateCanvasIds).toContain(canvas1.meta.id)
    expect(multiCanvasError.issues[0]?.candidateCanvasIds).toContain(canvas2.meta.id)

    // 3. 节点最新成功版本含多个视频且未选版 -> 歧义停下并给出候选媒体 ID。
    const multiOutputError = captureError(() => planner.plan({ scope, documentId: doc1.id, canvasId: canvas1.meta.id }))
    expect(multiOutputError.code).toBe('HUA_COMPOSE_PLANNER_AMBIGUOUS')
    expect(multiOutputError.itemIndex).toBe(0)
    expect(multiOutputError.issues).toMatchObject([
      { reason: 'multiple_outputs', itemIndex: 0, shotId: shotId('sh_0001'), nodeId: node1, candidateMediaIds: [m1a, m1b] },
    ])

    // 显式选定第 2 个视频后消除输出歧义。
    flows.selectOutput(canvas1.meta.id, node1, { taskId: batchTask, index: 1 }, personOrigin)
    expect(planner.plan({ scope, documentId: doc1.id, canvasId: canvas1.meta.id }).edl.clips[0]?.mediaId).toBe(m1b)

    // 4. 同一镜号匹配到多个视频节点 -> 歧义停下。
    const duplicateNode1 = canvasHarness.addVideoNode(canvas1, 'sh_0001 备用节点', {
      versions: [{ taskId: newGenTaskId(), mediaIds: [m1a] }],
    })
    const multiNodeError = captureError(() => planner.plan({ scope, documentId: doc1.id, canvasId: canvas1.meta.id }))
    expect(multiNodeError.code).toBe('HUA_COMPOSE_PLANNER_AMBIGUOUS')
    expect(multiNodeError.issues).toMatchObject([
      { reason: 'multiple_nodes', itemIndex: 0, shotId: shotId('sh_0001'), candidateNodeIds: [node1, duplicateNode1] },
    ])

    // 5. 分镜声明接续 sh_0001，但画布接续边连自另一节点 -> 接缝冲突停下。
    const otherNode = canvasHarness.addVideoNode(canvas1, '未关联视频', {
      versions: [{ taskId: newGenTaskId(), mediaIds: [m1a] }],
    })
    canvasHarness.connectContinuation(canvas1, otherNode, node2)
    const seamConflictError = captureError(() => planner.plan({
      scope,
      documentId: doc1.id,
      canvasId: canvas1.meta.id,
      shotNodes: { sh_0001: node1, sh_0002: node2 },
    }))
    expect(seamConflictError.code).toBe('HUA_COMPOSE_PLANNER_AMBIGUOUS')
    expect(seamConflictError.itemIndex).toBe(1)
    expect(seamConflictError.issues).toMatchObject([
      { reason: 'seam_conflict', itemIndex: 1, shotId: shotId('sh_0002'), nodeId: node2, candidateNodeIds: [node1, otherNode] },
    ])

    // 6. 分镜存在无法解析的接续写法（缺少镜号） -> 歧义停下。
    const unreadDoc = documents.create(scope, {
      kind: 'storyboard',
      title: '歧义接续',
      content: [
        '#shot 1 [sh_0001]',
        '---',
        '第一镜',
        '',
        '#shot 2 [sh_0002]',
        '接续: 上一镜的背影',
        '---',
        '第二镜',
      ].join('\n'),
      author: 'person',
    })
    const unreadError = captureError(() => planner.plan({
      scope,
      documentId: unreadDoc.id,
      canvasId: canvas1.meta.id,
      shotNodes: { sh_0001: node1, sh_0002: node2 },
    }))
    expect(unreadError.code).toBe('HUA_COMPOSE_PLANNER_AMBIGUOUS')
    expect(unreadError.issues).toMatchObject([
      { reason: 'unread_continuation', itemIndex: 1, shotId: shotId('sh_0002') },
    ])
  })

  it('confirms continuation seams from flows.nodeState, applies junction trims, and handles stale or overridden seams', () => {
    const projectId = newProjectId()
    const scope: DocumentScope = { kind: 'project', id: projectId }
    const documents = createFakeDocuments()
    const doc = documents.create(scope, {
      kind: 'storyboard',
      title: '接续分镜',
      content: THREE_SHOT_STORYBOARD,
      author: 'person',
    })

    const canvasHarness = createCanvasHarness()
    const canvas = canvasHarness.addCanvas(projectId)
    const task1 = newGenTaskId()
    const task2 = newGenTaskId()
    const task3 = newGenTaskId()
    const m1 = newMediaObjectId()
    const m2 = newMediaObjectId()
    const m3 = newMediaObjectId()

    const node1 = canvasHarness.addVideoNode(canvas, 'sh_0001 开场', {
      versions: [{ taskId: task1, mediaIds: [m1] }],
    })
    const node2 = canvasHarness.addVideoNode(canvas, 'sh_0002 接续', {
      versions: [{ taskId: task2, mediaIds: [m2] }],
    })
    canvasHarness.addVideoNode(canvas, 'sh_0003 霓虹', {
      versions: [{ taskId: task3, mediaIds: [m3] }],
    })
    canvasHarness.connectContinuation(canvas, node1, node2)

    let node2Stale = false
    const baseFlows = createFakeFlows({ mediaView: canvasHarness.mediaViewFor })
    const run2 = baseFlows.run(canvas.meta.id, { nodeId: node2 }, personOrigin)
    baseFlows.settleNode(run2.id, node2, { status: 'succeeded', genTaskId: task2 })

    const flows = {
      effectiveOutput: (canvasId: CanvasId, nodeId: NodeId) => baseFlows.effectiveOutput(canvasId, nodeId),
      nodeState(canvasId: CanvasId, nodeId: NodeId) {
        const state = baseFlows.nodeState(canvasId, nodeId)
        if (!state || nodeId !== node2) return state
        return { ...state, stale: node2Stale }
      },
    }

    const bgmId = newMediaObjectId()
    const media = new Map<MediaObjectId, ComposePlannerMediaInfo>([
      [m1, videoMedia(5000, { fps: 24, width: 1080, height: 1920 })],
      [m2, videoMedia(4000, { fps: 30, width: 1080, height: 1920 })],
      [m3, videoMedia(6000, { fps: 30, width: 1080, height: 1920 })],
      [bgmId, audioMedia(20_000)],
    ])
    const planner = createComposePlanner({
      documents,
      canvas: canvasHarness.service,
      flows,
      media: id => media.get(id),
    })

    // 1. 接缝已确认（stale === false 且 taskId 匹配）：sh_0001 剪到 4500ms，sh_0002 从 33ms 起，自动推断竖屏 1080x1920。
    const aligned = planner.plan({
      scope,
      documentId: doc.id,
      canvasId: canvas.meta.id,
      seamHints: { sh_0001: { tailOffsetMs: 500 } },
      tracks: [{ mediaId: bgmId, inMs: 0, outMs: 10_000, atMs: 0, gain: 0.8 }],
      captions: [{ startMs: 0, endMs: 4000, text: '第一句台词' }],
    })
    expect(aligned.edl.output).toEqual({ size: '1080x1920', fps: 30, format: 'mp4' })
    expect(aligned.edl.clips).toEqual([
      { mediaId: m1, inMs: 0, outMs: 4500, audio: 'keep', dissolveMs: 0 },
      { mediaId: m2, inMs: 33, outMs: 4000, audio: 'keep', dissolveMs: 0 },
      { mediaId: m3, inMs: 0, outMs: 6000, audio: 'keep', dissolveMs: 0 },
    ])
    expect(aligned.seams).toEqual([
      {
        itemIndex: 1,
        shotId: shotId('sh_0002'),
        continuesShotId: shotId('sh_0001'),
        previousItemIndex: 0,
        status: 'aligned',
        aligned: true,
        previousOutMs: 4500,
        currentInMs: 33,
        tailOffsetMs: 500,
      },
    ])
    expect(aligned.durationMs).toBe(4500 + (4000 - 33) + 6000)

    // 2. 调序后不再相邻 -> 按原样拼接并标记 non_adjacent。
    const reordered = planner.plan({
      scope,
      documentId: doc.id,
      canvasId: canvas.meta.id,
      shotIds: [shotId('sh_0001'), shotId('sh_0003'), shotId('sh_0002')],
      seamHints: { sh_0001: { tailOffsetMs: 500 } },
    })
    expect(reordered.edl.clips.map(clip => [clip.inMs, clip.outMs])).toEqual([
      [0, 5000],
      [0, 6000],
      [0, 4000],
    ])
    expect(reordered.seams).toMatchObject([{ itemIndex: 2, status: 'non_adjacent', aligned: false }])

    // 3. 上游换版导致 flows.nodeState.stale = true -> 默认按原样拼接并标记 stale_predecessor；严格模式停下。
    node2Stale = true
    const stalePlan = planner.plan({
      scope,
      documentId: doc.id,
      canvasId: canvas.meta.id,
      seamHints: { sh_0001: { tailOffsetMs: 500 } },
    })
    expect(stalePlan.edl.clips[0]?.outMs).toBe(5000)
    expect(stalePlan.edl.clips[1]?.inMs).toBe(0)
    expect(stalePlan.seams).toMatchObject([{ itemIndex: 1, status: 'stale_predecessor', aligned: false }])

    const strictError = captureError(() => planner.plan({
      scope,
      documentId: doc.id,
      canvasId: canvas.meta.id,
      requireConfirmedSeams: true,
    }))
    expect(strictError.code).toBe('HUA_COMPOSE_PLANNER_UNCONFIRMED_SEAM')
    expect(strictError.issues).toMatchObject([{ reason: 'stale_predecessor', itemIndex: 1, shotId: shotId('sh_0002') }])

    // 4. 手工覆写裁剪与叠化会标记接缝为 overridden，同时保留用户编辑。
    node2Stale = false
    const overridden = planner.plan({
      scope,
      documentId: doc.id,
      canvasId: canvas.meta.id,
      outputSize: '1920x1080',
      clipOptions: {
        sh_0001: { dissolveMs: 500 },
        sh_0002: { audio: 'mute' },
      },
    })
    expect(overridden.edl.output.size).toBe('1920x1080')
    expect(overridden.edl.clips[0]?.dissolveMs).toBe(500)
    expect(overridden.edl.clips[1]?.audio).toBe('mute')
    expect(overridden.seams).toMatchObject([{ itemIndex: 1, status: 'overridden', aligned: false }])

    // 5. 跨项目访问分镜或画布统一报 NOT_FOUND。
    const otherProject: DocumentScope = { kind: 'project', id: newProjectId() }
    expect(captureError(() => planner.plan({ scope: otherProject, documentId: doc.id, canvasId: canvas.meta.id })).code)
      .toBe('HUA_COMPOSE_PLANNER_NOT_FOUND')
  })

  it('keeps an already-planned and submitted EDL immutable when upstream versions or storyboard change', async () => {
    const projectId = newProjectId()
    const scope: DocumentScope = { kind: 'project', id: projectId }
    const documents = createFakeDocuments()
    const doc = documents.create(scope, {
      kind: 'storyboard',
      title: '成片分镜',
      content: TWO_SHOT_STORYBOARD,
      author: 'person',
    })

    const canvasId = newCanvasId()
    const planCanvas = createFakePlanCanvas({ id: canvasId, projectId })
    const planGraph: PlanGraph = {
      items: [
        {
          identity: { kind: 'shot', documentId: doc.id, shotId: shotId('sh_0001') },
          inputFingerprint: 'a'.repeat(64),
          nodes: [{
            nodeType: 'video_generation',
            key: PlanNodeKeySchema.parse('sh_0001-video'),
            title: '街角开场',
            model: modelKey,
            params: {},
            prompt: '街角开场',
            bindings: [],
          }],
          edges: [],
          report: { adjustments: [], blockedRefs: [], issues: [] },
        },
        {
          identity: { kind: 'shot', documentId: doc.id, shotId: shotId('sh_0002') },
          inputFingerprint: 'b'.repeat(64),
          nodes: [{
            nodeType: 'video_generation',
            key: PlanNodeKeySchema.parse('sh_0002-video'),
            title: '接续转身',
            model: modelKey,
            params: {},
            prompt: '接续转身',
            bindings: [],
          }],
          edges: [{
            kind: 'continuation',
            source: PlanNodeKeySchema.parse('sh_0001-video'),
            target: PlanNodeKeySchema.parse('sh_0002-video'),
          }],
          report: { adjustments: [], blockedRefs: [], issues: [] },
        },
      ],
    }
    const receipt = planCanvas.insertPlan(
      canvasId,
      { scope, canvasId, expectedFingerprint: planCanvas.fingerprint(canvasId), graph: planGraph },
      { author: 'plan', planRunId: 'plan-run-1' },
    )
    const node1 = receipt.items[0]!.nodes[0]!.nodeId
    const node2 = receipt.items[1]!.nodes[0]!.nodeId

    const task1v1 = newGenTaskId()
    const task1v2 = newGenTaskId()
    const task2v1 = newGenTaskId()
    const m1v1 = newMediaObjectId()
    const m1v2 = newMediaObjectId()
    const m2v1 = newMediaObjectId()
    const outputMediaId = newMediaObjectId()

    const nodeViews = new Map<NodeId, NodeMediaView>([
      [node1, {
        versions: [
          { taskId: task1v1, mediaIds: [m1v1] },
          { taskId: task1v2, mediaIds: [m1v2] },
        ],
        selected: { taskId: task1v1, index: 0 },
      }],
      [node2, {
        versions: [{ taskId: task2v1, mediaIds: [m2v1] }],
      }],
    ])
    planCanvas.editNode(node1, { mediaView: structuredClone(nodeViews.get(node1)!) })
    planCanvas.editNode(node2, { mediaView: structuredClone(nodeViews.get(node2)!) })

    const flows = createFakeFlows({
      mediaView: (_cid, nid) => nodeViews.get(nid),
    })
    const run2 = flows.run(canvasId, { nodeId: node2 }, personOrigin)
    flows.settleNode(run2.id, node2, { status: 'succeeded', genTaskId: task2v1 })

    const mediaStore = new Map<MediaObjectId, ComposePlannerMediaInfo>([
      [m1v1, videoMedia(5000, { fps: 30 })],
      [m1v2, videoMedia(7000, { fps: 30 })],
      [m2v1, videoMedia(4000, { fps: 30 })],
    ])
    const compose = createFakeCompose({
      media: (pid, mid): ComposeMediaInfo | undefined => {
        if (pid !== projectId) return undefined
        const found = mediaStore.get(mid)
        if (!found || found.durationMs === null) return undefined
        return { kind: 'video', durationMs: found.durationMs, status: found.status }
      },
    })

    const canvasService: Pick<CanvasService, 'list' | 'get' | 'read'> = {
      list: () => [{ id: canvasId, title: '主画布', projectId, createdAt: 1, updatedAt: 1 }],
      get: () => ({ id: canvasId, title: '主画布', projectId, createdAt: 1, updatedAt: 1 }),
      read: id => planCanvas.read(id),
    }

    const planner = createComposePlanner({
      documents,
      canvas: canvasService,
      flows,
      media: id => mediaStore.get(id),
    })

    const inputCaptions = [{ startMs: 0, endMs: 3000, text: '初版字幕' }]
    const firstPlan = planner.plan({
      scope,
      documentId: doc.id,
      canvasId,
      planReceipt: receipt,
      captions: inputCaptions,
    })
    expect(firstPlan.edl.clips).toEqual([
      { mediaId: m1v1, inMs: 0, outMs: 5000, audio: 'keep', dissolveMs: 0 },
      { mediaId: m2v1, inMs: 33, outMs: 4000, audio: 'keep', dissolveMs: 0 },
    ])
    const originalSnapshot = structuredClone(firstPlan.edl)

    const initiator = { author: 'person' as const }
    const submitted = await compose.create(projectId, firstPlan.edl, initiator, 'submit-key-1')
    await compose.start(projectId, submitted.taskId)

    // 上游换版、改分镜并篡改调用方入参。
    flows.selectOutput(canvasId, node1, { taskId: task1v2, index: 0 }, personOrigin)
    planCanvas.editNode(node1, { mediaView: structuredClone(nodeViews.get(node1)!) })
    documents.save(doc.id, THREE_SHOT_STORYBOARD, { expectedVersion: 1, author: 'person' })
    inputCaptions[0]!.text = '被外部修改的字幕'

    // 1. 已生成的初版 EDL 不受上游换版和外部入参修改影响。
    expect(firstPlan.edl).toEqual(originalSnapshot)

    // 2. 新规划基于旧版分镜（documentVersion: 1）生成新 EDL，拿到换版后的 m1v2。
    const updatedPlan = planner.plan({
      scope,
      documentId: doc.id,
      documentVersion: 1,
      canvasId,
      planReceipt: receipt,
    })
    expect(updatedPlan.edl.clips[0]?.mediaId).toBe(m1v2)
    expect(updatedPlan.edl.clips[0]?.outMs).toBe(7000)

    // 3. 已提交给 compose 的任务仍绑定原清单：同键传新清单报 KEY_CONFLICT，原任务照常完成。
    await expect(compose.create(projectId, updatedPlan.edl, initiator, 'submit-key-1'))
      .rejects.toMatchObject({ code: 'HUA_COMPOSE_KEY_CONFLICT' })
    const replayed = await compose.create(projectId, originalSnapshot, initiator, 'submit-key-1')
    expect(replayed.taskId).toBe(submitted.taskId)
    expect(replayed.durationMs).toBe(5000 + (4000 - 33))

    compose.settle(projectId, submitted.taskId, { status: 'succeeded', outputMediaId })
    expect(compose.get(projectId, submitted.taskId)).toMatchObject({
      taskId: submitted.taskId,
      status: 'succeeded',
      durationMs: 5000 + (4000 - 33),
      outputMediaId,
    })
  })

  it('mounts via Cordis plugin and reads shot bindings from canvas_plan_projections in huaDb', async () => {
    const fixture = openTestDatabase()
    onTestFinished(fixture.cleanup)
    const { database } = fixture

    const projectId = newProjectId()
    const scope: DocumentScope = { kind: 'project', id: projectId }
    const documents = createFakeDocuments()
    const doc = documents.create(scope, {
      kind: 'storyboard',
      title: '插件分镜',
      content: TWO_SHOT_STORYBOARD,
      author: 'person',
    })

    const canvasHarness = createCanvasHarness()
    const canvas = canvasHarness.addCanvas(projectId)
    const m1 = newMediaObjectId()
    const m2 = newMediaObjectId()
    // 故意不把镜号写进节点标题，验证只能通过 canvas_plan_projections 解析。
    const node1 = canvasHarness.addVideoNode(canvas, '第一段画面', {
      versions: [{ taskId: newGenTaskId(), mediaIds: [m1] }],
    })
    const node2 = canvasHarness.addVideoNode(canvas, '第二段画面', {
      versions: [{ taskId: newGenTaskId(), mediaIds: [m2] }],
    })
    const keyframeNode1 = canvasHarness.addImageNode(canvas, '第一段首帧')

    database.transaction(tx => {
      tx.exec(`CREATE TABLE canvas_plan_projections (
        canvas_id TEXT NOT NULL,
        projection_key TEXT NOT NULL,
        node_id TEXT NOT NULL,
        document_id TEXT NOT NULL,
        input_fingerprint TEXT NOT NULL,
        projected_prompt TEXT,
        output_json TEXT,
        PRIMARY KEY (canvas_id, projection_key)
      )`)
      const insert = `INSERT INTO canvas_plan_projections
        (canvas_id, projection_key, node_id, document_id, input_fingerprint) VALUES (?, ?, ?, ?, ?)`
      // 同一镜同时存在分组行、首帧图行和视频行，只有视频行应参与绑定。
      tx.run(insert, [canvas.meta.id, JSON.stringify([`shot:${doc.id}:sh_0001`, null]), newNodeId(), doc.id, 'a'.repeat(64)])
      tx.run(insert, [canvas.meta.id, JSON.stringify([`shot:${doc.id}:sh_0001`, 'sh_0001-first-frame']), keyframeNode1, doc.id, 'a'.repeat(64)])
      tx.run(insert, [canvas.meta.id, JSON.stringify([`shot:${doc.id}:sh_0001`, 'sh_0001-video']), node1, doc.id, 'a'.repeat(64)])
      tx.run(insert, [canvas.meta.id, JSON.stringify([`shot:${doc.id}:sh_0002`, 'sh_0002-video']), node2, doc.id, 'b'.repeat(64)])
    })

    const rawBindings = readCanvasPlanShotBindings(database, canvas.meta.id, doc.id)
    expect(rawBindings.get(shotId('sh_0001'))).toEqual([keyframeNode1, node1])
    expect(rawBindings.get(shotId('sh_0002'))).toEqual([node2])

    const flows = createFakeFlows({ mediaView: canvasHarness.mediaViewFor })
    const mediaMap = new Map<MediaObjectId, ComposePlannerMediaInfo>([
      [m1, videoMedia(5000)],
      [m2, videoMedia(4000)],
    ])

    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    ctx.provide('huaDb', database)
    ctx.provide('documents', documents)
    ctx.provide('canvas', canvasHarness.service)
    ctx.provide('flows', flows)
    ctx.provide('mediaStore', { get: (id: MediaObjectId) => mediaMap.get(id) })

    const plugin = ctx.plugin(composePlannerPlugin)
    await plugin

    const plan = ctx.composePlanner.plan({ scope })
    expect(plan.documentId).toBe(doc.id)
    expect(plan.canvasId).toBe(canvas.meta.id)
    expect(plan.edl.clips.map(clip => clip.mediaId)).toEqual([m1, m2])
    expect(plan.shots.map(shot => shot.nodeId)).toEqual([node1, node2])
  })

  it('直接从画布选片时优先遵循接续关系，分叉与独立镜头按左到右、上到下稳定排序，并为同名镜头编号', () => {
    const canvasHarness = createCanvasHarness()
    const canvas = canvasHarness.addCanvas(undefined, '手动画布')
    const makeVideo = (title: string, x: number, y: number, mediaId: MediaObjectId): CanvasNode => ({
      id: newNodeId(),
      createdBy: 'person',
      frame: { position: { x, y } },
      data: {
        nodeType: 'video_generation',
        title,
        prompt: title,
        model: modelKey,
        params: {},
        mediaSlots: {},
        mediaView: { versions: [{ taskId: newGenTaskId(), mediaIds: [mediaId] }] },
      },
    })
    const m1 = newMediaObjectId()
    const m2a = newMediaObjectId()
    const m2b = newMediaObjectId()
    const m3 = newMediaObjectId()
    const mIndLeft = newMediaObjectId()
    const mIndRight = newMediaObjectId()

    // 故意将第一镜放在偏右下方，接续后继放在左侧并形成上下分叉，另加独立镜头检验拓扑不拆链与坐标排序。
    const shot1 = makeVideo('生成视频', 600, 420, m1)
    const branchTop = makeVideo('生成视频', 200, 120, m2a)
    const branchTopNext = makeVideo('收尾特写', 900, 120, m3)
    const branchBottom = makeVideo('生成视频', 200, 520, m2b)
    const indLeft = makeVideo('独立开场', 80, 300, mIndLeft)
    const indRight = makeVideo('独立过渡', 720, 80, mIndRight)

    const edges: CanvasEdge[] = [
      { id: newEdgeId(), kind: 'continuation', source: shot1.id, target: branchTop.id },
      { id: newEdgeId(), kind: 'continuation', source: branchTop.id, target: branchTopNext.id },
      { id: newEdgeId(), kind: 'continuation', source: shot1.id, target: branchBottom.id },
    ]
    const mediaMap = new Map<MediaObjectId, ComposePlannerMediaInfo>([
      [m1, videoMedia(4000)],
      [m2a, videoMedia(3000)],
      [m2b, videoMedia(3500)],
      [m3, videoMedia(2500)],
      [mIndLeft, videoMedia(2000)],
      [mIndRight, videoMedia(2200)],
    ])

    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    ctx.provide('canvas', canvasHarness.service)
    ctx.provide('mediaStore', { get: (id: MediaObjectId) => mediaMap.get(id) })
    ctx.provide('composePlanner', {
      plan() {
        throw new Error('fromCanvas should not read storyboard planner')
      },
    })

    // 模拟 Y.Map 重启前后不同的遍历顺序，每次 planCut 结果完全一致。
    const permutations = [
      [branchBottom, indRight, branchTopNext, shot1, indLeft, branchTop],
      [shot1, branchTop, branchTopNext, branchBottom, indLeft, indRight],
      [branchTop, branchBottom, shot1, branchTopNext, indRight, indLeft],
    ]
    for (const nodes of permutations) {
      canvas.nodes = [...nodes]
      canvas.edges = [...edges].reverse()
      expect(orderCanvasComposeNodes({ nodes: canvas.nodes, edges: canvas.edges }).map(node => node.id)).toEqual([
        indLeft.id,
        shot1.id,
        branchTop.id,
        branchTopNext.id,
        branchBottom.id,
        indRight.id,
      ])
      const planned = planCut(ctx, { scope: { kind: 'canvas', id: canvas.meta.id }, canvasId: canvas.meta.id, fromCanvas: true })
      expect(planned.edl.clips.map(clip => clip.mediaId)).toEqual([mIndLeft, m1, m2a, m3, m2b, mIndRight])
      expect(planned.shots.map(shot => shot.title)).toEqual([
        '独立开场',
        '生成视频 1',
        '生成视频 2',
        '收尾特写',
        '生成视频 3',
        '独立过渡',
      ])
    }
    expect(disambiguateShotTitles(['生成视频 1', '生成视频', '生成视频', '  '])).toEqual([
      '生成视频 1',
      '生成视频 2',
      '生成视频 3',
      undefined,
    ])
  })
})
