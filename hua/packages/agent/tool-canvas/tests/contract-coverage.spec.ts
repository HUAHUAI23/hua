import { dirname, join } from 'node:path'
import { realpath } from 'node:fs/promises'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import WorkspaceRegistry, { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as kit from '@hua/agent-kit'
import type { CanvasCropImageInput, CanvasOp } from '@hua/canvas'
import * as canvasYjs from '@hua/canvas-yjs'
import {
  DocumentIdSchema,
  EdgeInitSchema,
  ModelKeySchema,
  NodeFrameSchema,
  NodeInitSchema,
  NodePatchSchema,
} from '@hua/contracts'
import { openTestDatabase } from '@hua/db'
import * as generation from '@hua/generation'
import { newCanvasId, newGenTaskId, newMediaObjectId, newNodeId, newProjectId, uuidv7 } from '@hua/ids'
import { GOOGLE_GENAI_MODEL_SPECS, VOLCENGINE_ARK_MODEL_SPECS } from '@hua/model-catalog'
import { assert, describe, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { createFakeStoryAssets } from '@hua/story-assets'
import * as toolCanvas from '../src/index.ts'
import { deriveMergedObjectSpecFromZod, extractContractFields } from '../src/index.ts'

/**
 * Operations outside this package’s canvas tools and the owner of any separate coverage.
 */
export const EXCLUDED_CANVAS_OPS = {
  set_generation_default: '默认值由 @hua/tool-generate 的 canvas_set_default 写入，该包测试校验模型、参数和按类型清除。',
  ensure_section: '仅为旧画布兼容保留，不再为分集创建分区。',
  insert_section_nodes: '旧分区按普通分组操作。',
  replace_text_range: '预留的基于 baseSeq 的 UTF-16 文本区间操作（当前 Host stageOperations 未开放执行）；界面与 Agent 均通过 update_node 修改文本与提示词，由 Host 在 Y.Text 中原位写入并归入各自来源的撤销栈。',
} as const satisfies Partial<Record<CanvasOp['op'], string>>

type OpenCanvasOp = Exclude<CanvasOp['op'], keyof typeof EXCLUDED_CANVAS_OPS>

const EXPECTED_OPEN_CANVAS_OPS: Readonly<Record<OpenCanvasOp, true>> = {
  add_node: true,
  update_node: true,
  remove_node: true,
  connect: true,
  disconnect: true,
  group: true,
  attach_to_group: true,
  ungroup: true,
  move: true,
}

/**
 * Contract fields that are intentionally not directly writable as raw Agent parameters, with explicit rationale.
 */
export const EXCLUDED_CONTRACT_FIELDS: Readonly<Record<string, string>> = {
  'NodeInit.image_generation.assetVariantId': '助手通过 prepare_asset_node 按资产或造型引用定位或新建参考图节点，由 Host 解析并绑定目标造型，不通过 canvas_add_nodes 直接填写造型 ID。',
  'NodeFrame.parentId': '节点分组归属必须经 canvas_group、canvas_ungroup、canvas_move_nodes(detach: true) 维护，禁止裸写 frame.parentId 以免破坏分组嵌套不变量。',
}

/** Verify that every item in `allItems` is either covered by an Agent test case or documented in `exclusions` (never neither, never both). */
function assertContractCoverage(
  category: string,
  allItems: readonly string[],
  covered: ReadonlySet<string>,
  exclusions: Readonly<Record<string, string>>,
): void {
  const missing: string[] = []
  const overlapping: string[] = []
  const emptyReasons: string[] = []

  for (const [excluded, reason] of Object.entries(exclusions)) {
    if (reason.trim().length < 10) emptyReasons.push(excluded)
  }

  for (const item of allItems) {
    const hasCase = covered.has(item)
    const hasExclusion = Object.hasOwn(exclusions, item)
    if (hasCase && hasExclusion) overlapping.push(item)
    if (!hasCase && !hasExclusion) missing.push(item)
  }

  if (emptyReasons.length || overlapping.length || missing.length) {
    throw new Error(
      `${category} contract coverage failure: `
      + `missing=[${missing.join(', ')}] `
      + `overlapping=[${overlapping.join(', ')}] `
      + `emptyReasons=[${emptyReasons.join(', ')}]`,
    )
  }
}

async function mountCanvasHost() {
  const ctx = new Context()
  const { database, cleanup, path } = openTestDatabase()
  onTestFinished(async () => {
    try {
      await ctx.fiber.dispose()
    } finally {
      cleanup()
    }
  })
  ctx.provide('huaDb', database)
  ctx.provide('mediaStore', {
    registerOwnerKind: () => () => {},
    registerOwnerScope: () => () => {},
    unref: () => {},
    restore: () => {},
  })
  await mountAgentLoopTestDependencies(ctx, { tools: { mode: 'native' } })
  await ctx.plugin(kit)
  ctx.provide('storyAssets', createFakeStoryAssets())
  await ctx.plugin(canvasYjs)
  await ctx.plugin(generation)
  for (const spec of [...GOOGLE_GENAI_MODEL_SPECS, ...VOLCENGINE_ARK_MODEL_SPECS]) {
    ctx.generation.models.register(spec)
  }
  const harness = await mountAgentLoopTestHarness(ctx)
  return { ctx, harness, root: dirname(path) }
}

async function createCanvasToolHost(sessionName = 'canvas-contract-session', bind = true) {
  const { ctx, harness } = await mountCanvasHost()
  const agent = await harness.create(SessionId(sessionName))
  await agent.ctx.plugin(toolCanvas)
  const canvasMeta = ctx.canvas.create({ title: '契约覆盖画布' })
  if (bind) ctx.canvas.bindSession(canvasMeta.id, agent.session.id)

  let callCounter = 0
  const call = (name: string, args: Record<string, unknown>, customCallId?: string) => {
    callCounter += 1
    const id = ToolCallId(customCallId ?? `call-${callCounter}`)
    return executeModelToolFixture(ctx, {
      agent,
      name,
      callId: id,
      arguments: args,
      signal: new AbortController().signal,
    })
  }

  return { ctx, harness, agent, canvasId: canvasMeta.id, call }
}

describe('contract derivation & full operation/field coverage gate', () => {
  it('describes group execution and image editing within the three-sentence limit of AGT-TOOLS §3', async () => {
    const { ctx, agent } = await createCanvasToolHost('tool-desc-budget')
    const canvasTools = ctx.tools.getAll(agent).filter(tool => tool.name.startsWith('canvas_'))
    expect(ctx.tools.get('canvas_read', agent)?.description).toMatch(/check_visual_inputs.*createdBy=plan.*documentId.*shotIds/)
    expect(ctx.tools.get('canvas_group', agent)?.description).toMatch(/node_group.*groupId.*flow_run.*嵌套/)
    const update = ctx.tools.get('canvas_update_node', agent)?.description
    expect(update).toMatch(/patch.*crop.*annotate.*collage.*四选一/)
    expect(update).toMatch(/标注.*默认.*原图/)
    expect(update).toMatch(/不触发生成.*生成.*权限.*批准/)
    expect(canvasTools.map(tool => tool.name).sort()).toEqual([
      'canvas_add_nodes',
      'canvas_connect',
      'canvas_disconnect',
      'canvas_group',
      'canvas_move_nodes',
      'canvas_read',
      'canvas_remove_nodes',
      'canvas_select_output',
      'canvas_ungroup',
      'canvas_update_node',
    ])
    for (const tool of canvasTools) {
      const sentences = tool.description.split(/[。！？]/u).map(part => part.trim()).filter(Boolean)
      expect(sentences.length, `${tool.name}: ${tool.description}`).toBeLessThanOrEqual(3)
    }
  })

  it('validates annotation marks and saves them through the shared Host service', async () => {
    const { ctx, canvasId, call } = await createCanvasToolHost('annotation-contract')
    const nodeId = newNodeId()
    const annotate = [{ kind: 'text', text: '改成蓝色', size: 1, color: '#ef3038', points: [{ x: 0.4, y: 0.2 }] }]
    const annotateImage = vi.spyOn(ctx.canvas, 'annotateImage').mockResolvedValue({
      canvasId, seq: 1, nodeId, sourceNodeId: nodeId, sourceMediaId: newMediaObjectId(), mediaId: newMediaObjectId(),
      width: 120, height: 90, rect: { x: 0, y: 0, width: 120, height: 90 }, versionNumber: 2,
    })
    expect((await call('canvas_update_node', { nodeId, annotate })).isError).toBe(false)
    expect(annotateImage.mock.calls[0]?.[0]).toEqual({ canvasId, nodeId, marks: annotate })
    expect((await call('canvas_update_node', { nodeId, annotate: [] })).isError).toBe(true)
    expect((await call('canvas_update_node', { nodeId, annotate, crop: { aspect: '1:1' } })).isError).toBe(true)
    expect(annotateImage).toHaveBeenCalledOnce()
  })

  it('forwards every crop option to the bound canvas and leaves source media selection to the Host', async () => {
    const { ctx, canvasId, call } = await createCanvasToolHost('crop-contract')
    const nodeId = newNodeId()
    const rect = { x: 8, y: 12, width: 320, height: 240 }
    const crop = {
      aspect: '4:3',
      position: 'top',
      rect,
      asNewNode: true,
    } satisfies Required<Omit<CanvasCropImageInput, 'canvasId' | 'nodeId' | 'sourceMediaId'>>
    const sourceMediaId = newMediaObjectId()
    const cropImage = vi.spyOn(ctx.canvas, 'cropImage').mockResolvedValue({
      canvasId, seq: 1, nodeId: newNodeId(), sourceNodeId: nodeId, sourceMediaId,
      mediaId: newMediaObjectId(), width: rect.width, height: rect.height, rect, versionNumber: 1, createdNode: true,
    })

    expect((await call('canvas_update_node', { nodeId, crop })).isError).toBe(false)
    expect(cropImage.mock.calls[0]?.[0]).toStrictEqual({ canvasId, nodeId, ...crop })
    expect((await call('canvas_update_node', { nodeId, crop: { ...crop, sourceMediaId } })).isError).toBe(true)
    expect(cropImage).toHaveBeenCalledOnce()
  })

  it('automatically derives newly added union node types and fields without hardcoded whitelists', () => {
    const ExtendedInitSchema = z.discriminatedUnion('nodeType', [
      ...NodeInitSchema.options,
      z.strictObject({
        nodeType: z.literal('audio_generation'),
        title: z.string().min(1),
        voiceId: z.string().min(1),
        tempoBpm: z.number().int().positive().optional(),
      }),
    ])
    const derived = deriveMergedObjectSpecFromZod(ExtendedInitSchema, {
      discriminator: 'nodeType',
      optionalKeys: ['nodeType'],
    })
    expect(derived.properties.nodeType).toEqual({
      type: 'string',
      enum: ['image_generation', 'video_generation', 'text', 'local_upload', 'document_ref', 'audio_generation'],
    })
    expect(derived.properties.voiceId).toEqual({ type: 'string' })
    expect(derived.properties.tempoBpm).toEqual({ type: 'integer' })

    expect(() => {
      assertContractCoverage(
        'ExtendedInit',
        extractContractFields(ExtendedInitSchema, 'nodeType').map(field => `NodeInit.${field}`),
        new Set(['NodeInit.text.title', 'NodeInit.text.text']),
        {},
      )
    }).toThrow(/NodeInit\.audio_generation\.voiceId/)
  })

  it('covers every CanvasOp and every editable field in NodeInit, NodePatch, NodeFrame and EdgeInit or states an explicit exclusion reason', async () => {
    const { ctx, canvasId, call } = await createCanvasToolHost('full-contract-coverage')
    const observedOps = new Set<CanvasOp['op']>()
    const observedFields = new Set<string>()

    const originalApply = ctx.canvas.apply.bind(ctx.canvas)
    vi.spyOn(ctx.canvas, 'apply').mockImplementation((id, ops, origin) => {
      for (const op of ops) {
        observedOps.add(op.op)
        if (op.op === 'add_node') {
          for (const [key, value] of Object.entries(op.node)) {
            if (key !== 'nodeType' && value !== undefined) {
              observedFields.add(`NodeInit.${op.node.nodeType}.${key}`)
            }
          }
          if (op.frame) {
            for (const [key, value] of Object.entries(op.frame)) {
              if (value !== undefined) observedFields.add(`NodeFrame.${key}`)
            }
          }
        } else if (op.op === 'update_node') {
          for (const [key, value] of Object.entries(op.patch)) {
            if (key !== 'nodeType' && value !== undefined) {
              observedFields.add(`NodePatch.${op.patch.nodeType}.${key}`)
            }
          }
        } else if (op.op === 'move') {
          for (const frame of Object.values(op.frames)) {
            for (const [key, value] of Object.entries(frame)) {
              if (value !== undefined) observedFields.add(`NodeFrame.${key}`)
            }
          }
        } else if (op.op === 'connect' && 'edge' in op) {
          for (const [key, value] of Object.entries(op.edge)) {
            if (key !== 'kind' && value !== undefined) {
              observedFields.add(`EdgeInit.${op.edge.kind}.${key}`)
            }
          }
        }
      }
      return originalApply(id, ops, origin)
    })

    const imageModel = GOOGLE_GENAI_MODEL_SPECS.find(spec => spec.kind === 'image')
    const videoModel = GOOGLE_GENAI_MODEL_SPECS.find(spec => spec.kind === 'video')
    assert.isDefined(imageModel)
    assert.isDefined(videoModel)
    const directMediaA = newMediaObjectId()
    const directMediaB = newMediaObjectId()
    const uploadMedia = newMediaObjectId()
    const docIdA = DocumentIdSchema.parse(uuidv7())
    const docIdB = DocumentIdSchema.parse(uuidv7())

    const addBatch = await call('canvas_add_nodes', {
      nodes: [
        {
          nodeType: 'image_generation',
          title: '首帧图',
          prompt: '雨夜灯塔',
          model: String(imageModel.key),
          params: { aspectRatio: '16:9' },
          mediaSlots: { inputImages: [{ source: { type: 'media_object', mediaObjectId: directMediaA } }] },
        },
        {
          nodeType: 'video_generation',
          title: '第一镜',
          prompt: '海浪拍岸',
          model: String(videoModel.key),
          params: { aspectRatio: '16:9', resolution: '720p', durationSeconds: 4 },
          mediaSlots: { firstFrame: [{ source: { type: 'media_object', mediaObjectId: directMediaA } }] },
        },
        {
          nodeType: 'video_generation',
          title: '第二镜',
          prompt: '镜头拉远',
          model: String(videoModel.key),
          params: { aspectRatio: '16:9', resolution: '720p', durationSeconds: 8 },
        },
      ],
    })
    expect(addBatch.isError).toBe(false)
    if (addBatch.isError) throw new Error(addBatch.error.message)

    const addRootBatch = await call('canvas_add_nodes', {
      nodes: [
        {
          nodeType: 'text',
          title: '导演备注',
          text: '冷色调雨夜氛围',
          frame: { position: { x: 40, y: 80 }, size: { width: 280, height: 180 } },
        },
        {
          nodeType: 'local_upload',
          title: '参考原图',
          media: { mediaObjectId: uploadMedia, kind: 'image', mimeType: 'image/png', name: 'ref.png', width: 512, height: 512 },
        },
        {
          nodeType: 'document_ref',
          title: '第一集分镜稿',
          documentId: docIdA,
        },
      ],
    })
    expect(addRootBatch.isError).toBe(false)
    if (addRootBatch.isError) throw new Error(addRootBatch.error.message)

    expect((await call('canvas_read', {})).isError).toBe(false)
    const snapshot1 = ctx.canvas.read(canvasId)
    const byTitle = (title: string) => {
      const found = snapshot1.nodes.find(node => node.data.title === title)
      assert.isDefined(found)
      return found.id
    }
    const imgId = byTitle('首帧图')
    const vid1Id = byTitle('第一镜')
    const vid2Id = byTitle('第二镜')
    const txtId = byTitle('导演备注')
    const uploadId = byTitle('参考原图')
    const docNodeId = byTitle('第一集分镜稿')

    const flowGrouped = await call('canvas_group', { nodeIds: [txtId, uploadId], kind: 'flow_group', title: '素材流程组' })
    expect(flowGrouped.isError).toBe(false)
    if (flowGrouped.isError) throw new Error(flowGrouped.error.message)
    const flowGroupId = (flowGrouped.value as { groupId: string }).groupId

    expect((await call('canvas_move_nodes', { moves: [{ nodeId: txtId }], detach: true })).isError).toBe(false)
    expect((await call('canvas_group', { groupId: flowGroupId, nodeIds: [txtId] })).isError).toBe(false)
    expect((await call('canvas_update_node', {
      nodeId: flowGroupId,
      patch: { nodeType: 'flow_group', title: '已命名流程组' },
    })).isError).toBe(false)
    expect((await call('canvas_ungroup', { groupIds: [flowGroupId] })).isError).toBe(false)

    const nodeGrouped = await call('canvas_group', { nodeIds: [txtId, uploadId], kind: 'node_group', title: '视觉整理组' })
    expect(nodeGrouped.isError).toBe(false)
    if (nodeGrouped.isError) throw new Error(nodeGrouped.error.message)
    const nodeGroupId = (nodeGrouped.value as { groupId: string }).groupId

    expect((await call('canvas_update_node', {
      nodeId: nodeGroupId,
      patch: { nodeType: 'node_group', title: '已命名节点组' },
    })).isError).toBe(false)
    expect((await call('canvas_ungroup', { groupIds: [nodeGroupId] })).isError).toBe(false)

    const connected = await call('canvas_connect', {
      edges: [
        { kind: 'media', source: uploadId, target: vid2Id, targetSlot: 'referenceImages' },
        { kind: 'continuation', source: vid1Id, target: vid2Id },
        { kind: 'reference', source: docNodeId, target: vid1Id },
      ],
    })
    expect(connected.isError).toBe(false)
    if (connected.isError) throw new Error(connected.error.message)
    const createdEdges = (connected.value as { edges: { id?: string }[] }).edges
    expect(createdEdges).toHaveLength(3)
    const firstEdgeId = createdEdges[0]?.id
    assert.isDefined(firstEdgeId)

    expect((await call('canvas_disconnect', { edgeIds: [firstEdgeId] })).isError).toBe(false)

    expect((await call('canvas_update_node', {
      nodeId: imgId,
      patch: {
        nodeType: 'image_generation',
        title: '首帧图（改）',
        prompt: '暴雨夜灯塔暖光',
        model: String(imageModel.key),
        params: { aspectRatio: '1:1' },
        mediaSlots: { inputImages: [{ source: { type: 'media_object', mediaObjectId: directMediaB } }] },
      },
    })).isError).toBe(false)

    expect((await call('canvas_update_node', {
      nodeId: vid1Id,
      patch: {
        nodeType: 'video_generation',
        title: '第一镜（改）',
        prompt: '慢镜头海浪拍打礁石',
        model: String(videoModel.key),
        params: { aspectRatio: '16:9', resolution: '1080p', durationSeconds: 8 },
        mediaSlots: {
          firstFrame: [{ source: { type: 'media_object', mediaObjectId: directMediaB } }],
          lastFrame: [{ source: { type: 'media_object', mediaObjectId: directMediaA } }],
        },
      },
    })).isError).toBe(false)

    expect((await call('canvas_update_node', {
      nodeId: txtId,
      patch: { nodeType: 'text', title: '导演备注（改）', text: '增加海雾层次' },
    })).isError).toBe(false)

    expect((await call('canvas_update_node', {
      nodeId: uploadId,
      patch: {
        nodeType: 'local_upload',
        title: '替换后素材',
        media: { mediaObjectId: directMediaB, kind: 'image', mimeType: 'image/jpeg', name: 'new.jpg' },
      },
    })).isError).toBe(false)
    expect((await call('canvas_update_node', {
      nodeId: uploadId,
      patch: { nodeType: 'local_upload', selectedUpload: 0 },
    })).isError).toBe(false)
    expect(ctx.canvas.read(canvasId).nodes.find(node => node.id === uploadId)?.data).toMatchObject({
      media: { mediaObjectId: uploadMedia },
    })

    expect((await call('canvas_update_node', {
      nodeId: docNodeId,
      patch: { nodeType: 'document_ref', title: '第二版分镜稿', documentId: docIdB },
    })).isError).toBe(false)

    const imgTaskId = newGenTaskId()
    const vidTaskId = newGenTaskId()
    const latestSnap = ctx.canvas.read(canvasId)
    const imgNode = latestSnap.nodes.find(node => node.id === imgId)
    const vidNode = latestSnap.nodes.find(node => node.id === vid1Id)
    assert.isDefined(imgNode)
    assert.isDefined(vidNode)
    if (imgNode.data.nodeType === 'image_generation' && vidNode.data.nodeType === 'video_generation') {
      ctx.canvasYjs.transact(canvasId, { author: 'plan', planRunId: 'seed-outputs' }, [
        {
          kind: 'write_node',
          node: { ...imgNode, data: { ...imgNode.data, mediaView: { versions: [{ taskId: imgTaskId, mediaIds: [directMediaA, directMediaB] }] } } },
        },
        {
          kind: 'write_node',
          node: { ...vidNode, data: { ...vidNode.data, mediaView: { versions: [{ taskId: vidTaskId, mediaIds: [newMediaObjectId()] }] } } },
        },
      ])
    }
    expect((await call('canvas_select_output', {
      selections: [
        { nodeId: imgId, selectedOutput: { taskId: imgTaskId, index: 1 } },
        { nodeId: vid1Id, selectedOutput: { taskId: vidTaskId, index: 0 } },
      ],
    })).isError).toBe(false)

    expect((await call('canvas_move_nodes', {
      moves: [
        { nodeId: vid1Id, position: { x: 520, y: 360 }, size: { width: 440, height: 320 } },
        { nodeId: docNodeId, position: { x: 40, y: 420 } },
      ],
    })).isError).toBe(false)

    expect((await call('canvas_remove_nodes', { nodeIds: [docNodeId] })).isError).toBe(false)

    const allCanvasOps: readonly CanvasOp['op'][] = [
      ...(Object.keys(EXPECTED_OPEN_CANVAS_OPS) as OpenCanvasOp[]),
      ...(Object.keys(EXCLUDED_CANVAS_OPS) as (keyof typeof EXCLUDED_CANVAS_OPS)[]),
    ]
    assertContractCoverage('CanvasOp', allCanvasOps, observedOps, EXCLUDED_CANVAS_OPS)

    const allContractFields = [
      ...extractContractFields(NodeInitSchema, 'nodeType').map(field => `NodeInit.${field}`),
      ...extractContractFields(NodePatchSchema, 'nodeType').map(field => `NodePatch.${field}`),
      ...extractContractFields(NodeFrameSchema).map(field => `NodeFrame.${field}`),
      ...extractContractFields(EdgeInitSchema, 'kind').map(field => `EdgeInit.${field}`),
    ]
    assertContractCoverage('CanvasContracts', allContractFields, observedFields, EXCLUDED_CONTRACT_FIELDS)
  })
})

describe('registered model validation, media slot roles (#795) and concurrent person/agent editing', () => {
  it('maps Seedream pixel presets to every compatible Google model and back', async () => {
    const { call, canvasId, ctx } = await createCanvasToolHost()
    const seedream = VOLCENGINE_ARK_MODEL_SPECS.find(spec => spec.key.includes('seedream-5-0-pro'))!
    const google = GOOGLE_GENAI_MODEL_SPECS.filter(spec => spec.kind === 'image' && spec.ui?.frame?.resolutions.some(item => item.value === '2K'))
    expect(google.length).toBeGreaterThanOrEqual(3)
    for (const image of google) {
      const pixels = { model: seedream.key, params: { size: '2816x1584' } }
      const split = { model: image.key, params: { imageSize: '2K', aspectRatio: '16:9' } }
      for (const [choice, target] of [[pixels, split], [split, pixels]] as const) {
        ctx.canvas.apply(canvasId, [{ op: 'set_generation_default', kind: 'image', choice }], { author: 'person', clientId: 'test' })
        const result = await call('canvas_add_nodes', { userOverride: true,
          nodes: [{ nodeType: 'image_generation', title: '桥', prompt: '晚霞', model: target.model }] })
        expect(result.isError).toBe(false)
        expect(ctx.canvas.read(canvasId).nodes.at(-1)?.data).toMatchObject(target)
      }
    }
  })

  it('accepts automatic timing separately from positive seconds on every Seedance model', async () => {
    const { call } = await createCanvasToolHost()
    const nodes = VOLCENGINE_ARK_MODEL_SPECS.filter(spec => spec.kind === 'video').map(spec => ({
      nodeType: 'video_generation', title: '街景', prompt: '雨', model: spec.key, params: { durationSeconds: -1 },
    }))
    const result = await call('canvas_add_nodes', { nodes })
    expect(result.isError).toBe(false)
    expect(JSON.stringify(result.value)).toContain('自动（-1）')
  })

  it('accepts automatic edit timing on both Seedance 2.5 models and rejects seconds before writing', async () => {
    const { call, canvasId, ctx } = await createCanvasToolHost()
    const models = VOLCENGINE_ARK_MODEL_SPECS.filter(spec => spec.key.includes('seedance-2-5'))
    expect(models).toHaveLength(2)
    for (const { key: model } of models) {
      const add = (durationSeconds: number) => call('canvas_add_nodes', { nodes: [{
        nodeType: 'video_generation', title: '改镜', prompt: '日落', model, params: { durationSeconds, omniReferenceTaskType: 'edit' },
      }] })
      expect((await add(8)).error?.message).toContain('自动（-1）')
      expect((await add(-1)).isError).toBe(false)
    }
    expect(ctx.canvas.read(canvasId).nodes).toHaveLength(2)
  })

  it('fills the saved frame, separates shot duration and reports explicit overrides without changing defaults', async () => {
    const { call, canvasId, ctx } = await createCanvasToolHost()
    const models = VOLCENGINE_ARK_MODEL_SPECS.filter(item => item.kind === 'video')
    const model = models[0]!.key
    const alternate = models[1]!.key
    const params = { durationSeconds: 8, ratio: '9:16', resolution: '480p' }
    const origin = { author: 'person', clientId: 'one' } as const
    const op = { op: 'set_generation_default', kind: 'video', choice: { model, params } } as const
    ctx.canvas.apply(canvasId, [op], origin)
    const add = { title: '船', nodeType: 'video_generation', prompt: '靠岸' }
    const result = await call('canvas_add_nodes', { nodes: [add, { ...add, params: { durationSeconds: 5 } }] })
    expect(JSON.stringify(result.value)).toContain('可选时长')
    const nodes = ctx.canvas.read(canvasId).nodes.map(node => node.data)
    for (const extra of [{}, { durationSeconds: 5 }]) {
      expect(nodes).toContainEqual(expect.objectContaining({ model, params: { resolution: '480p', ratio: '9:16', ...extra } }))
    }
    const nodesWithOverride = [{ ...add, model: alternate }]
    expect((await call('canvas_add_nodes', { nodes: nodesWithOverride })).isError).toBe(true)
    const changed = await call('canvas_add_nodes', { nodes: nodesWithOverride, userOverride: true })
    expect(JSON.stringify(changed.value)).toContain(alternate)
    expect(ctx.canvas.read(canvasId).nodes.map(node => node.data)).toContainEqual(expect.objectContaining({
      model: alternate, params: { resolution: '480p', ratio: '9:16' },
    }))
    expect((await call('canvas_read', {})).value).toMatchObject({ generationDefaults: { video: { model, params } } })
    const invalid = await call('canvas_add_nodes', { nodes: [{ ...add, params: { durationSeconds: 300 } }] })
    expect(invalid.error?.message).toContain('可选时长')
    ctx.canvas.apply(canvasId, [{ ...op, choice: { model: 'removed', params } }], origin)
    expect((await call('canvas_add_nodes', { nodes: [add] })).error?.message).toContain('请用户重新选择')
    expect(ctx.canvas.read(canvasId).nodes).toHaveLength(3)
  })

  it('validates video models and parameters against registered ModelSpecs and returns actionable fix guidance', async () => {
    const { call } = await createCanvasToolHost('video-param-validation')
    const veo = GOOGLE_GENAI_MODEL_SPECS.find(spec => spec.kind === 'video')
    const imageSpec = GOOGLE_GENAI_MODEL_SPECS.find(spec => spec.kind === 'image')
    assert.isDefined(veo)
    assert.isDefined(imageSpec)

    const unknownModel = await call('canvas_add_nodes', {
      nodes: [{ nodeType: 'video_generation', title: '镜头', model: 'video/unknown/nonexistent', prompt: '日落海面' }],
    })
    expect(unknownModel.isError).toBe(true)
    if (unknownModel.isError) {
      expect(unknownModel.error.info?.code).toBe('HUA_GEN_MODEL_NOT_FOUND')
      expect(unknownModel.error.message).toContain(String(veo.key))
    }

    const wrongKind = await call('canvas_add_nodes', {
      nodes: [{ nodeType: 'video_generation', title: '镜头', model: String(imageSpec.key), prompt: '日落海面' }],
    })
    expect(wrongKind.isError).toBe(true)
    if (wrongKind.isError) {
      expect(wrongKind.error.info?.code).toBe('HUA_GEN_UNSUPPORTED')
      expect(wrongKind.error.message).toContain(String(veo.key))
    }

    const badParams = await call('canvas_add_nodes', {
      nodes: [{
        nodeType: 'video_generation',
        title: '镜头',
        model: String(veo.key),
        prompt: '日落海面',
        params: { resolution: '1080p', durationSeconds: 4 },
      }],
    })
    expect(badParams.isError).toBe(true)
    if (badParams.isError) {
      expect(badParams.error.info?.code).toBe('HUA_GEN_INVALID_CONFIG')
      expect(badParams.error.message).toContain('可选时长（秒）8')
      expect(badParams.error.message).not.toContain('4、6')
    }

    const validAdd = await call('canvas_add_nodes', {
      nodes: [{
        nodeType: 'video_generation',
        title: '镜头',
        model: String(veo.key),
        prompt: '日落海面',
        params: { resolution: '720p', durationSeconds: 4 },
      }],
    })
    expect(validAdd.isError).toBe(false)
    if (validAdd.isError) throw new Error(validAdd.error.message)
    const firstAdded = (validAdd.value as { nodes: { id: string }[] }).nodes[0]
    assert.isDefined(firstAdded)

    const badUpdate = await call('canvas_update_node', {
      nodeId: firstAdded.id,
      patch: { params: { unknownField: 123 } },
    })
    expect(badUpdate.isError).toBe(true)
    if (badUpdate.isError) {
      expect(badUpdate.error.info?.code).toBe('HUA_GEN_INVALID_CONFIG')
      expect(badUpdate.error.message).toContain('aspectRatio')
    }
  })

  it('keeps titles and prompts editable when the node model is no longer registered', async () => {
    const { ctx, canvasId, call } = await createCanvasToolHost('outdated-model')
    const { created } = ctx.canvas.apply(canvasId, [{
      op: 'add_node',
      tempId: 'video',
      node: { nodeType: 'video_generation', title: '旧镜头', model: ModelKeySchema.parse('video/removed/v1'), params: { legacy: true } },
    }], { author: 'person', clientId: 'person-1' })
    const nodeId = created.video
    assert.isDefined(nodeId)

    expect((await call('canvas_update_node', { nodeId, patch: { title: '新镜头', prompt: '日落海面' } })).isError).toBe(false)
    expect(ctx.canvas.read(canvasId).nodes[0]?.data).toMatchObject({ title: '新镜头', prompt: '日落海面', params: { legacy: true } })
    const badParams = await call('canvas_update_node', { nodeId, patch: { params: { durationSeconds: 4 } } })
    expect(badParams.isError && badParams.error.info?.code).toBe('HUA_GEN_MODEL_NOT_FOUND')
  })

  it('switches media purpose across firstFrame, lastFrame and referenceImages and preserves undo & concurrent person edits', async () => {
    const { ctx, canvasId, call } = await createCanvasToolHost('media-purpose-and-concurrency')
    const veo = GOOGLE_GENAI_MODEL_SPECS.find(spec => spec.kind === 'video')
    assert.isDefined(veo)
    const imgMedia = newMediaObjectId()

    const created = await call('canvas_add_nodes', {
      nodes: [
        {
          nodeType: 'local_upload',
          title: '角色立绘',
          media: { mediaObjectId: imgMedia, kind: 'image', mimeType: 'image/png' },
        },
        {
          nodeType: 'video_generation',
          title: '码头镜头',
          model: String(veo.key),
          prompt: '角色转身看向灯塔',
          params: { resolution: '720p', durationSeconds: 6 },
        },
        {
          nodeType: 'text',
          title: '场记',
          text: '第一版场记',
        },
      ],
    }, 'add-initial')
    expect(created.isError).toBe(false)
    if (created.isError) throw new Error(created.error.message)
    const addedNodes = (created.value as { nodes: { id: string }[] }).nodes
    const uploadNode = addedNodes[0]?.id
    const videoNode = addedNodes[1]?.id
    const noteNode = addedNodes[2]?.id
    assert.isDefined(uploadNode)
    assert.isDefined(videoNode)
    assert.isDefined(noteNode)

    const firstConnect = await call('canvas_connect', {
      edges: [{ kind: 'media', source: uploadNode, target: videoNode, targetSlot: 'firstFrame' }],
    }, 'connect-first')
    expect(firstConnect.isError).toBe(false)

    const readResult = await call('canvas_read', { nodeIds: [videoNode], depth: 'full' })
    expect(readResult.isError).toBe(false)
    if (readResult.isError) throw new Error(readResult.error.message)
    const edges = (readResult.value as { edges: { id: string; targetSlot?: string }[] }).edges
    expect(edges).toMatchObject([{ source: uploadNode, target: videoNode, targetSlot: 'firstFrame' }])

    // Switch media purpose from firstFrame -> lastFrame via canvas_update_node mediaSlots in one atomic undoable call!
    const switchToLastFrame = await call('canvas_update_node', {
      nodeId: videoNode,
      patch: {
        nodeType: 'video_generation',
        mediaSlots: {
          lastFrame: [{ source: { type: 'node_output', nodeId: uploadNode } }],
        },
      },
    }, 'switch-to-last')
    expect(switchToLastFrame.isError).toBe(false)
    expect(ctx.canvas.read(canvasId).edges).toMatchObject([
      { kind: 'media', source: uploadNode, target: videoNode, targetSlot: 'lastFrame' },
    ])

    // Undo that single Agent call -> reverts back to firstFrame!
    expect(ctx.canvas.undoAgentCall(canvasId, 'switch-to-last')).toBe('undone')
    const restoredEdge = ctx.canvas.read(canvasId).edges[0]
    assert.isDefined(restoredEdge)
    expect(restoredEdge).toMatchObject({ kind: 'media', source: uploadNode, target: videoNode, targetSlot: 'firstFrame' })

    // Person concurrently edits note text and video title under the person origin.
    const personOrigin = { author: 'person', clientId: 'person-1' } as const
    ctx.canvas.apply(canvasId, [
      { op: 'update_node', nodeId: noteNode as ReturnType<typeof newNodeId>, patch: { nodeType: 'text', text: '用户手改版场记' } },
      { op: 'update_node', nodeId: videoNode as ReturnType<typeof newNodeId>, patch: { nodeType: 'video_generation', title: '用户改名的码头镜头' } },
    ], personOrigin)

    // Agent concurrently disconnects firstFrame, connects referenceImages, and updates video params.
    expect((await call('canvas_disconnect', { edgeIds: [restoredEdge.id] }, 'agent-disconnect')).isError).toBe(false)
    const reference = { edges: [{ kind: 'media', source: uploadNode, target: videoNode, targetSlot: 'referenceImages' }] }
    expect((await call('canvas_connect', reference, 'short-ref')).error?.message).toContain('可选时长（秒）8')
    expect(ctx.canvas.read(canvasId).edges).toHaveLength(0)
    expect((await call('canvas_update_node', {
      nodeId: videoNode, patch: { params: { resolution: '720p', durationSeconds: 8 } },
    }, 'prepare-ref')).isError).toBe(false)
    expect((await call('canvas_connect', reference, 'agent-connect-ref')).isError).toBe(false)
    expect((await call('canvas_update_node', {
      nodeId: videoNode, patch: { params: { resolution: '720p', durationSeconds: 6 } },
    }, 'short-after-ref')).error?.message).toContain('可选时长（秒）8')
    expect((await call('canvas_update_node', {
      nodeId: videoNode,
      patch: { params: { resolution: '1080p', durationSeconds: 8, aspectRatio: '9:16' } },
    }, 'agent-update-params')).isError).toBe(false)

    // Person's title and text edits remain intact!
    const afterConcurrent = ctx.canvas.read(canvasId)
    const finalVideo = afterConcurrent.nodes.find(node => node.id === videoNode)
    const finalNote = afterConcurrent.nodes.find(node => node.id === noteNode)
    assert.isDefined(finalVideo)
    assert.isDefined(finalNote)
    expect(finalVideo.data).toMatchObject({
      nodeType: 'video_generation',
      title: '用户改名的码头镜头',
      params: { resolution: '1080p', durationSeconds: 8, aspectRatio: '9:16' },
    })
    expect(finalNote.data).toMatchObject({ nodeType: 'text', text: '用户手改版场记' })
    expect(afterConcurrent.edges).toMatchObject([
      { kind: 'media', source: uploadNode, target: videoNode, targetSlot: 'referenceImages' },
    ])

    // Undoing Agent's parameter edit does not undo person's title edit; undoing person's gesture does not undo Agent's edge!
    expect(ctx.canvas.undoAgentCall(canvasId, 'agent-update-params')).toBe('undone')
    expect(ctx.canvas.read(canvasId).nodes.find(node => node.id === videoNode)?.data).toMatchObject({
      title: '用户改名的码头镜头',
      params: { resolution: '720p', durationSeconds: 8 },
    })
    ctx.canvas.undo(canvasId, personOrigin)
    expect(ctx.canvas.read(canvasId).nodes.find(node => node.id === videoNode)?.data).toMatchObject({
      title: '码头镜头',
      params: { resolution: '720p', durationSeconds: 8 },
    })
    expect(ctx.canvas.read(canvasId).edges).toMatchObject([
      { kind: 'media', source: uploadNode, target: videoNode, targetSlot: 'referenceImages' },
    ])
  })
})

describe('connected media slots kept without item ids', () => {
  async function connectedVideo(sessionName: string) {
    const host = await createCanvasToolHost(sessionName)
    const { created } = host.ctx.canvas.apply(host.canvasId, [
      {
        op: 'add_node', tempId: 'image',
        node: { nodeType: 'local_upload', title: '首帧图', media: { mediaObjectId: newMediaObjectId(), kind: 'image', mimeType: 'image/png' } },
      },
      { op: 'add_node', tempId: 'video', node: { nodeType: 'video_generation', title: '镜头' } },
    ], { author: 'person', clientId: 'person-1' })
    const { image, video } = created
    assert.isDefined(image)
    assert.isDefined(video)
    expect((await host.call('canvas_connect', {
      edges: [{ kind: 'media', source: image, target: video, targetSlot: 'firstFrame' }],
    })).isError).toBe(false)
    const [edge] = host.ctx.canvas.read(host.canvasId).edges
    assert.isDefined(edge)
    assert(edge.kind === 'media')
    const kept = { id: edge.targetSlotItemId, order: 0, required: true, source: { type: 'node_output', nodeId: image } }
    const videoData = () => host.ctx.canvas.read(host.canvasId).nodes.find(node => node.id === video)?.data
    return { ...host, image, video, edge, kept, videoData }
  }

  it('keeps the connected first frame while adding a last frame', async () => {
    const { ctx, canvasId, call, image, video, edge, kept, videoData } = await connectedVideo('keep-first-add-last')
    const mediaObjectId = newMediaObjectId()
    const updated = await call('canvas_update_node', {
      nodeId: video,
      patch: {
        mediaSlots: {
          firstFrame: [{ source: { type: 'node_output', nodeId: image } }],
          lastFrame: [{ source: { type: 'media_object', mediaObjectId } }],
        },
      },
    })
    if (updated.isError) throw new Error(updated.error.message)
    expect(videoData()).toMatchObject({
      mediaSlots: { firstFrame: [kept], lastFrame: [{ order: 0, source: { type: 'media_object', mediaObjectId } }] },
    })
    expect(ctx.canvas.read(canvasId).edges).toEqual([edge])
  })

  it('accepts the unchanged first frame together with a new title', async () => {
    const { ctx, canvasId, call, image, video, edge, kept, videoData } = await connectedVideo('resubmit-first')
    const updated = await call('canvas_update_node', {
      nodeId: video,
      patch: { title: '新标题', mediaSlots: { firstFrame: [{ source: { type: 'node_output', nodeId: image } }] } },
    })
    if (updated.isError) throw new Error(updated.error.message)
    expect(videoData()).toMatchObject({ title: '新标题', mediaSlots: { firstFrame: [kept] } })
    expect(ctx.canvas.read(canvasId).edges).toEqual([edge])
  })

  it('orders kept references by the submitted order', async () => {
    const { call, video, videoData } = await connectedVideo('reference-order')
    const [first, second] = [newMediaObjectId(), newMediaObjectId()]
    const updated = await call('canvas_update_node', {
      nodeId: video,
      patch: {
        mediaSlots: {
          referenceImages: [
            { order: 1, source: { type: 'media_object', mediaObjectId: second } },
            { order: 0, source: { type: 'media_object', mediaObjectId: first } },
          ],
        },
      },
    })
    if (updated.isError) throw new Error(updated.error.message)
    expect(videoData()).toMatchObject({
      mediaSlots: { referenceImages: [{ order: 0, source: { mediaObjectId: first } }, { order: 1, source: { mediaObjectId: second } }] },
    })
  })
})

describe('moving groups with canvas_move_nodes', () => {
  /** node_group 外层包含文本 C 与 flow_group 内层；内层包含文本 A、B。根层另有 other。 */
  async function nestedGroups(sessionName: string) {
    const host = await createCanvasToolHost(sessionName)
    const person = { author: 'person', clientId: 'person-1' } as const
    const text = (tempId: string, x: number, y: number): CanvasOp => ({
      op: 'add_node', tempId, node: { nodeType: 'text', title: tempId, text: tempId }, frame: { position: { x, y } },
    })
    const { created } = host.ctx.canvas.apply(host.canvasId, [
      text('a', 100, 200), text('b', 500, 300), text('c', 900, 100), text('other', 2000, 0),
    ], person)
    const { a, b, c, other } = created
    assert.isDefined(a)
    assert.isDefined(b)
    assert.isDefined(c)
    assert.isDefined(other)
    const inner = host.ctx.canvas.apply(host.canvasId, [{ op: 'group', nodeIds: [a, b], kind: 'flow_group', tempId: 'g' }], person).created.g
    assert.isDefined(inner)
    const outer = host.ctx.canvas.apply(host.canvasId, [{ op: 'group', nodeIds: [inner, c], kind: 'node_group', tempId: 'g' }], person).created.g
    assert.isDefined(outer)
    const nodes = () => host.ctx.canvas.read(host.canvasId).nodes
    const frame = (id: string) => nodes().find(node => node.id === id)?.frame
    const readPosition = async (nodeId: string) => {
      const result = await host.call('canvas_read', { nodeIds: [nodeId], depth: 'full' })
      if (result.isError) throw new Error(result.error.message)
      return (result.value as { nodes: { frame: { position: unknown } }[] }).nodes[0]?.frame.position
    }
    return { ...host, a, b, c, other, inner, outer, nodes, frame, readPosition }
  }

  it('shifts every nested descendant by the displayed offset in one undoable call', async () => {
    const { ctx, canvasId, call, a, b, c, other, inner, outer, nodes, frame, readPosition } = await nestedGroups('move-nested')
    // 内层显示在成员左上角外 (24, 64)，外层再包住内层与 C。
    expect(await readPosition(inner)).toEqual({ x: 76, y: 136 })
    expect(await readPosition(outer)).toEqual({ x: 52, y: 36 })
    const before = new Map(nodes().map(node => [node.id, node.frame]))

    const moved = await call('canvas_move_nodes', { moves: [{ nodeId: outer, position: { x: 5052, y: 5036 } }] }, 'move-outer')
    if (moved.isError) throw new Error(moved.error.message)
    expect(frame(a)).toEqual({ position: { x: 5100, y: 5200 }, parentId: inner })
    expect(frame(b)).toEqual({ position: { x: 5500, y: 5300 }, parentId: inner })
    expect(frame(c)).toEqual({ position: { x: 5900, y: 5100 }, parentId: outer })
    expect(frame(inner)).toEqual({ position: { x: 5076, y: 5136 }, parentId: outer })
    expect(frame(other)).toEqual({ position: { x: 2000, y: 0 } })
    expect(await readPosition(outer)).toEqual({ x: 5052, y: 5036 })

    expect(ctx.canvas.undoAgentCall(canvasId, 'move-outer')).toBe('undone')
    expect(new Map(nodes().map(node => [node.id, node.frame]))).toEqual(before)
  })

  it('starts from the displayed position after a member moved on its own', async () => {
    const { call, a, b, inner, frame, readPosition } = await nestedGroups('move-stale-group')
    expect((await call('canvas_move_nodes', { moves: [{ nodeId: a, position: { x: 400, y: 500 } }] })).isError).toBe(false)
    expect(await readPosition(inner)).toEqual({ x: 376, y: 236 })
    expect((await call('canvas_move_nodes', { moves: [{ nodeId: inner, position: { x: 386, y: 256 } }] })).isError).toBe(false)
    expect(frame(a)?.position).toEqual({ x: 410, y: 520 })
    expect(frame(b)?.position).toEqual({ x: 510, y: 320 })
  })

  it('keeps explicit descendant positions and lets their members follow the nearest moved group', async () => {
    const { call, a, b, c, inner, outer, frame } = await nestedGroups('move-explicit-descendants')
    expect((await call('canvas_move_nodes', {
      moves: [
        { nodeId: outer, position: { x: 1052, y: 36 } },
        { nodeId: inner, position: { x: 76, y: 1136 } },
        { nodeId: b, position: { x: 7, y: 8 } },
        { nodeId: c, size: { width: 300, height: 200 } },
      ],
    })).isError).toBe(false)
    expect(frame(a)?.position).toEqual({ x: 100, y: 1200 })
    expect(frame(b)?.position).toEqual({ x: 7, y: 8 })
    expect(frame(c)).toEqual({ position: { x: 1900, y: 100 }, size: { width: 300, height: 200 }, parentId: outer })
  })

  it('moves the members of a group that is detached to a new position', async () => {
    const { call, a, c, inner, outer, frame } = await nestedGroups('detach-group')
    expect((await call('canvas_move_nodes', { detach: true, moves: [{ nodeId: inner, position: { x: 3076, y: 136 } }] })).isError).toBe(false)
    expect(frame(inner)).toEqual({ position: { x: 3076, y: 136 } })
    expect(frame(a)).toEqual({ position: { x: 3100, y: 200 }, parentId: inner })
    expect(frame(c)).toEqual({ position: { x: 900, y: 100 }, parentId: outer })
  })

  it('rejects a group size without moving anything', async () => {
    const { call, inner, nodes } = await nestedGroups('resize-group')
    const before = nodes()
    for (const size of [{ width: 800, height: 600 }, null]) {
      const resized = await call('canvas_move_nodes', { moves: [{ nodeId: inner, position: { x: 0, y: 0 }, size }] })
      expect(resized.isError && resized.error.info?.code).toBe('HUA_CANVAS_INVALID_ARGS')
      expect(resized.isError && resized.error.message).toContain('大小由组内节点')
    }
    expect(nodes()).toEqual(before)
  })
})

it('binds generation prompts before applying a batch or patch and rejects ambiguous writes atomically', async () => {
  const { ctx, canvasId, call } = await createCanvasToolHost('asset-prompts')
  const scope = { kind: 'canvas', id: canvasId } as const
  const origin = { author: 'person' } as const
  const scene = ctx.storyAssets.upsert(scope, { type: 'scene', name: '旧港口' }, origin)
  const image = { nodeType: 'image_generation', title: '首帧', prompt: '抵达@旧港口' }
  const video = { ...image, nodeType: 'video_generation', title: '镜头' }
  const read = () => ctx.canvas.read(canvasId).nodes
  expect((await call('canvas_add_nodes', { nodes: [image, video] })).isError).toBe(false)
  expect(read().map(n => n.data)).toMatchObject([{ prompt: '抵达@scene_1' }, { prompt: '抵达@scene_1' }])
  const nodeId = read().find(n => n.data.nodeType === 'video_generation')?.id
  const update = (prompt: string) => call('canvas_update_node', { nodeId, patch: { prompt } })
  expect((await update('离开@旧港口')).isError).toBe(false)
  ctx.storyAssets.upsert(scope, { ...scene, name: '码头' }, origin)
  ctx.storyAssets.upsert(scope, { type: 'scene', name: '旧港口' }, origin)
  ctx.storyAssets.upsert(scope, { type: 'prop', name: '旧港口' }, origin)
  expect((await update('@旧港口')).error?.message).toContain('@旧港口（场景）')
  expect((await call('canvas_add_nodes', { nodes: [{ ...image, prompt: '@码头' }, video] })).isError).toBe(true)
  expect(read()).toHaveLength(2)
  expect(read().find(n => n.id === nodeId)?.data).toMatchObject({ prompt: '离开@scene_1' })
  expect((await update('@旧港口（场景）')).isError).toBe(false)
  expect(read().find(n => n.id === nodeId)?.data).toMatchObject({ prompt: '@scene_2' })
})

describe('会话操作画布', () => {
  it('作品会话无明确工作区时拒绝显式建图、自动建图和拆分，选定画布后沿用其工作区', async () => {
    const { ctx, agent, call } = await createCanvasToolHost(`writing-${uuidv7()}`, false)
    const projects = ['甲', '乙'].map(title => ({
      projectId: newProjectId(), title, path: '/' + title, sessionIds: [], workspaceId: WorkspaceId(title),
    }))
    ctx.canvas.workspaces = () => projects
    const projectId = projects[1]!.projectId
    const selected = ctx.canvas.create({ title: '已有', projectId })
    const before = ctx.canvas.list()
    const add = () => call('canvas_add_nodes', { nodes: [{ title: '镜头', text: '海边' }] })
    const create = () => call('create_canvas', { title: '分镜' })
    for (const result of [await create(), await add(),
      await call('split_text_to_canvases', { source: { kind: 'work', id: uuidv7() } }),
      await call('split_text_to_canvases', { source: { kind: 'message' } })]) {
      expect(result.error?.message).toContain('打开目标工作区的画布')
      expect(result.error?.info?.code).toBe('INVALID_ARGS')
    }
    expect(ctx.canvas.list()).toEqual(before)
    expect(ctx.canvasSelection.current(ctx.canvas, agent.session)).toBeUndefined()
    expect(await call('open_canvas', { canvasId: selected.id })).toMatchObject({ isError: false })
    expect(await create()).toMatchObject({ value: { projectId } })
    expect((await add()).isError).toBe(false)
    expect(ctx.canvas.list({ projectId: projects[0]!.projectId })).toEqual([])
  })

  it('作品会话只在唯一登记的工作区自动建图，并发操作共用画布', async () => {
    const { ctx, call } = await createCanvasToolHost(`writing-${uuidv7()}`, false)
    const projectId = newProjectId()
    ctx.canvas.workspaces = () => [
      { projectId: newProjectId(), title: '同名', path: '/a', sessionIds: [] },
      { projectId, title: '同名', path: '/b', workspaceId: WorkspaceId('b'), sessionIds: [] },
    ]
    const add = () => call('canvas_add_nodes', { nodes: [{ title: '镜头', text: '海边' }] })
    for (const result of await Promise.all([add(), add()])) expect(result.isError).toBe(false)
    const canvases = ctx.canvas.list({ projectId })
    expect(canvases).toHaveLength(1)
    expect(ctx.canvas.read(canvases[0]!.id).nodes).toHaveLength(2)
  })

  it('create_canvas 等工作区登记后按当前会话归属创建并选中一张画布', async () => {
    const { ctx, harness, root } = await mountCanvasHost()
    await ctx.plugin(Storage)
    await ctx.plugin(StorageJson, { root: join(root, 'storage') })
    await ctx.plugin(StorageDomain, { backend: 'json' })
    await ctx.plugin(JsonlSessionPersistence, { root: join(root, 'sessions') })
    await ctx.plugin(WorkspaceRegistry)
    const cwd = await realpath(root)
    const ready = Promise.withResolvers<string>()
    const started = Promise.withResolvers<undefined>()
    const initializeDefault = () => ctx.workspaceRegistry.initializeDefault(() => {
      started.resolve(undefined)
      return ready.promise
    })
    const startup = initializeDefault()
    await started.promise
    const queued = Promise.withResolvers<undefined>()
    ctx.provide('workspaceController', { initializeDefault: () => {
      queued.resolve(undefined)
      return initializeDefault()
    } })
    const agent = await harness.create(SessionId('workspace-starting'), {}, { cwd })
    await agent.ctx.plugin(toolCanvas)
    const creation = executeModelToolFixture(ctx, {
      agent, name: 'create_canvas', callId: ToolCallId('create'), arguments: { title: '启动时创建' },
      signal: new AbortController().signal,
    })
    await Promise.race([queued.promise, creation])
    expect(ctx.canvas.list()).toHaveLength(0)
    ready.resolve(cwd)
    const [workspace, result] = await Promise.all([startup, creation])
    expect(workspace?.sessionIds).toEqual([agent.session.id])
    expect(ctx.workspaceRegistry.list()).toEqual([workspace])
    const projectId = ctx.canvas.projectForSession?.(agent.session.id)
    expect(projectId).toBeDefined()
    expect(result).toMatchObject({ value: { title: '启动时创建', current: true, projectId } })
    const selected = ctx.canvasSelection.current(ctx.canvas, agent.session)
    expect(selected).toBeDefined()
    expect(ctx.canvas.list()).toMatchObject([{ id: selected, title: '启动时创建', projectId }])
  })

  it('默认列工作区，全部只列元数据，不能打开别的工作区的画布', async () => {
    const { ctx, call } = await createCanvasToolHost('workspace-directory', false)
    const projectId = newProjectId()
    const other = ctx.canvas.create({ title: '乙', projectId: newProjectId() })
    ctx.canvas.projectForSession = () => projectId
    expect(await call('list_canvases', {})).toMatchObject({ value: [] })
    expect(await call('create_canvas', { title: '甲' })).toMatchObject({ value: { projectId } })
    expect(await call('list_canvases', {})).toMatchObject({ value: [{ title: '甲', current: true }] })
    expect((await call('list_canvases', { all: true })).value).toHaveLength(3)
    expect((await call('open_canvas', { canvasId: other.id })).isError).toBe(true)
  })

  it('无操作画布时读取返回空节点和连线，不建图也不记录选择', async () => {
    const { ctx, agent, call } = await createCanvasToolHost('empty-read', false)
    const before = ctx.canvas.list()
    const result = await call('canvas_read', {})
    expect(result).toMatchObject({ isError: false, value: { totalNodes: 0, returnedNodes: 0, edgeCount: 0, nodes: [], edges: [] } })
    expect(result.value).not.toHaveProperty('canvasId')
    expect(ctx.canvas.list()).toEqual(before)
    expect(ctx.canvasSelection.current(ctx.canvas, agent.session)).toBeUndefined()
  })

  it('画布副本独立，删除要求确认和最新名称', async () => {
    const { ctx, call, canvasId } = await createCanvasToolHost('directory')
    await call('canvas_add_nodes', { nodes: [{ title: '镜头', text: '海边' }] }, 'shot')
    expect(await call('manage_canvas', { canvasId, action: 'rename', title: '原件' })).toMatchObject({ value: { title: '原件' } })
    expect(await call('manage_canvas', { canvasId, action: 'duplicate', title: '副本' })).toMatchObject({ value: { title: '副本', current: false } })
    const copy = ctx.canvas.list().find(item => item.title === '副本')!
    expect(copy.sessionId).toBeUndefined()
    const original = ctx.canvas.read(canvasId).nodes[0]!
    const copied = ctx.canvas.read(copy.id).nodes[0]!
    expect(copied.id).not.toBe(original.id)
    expect(copied.data).toEqual(original.data)
    const remove = { canvasId, title: '原件', action: 'delete' }
    expect(await call('manage_canvas', remove)).toMatchObject({ isError: true })
    expect(await call('manage_canvas', { ...remove, title: '过期', confirmed: true })).toMatchObject({ isError: true })
    expect(await call('manage_canvas', { ...remove, confirmed: true })).toMatchObject({ value: { current: false } })
    expect(() => ctx.canvas.read(canvasId)).toThrow()
    expect(ctx.canvas.list()).toEqual([copy])
    expect(ctx.canvas.read(copy.id).nodes).toHaveLength(1)
  })

  it('列目录不建图，首次并发操作按对话主题建一张，重启后从日志恢复选择', async () => {
    const { ctx, agent, call, canvasId } = await createCanvasToolHost('unbound-chat', false)
    const { session } = agent
    session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '画一只猫' }] }), { surfaceOp: 'append' })
    expect(await call('list_canvases', {})).toMatchObject({ value: [{ canvasId, current: false }] })
    expect(ctx.canvas.list()).toHaveLength(1)
    const results = await Promise.all([call('canvas_read', {}), call('canvas_add_nodes', { nodes: [{ title: '猫', text: '小猫' }] }, 'cat')])
    for (const result of results) expect(result.isError).toBeFalsy()
    const id = ctx.sessionProjections.snapshot(session).values.huaCanvas
    assert(id)
    expect(ctx.canvas.get(id).title).toBe('画一只猫')
    expect(ctx.canvas.read(id).nodes).toHaveLength(1)
    expect(ctx.canvas.canvasForSession(session.id)).toBeUndefined()
    const seq = ctx.canvas.read(id).seq
    expect(ctx.canvas.undoAgentCall(id, 'cat', seq)).toBe('undone')
    expect(ctx.canvas.read(id).nodes).toHaveLength(0)
    expect(ctx.canvas.redoAgentCall(id, 'cat', seq)).toBe('available')
    expect(ctx.canvas.read(id).nodes).toHaveLength(1)
    const checkpoint = ctx.sessionProjections.checkpoint(session)
    expect(await call('open_canvas', { canvasId })).toMatchObject({ value: { canvasId, current: true } })
    const events = await session.readEvents()
    expect(events.filter(e => e.type === 'hua/canvas-selected')).toMatchObject([
      { ignorable: true, data: { source: 'automatic', canvasId: id } },
      { ignorable: true, data: { source: 'open', canvasId } },
    ])
    const fresh = new Context()
    onTestFinished(() => fresh.fiber.dispose())
    await mountAgentLoopTestDependencies(fresh)
    await fresh.plugin(kit)
    await mountAgentLoopTestHarness(fresh)
    const data = await fresh.sessionData.create(session.id, {}, { seed: structuredClone(events) })
    const { agent: restored } = await fresh.agents.createFromData(data, { mode: 'restore' })
    expect(fresh.canvasSelection.current(ctx.canvas, restored.session)).toBe(canvasId)
    const saved = checkpoint.huaCanvas
    assert.isDefined(saved)
    for (const rows of [{}, checkpoint, { ...checkpoint, huaCanvas: { ...saved, ver: 99 } }]) {
      const { snapshot } = fresh.sessionProjections.restore(rows, events, SessionLogOffset(0), session.header, session.inheritedEventCount)
      expect(snapshot.values.huaCanvas).toBe(canvasId)
    }
    expect(ctx.canvas.list()).toHaveLength(2)
  })

  it('普通分支沿用分支点的画布，后续切换互不覆盖，侧对话不继承', async () => {
    const { ctx, agent, canvasId } = await createCanvasToolHost('source', false)
    const { session } = agent
    const next = ctx.canvas.create({ title: '另一张' }).id
    ctx.canvasSelection.select(ctx.canvas, session, canvasId, 'open')
    const at = (await session.readEvents()).at(-1)!.seq
    ctx.canvasSelection.select(ctx.canvas, session, next, 'open')
    const source = await ctx.sessionData.create(SessionId('saved'), {}, { seed: await session.readEvents() })
    onTestFinished(() => source.close())
    const branch = await source.fork(SessionId('branch'), { at })
    const { agent: child } = await ctx.agents.createFromData(branch, { mode: 'create' })
    expect(ctx.canvasSelection.target(ctx.canvas, child.session)).toBe(canvasId)
    expect(ctx.canvasSelection.current(ctx.canvas, session)).toBe(next)
    const side = await source.fork(SessionId('side'), { at, meta: { origin: 'side', parentSession: session.id } })
    const { agent: aside } = await ctx.agents.createFromData(side, { mode: 'create' })
    expect(ctx.canvasSelection.current(ctx.canvas, aside.session)).toBeUndefined()
  })

  it('同名调用按卡片的写入序号撤销和重做，不借用主会话', async () => {
    const { ctx, call, canvasId, harness } = await createCanvasToolHost()
    const other = await harness.create(SessionId('other-chat'))
    await other.ctx.plugin(toolCanvas)
    ctx.canvasSelection.select(ctx.canvas, other.session, canvasId, 'open')
    const name = 'canvas_add_nodes'
    const callId = ToolCallId('same')
    const args = (title: string) => ({ nodes: [{ title, text: title }] })
    expect(await call(name, args('A'), callId)).toMatchObject({ value: { seq: 1 } })
    const result = await executeModelToolFixture(ctx, {
      agent: other, name, callId, arguments: args('B'), signal: new AbortController().signal,
    })
    expect(result).toMatchObject({ value: { seq: 2 } })
    const titles = () => ctx.canvas.read(canvasId).nodes.map(node => node.data.title).sort()
    expect(ctx.canvas.undoAgentCall(canvasId, callId)).toBe('unknown-call')
    expect(ctx.canvas.undoAgentCall(canvasId, callId, 2)).toBe('undone')
    expect(titles()).toEqual(['A'])
    expect(ctx.canvas.redoAgentCall(canvasId, callId, 2)).toBe('available')
    expect(titles()).toEqual(['A', 'B'])
    expect(ctx.canvas.undoAgentCall(canvasId, callId, 1)).toBe('undone')
    expect(titles()).toEqual(['B'])
    expect(ctx.canvas.redoAgentCall(canvasId, callId, 1)).toBe('available')
    expect(titles()).toEqual(['A', 'B'])
  })

  it('两会话编辑同一张画布，保留主会话及各自的撤销来源，失效选择不能回写主画布', async () => {
    const { ctx, agent, call, canvasId, harness } = await createCanvasToolHost()
    const other = await harness.create(SessionId('second-chat'))
    await other.ctx.plugin(toolCanvas)
    const invoke = (name: string, args: Record<string, unknown>) => executeModelToolFixture(ctx, {
      agent: other, name, arguments: args, signal: new AbortController().signal, callId: ToolCallId(name),
    })
    expect(await invoke('open_canvas', { canvasId })).toMatchObject({ value: { canvasId } })
    const args = { nodes: [{ title: '镜头', text: '黄昏' }] }
    await Promise.all([call('canvas_add_nodes', args, 'first'), invoke('canvas_add_nodes', args)])
    expect(ctx.canvas.get(canvasId).sessionId).toBe(agent.session.id)
    expect(ctx.canvas.read(canvasId).nodes).toHaveLength(2)
    expect(ctx.canvas.describeChanges(canvasId, 0).map(change => change.origin)).toEqual(expect.arrayContaining([
      { author: 'agent', sessionId: agent.session.id, callId: 'first' },
      { author: 'agent', sessionId: other.session.id, callId: 'canvas_add_nodes' },
    ]))
    const otherSeq = ctx.canvas.describeChanges(canvasId, 0).find(change =>
      change.origin.author === 'agent' && change.origin.sessionId === other.session.id)?.seq
    assert.isDefined(otherSeq)
    expect(ctx.canvas.undoAgentCall(canvasId, 'canvas_add_nodes', otherSeq)).toBe('undone')
    expect(ctx.canvas.read(canvasId).nodes).toHaveLength(1)
    expect(ctx.canvas.redoAgentCall(canvasId, 'canvas_add_nodes', otherSeq)).toBe('available')
    agent.session.append('hua/canvas-selected', { sessionId: agent.session.id, canvasId: newCanvasId(), source: 'open' }, { ignorable: true })
    const missing = await call('canvas_add_nodes', args)
    assert(missing.isError)
    expect(missing.error.message).toContain('list_canvases')
    expect(ctx.canvas.read(canvasId).nodes).toHaveLength(2)
    expect(await call('create_canvas', { title: '雨夜' })).toMatchObject({ value: { title: '雨夜', current: true } })
    expect(ctx.canvasSelection.current(ctx.canvas, other.session)).toBe(canvasId)
    expect(ctx.canvas.canvasForSession(agent.session.id)).toBe(canvasId)
  })
})

it('limits undo and redo to the original write even when another session reuses the call ID', async () => {
  const { ctx, canvasId, call } = await createCanvasToolHost()
  const canvas = ctx.canvas
  const add = (title: string) => ({ op: 'add_node', tempId: title, node: { nodeType: 'text', title, text: title } } as const)
  const own = await call('canvas_add_nodes', { nodes: [{ title: '本人', text: '本人' }] }, 'shared')
  const seq = canvas.read(canvasId).seq
  expect(own).toMatchObject({ isError: false, value: { seq } })
  const person = canvas.apply(canvasId, [add('用户')], { author: 'person', clientId: 'client' })
  const other = canvas.apply(canvasId, [add('他人')], { author: 'agent', sessionId: 'other', callId: 'shared' })
  const before = canvas.read(canvasId)
  for (const args of [{ seq: person.seq }, { seq: other.seq }, { seq, callId: 'wrong' }, { seq, clientId: 'client' }, { seq: 0 }]) {
    expect((await call('undo_edit', args)).isError).toBe(true)
  }
  expect(canvas.read(canvasId)).toEqual(before)
  expect(await call('undo_edit', { seq })).toMatchObject({
    isError: false, value: { callId: 'shared', originalSeq: seq, seq: before.seq + 1 },
  })
  expect(canvas.canUndoAgentCall(canvasId, 'shared', seq)).toBe('already-undone')
  expect(canvas.read(canvasId).nodes.map(node => node.data.title).sort()).toEqual(['他人', '用户'])
  expect((await call('undo_edit', { seq })).isError).toBe(true)
  expect(canvas.undoAgentCall(canvasId, 'shared', other.seq)).toBe('undone')
  expect((await call('redo_edit', { seq: other.seq })).isError).toBe(true)
  expect(await call('redo_edit', { seq, callId: 'shared' })).toMatchObject({ isError: false, value: { seq: before.seq + 3 } })
  expect((await call('redo_edit', { seq })).isError).toBe(true)
  expect(canvas.read(canvasId).nodes.map(node => node.data.title).sort()).toEqual(['本人', '用户'])
})

describe('按原文拆分画布', () => {
  async function setup(text: string) {
    const host = await createCanvasToolHost('split-text', false)
    const projectId = newProjectId()
    host.ctx.canvas.projectForSession = () => projectId
    host.agent.session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }), { surfaceOp: 'append' })
    return { ...host, projectId, list: () => host.ctx.canvas.list({ projectId }),
      split: (args: object) => host.call('split_text_to_canvases', { source: { kind: 'message' }, ...args }) }
  }

  it('十集五万字以上中文剧本逐张逐字保留空格、换行和表情，首次不建对话', async () => {
    const script = Array.from({ length: 10 }, (_, i) => {
      const title = `第 ${i + 1} 集 雾中来信`
      return { title, text: title + '\r\n' + '  林岚：海上起雾了，灯塔的光还在吗？\r\n阿澈：亮着呢。🌅\n'.repeat(300) }
    })
    const text = script.map(part => part.text).join('')
    expect(text.replace(/[^\p{Script=Han}]/gu, '').length).toBeGreaterThan(50_000)
    const { split, ctx, list, call } = await setup(text)
    const parts = script.map(({ title }, index) => ({ title, start: title, ...(index < 9 && { end: script[index + 1]!.title }) }))
    const preview = await split({})
    expect(preview.value).toMatchObject({ preview: text.slice(0, 8000), nextOffset: 8000 })
    expect(list()).toHaveLength(0)
    const result = await split({ parts })
    expect(result.value).toMatchObject({ status: 'created', gaps: [] })
    const canvases = list()
    expect(canvases).toHaveLength(10)
    for (const part of script) {
      const canvas = canvases.find(item => item.title === part.title)!
      expect(canvas.sessionId).toBeUndefined()
      const { nodes } = ctx.canvas.read(canvas.id)
      expect(nodes).toHaveLength(1)
      expect(nodes[0]?.data).toEqual({ nodeType: 'text', ...part })
    }
    const repeat = await split({ parts })
    expect(repeat.value).toMatchObject({ status: 'existing' })
    expect(list()).toHaveLength(10)
    const { batchId } = result.value as { batchId: string }
    expect(await call('undo_edit', { batchId })).toMatchObject({ value: { status: 'undone', batchId } })
    expect(list()).toHaveLength(0)
  })

  it('选中拆分画布后撤销，列表和读取回到空选择，恢复会话也不会转写其它画布', async () => {
    const { ctx, agent, split, call, projectId } = await setup('原文')
    const other = ctx.canvas.create({ projectId, title: '保留' })
    const parts = [{ title: '剧本', start: 1 }]
    const result = await split({ parts })
    const { batchId, canvases } = result.value as { batchId: string; canvases: { canvasId: string }[] }
    expect(await call('open_canvas', { canvasId: canvases[0]!.canvasId })).toMatchObject({ value: { current: true } })
    expect(await call('undo_edit', { batchId })).toMatchObject({ value: { status: 'undone' } })
    expect(await call('list_canvases', {})).toMatchObject({ value: [{ canvasId: other.id, current: false }] })
    expect(await call('canvas_read', {})).toMatchObject({ value: { totalNodes: 0 } })
    const write = await call('canvas_add_nodes', { nodes: [{ title: '图', text: '内容' }] })
    assert(write.isError)
    expect(write.error.message).toContain('open_canvas')
    const fresh = new Context()
    onTestFinished(() => fresh.fiber.dispose())
    await mountAgentLoopTestDependencies(fresh)
    await fresh.plugin(kit)
    await mountAgentLoopTestHarness(fresh)
    const data = await fresh.sessionData.create(agent.session.id, {}, { seed: structuredClone(await agent.session.readEvents()) })
    const { agent: restored } = await fresh.agents.createFromData(data, { mode: 'restore' })
    expect(fresh.canvasSelection.current(ctx.canvas, restored.session)).toBeUndefined()
    expect(() => fresh.canvasSelection.target(ctx.canvas, restored.session)).toThrow('open_canvas')
    expect(ctx.canvas.read(other.id).nodes).toHaveLength(0)
    expect(await call('open_canvas', { canvasId: other.id })).toMatchObject({ value: { current: true } })
    const again = await split({ parts })
    expect(await call('undo_edit', { batchId: (again.value as { batchId: string }).batchId })).toMatchObject({ value: { status: 'undone' } })
    expect(await call('list_canvases', {})).toMatchObject({ value: [{ canvasId: other.id, current: true }] })
    expect(await call('canvas_read', {})).toMatchObject({ value: { canvasId: other.id } })
  })

  it('原文节点丢失后只可另建，结果不再提供失效节点', async () => {
    const { split, call } = await setup('原文')
    const parts = [{ title: '剧本', start: 1 }]
    const result = await split({ parts })
    const { canvases } = result.value as { canvases: { canvasId: string; nodeId: string }[] }
    const { canvasId, nodeId } = canvases[0]!
    await call('open_canvas', { canvasId })
    expect((await call('canvas_remove_nodes', { nodeIds: [nodeId] })).isError).toBeFalsy()
    const repeat = await split({ parts })
    expect(repeat.value).toMatchObject({ status: 'existing', copyOnly: true })
    expect((repeat.value as { canvases: object[] }).canvases).toEqual([{ title: '剧本', canvasId }])
  })

  it('读取本会话投影之外的附件原文，不能把伪造的媒体 ID 当作附件', async () => {
    const id = newMediaObjectId()
    const { ctx, agent, split } = await setup(`Document 原文.md (media ${id})\n第一行\n[Document text truncated at the 3-token budget (4 characters per token).]`)
    const source = { kind: 'attachment', id }
    expect((await split({ source })).isError).toBe(true)
    ctx.provide('mediaAttachments', {
      readText: (session: SessionId, media: string) => Promise.resolve(session === agent.session.id && media === id ? '第一行\n第二行' : undefined),
    })
    expect((await split({ source })).value).toMatchObject({ preview: '第一行\n第二行' })
    expect((await split({ source: { ...source, id: '原文.md' } })).value).toMatchObject({ preview: '第一行\n第二行' })
    expect((await split({ source: { ...source, id: newMediaObjectId() } })).isError).toBe(true)
  })

  it('两种附件在会话内按唯一文件名查找，同名时用 ID 或消息序号消歧', async () => {
    const id = newMediaObjectId()
    const { ctx, agent, split } = await setup(`Document 剧本.txt (media ${id})\n投影`)
    const source = { kind: 'attachment', id: '剧本.txt' }
    expect((await split({ source })).isError).toBe(true)
    ctx.provide('mediaAttachments', { readText: () => Promise.resolve('桌面原文') })
    const first = await split({ source })
    expect(first.value).toMatchObject({ preview: '桌面原文' })
    const attachmentId = AttachmentId('sha256:' + 'a'.repeat(64))
    ctx.provide('attachments', { async *readFileStream() { yield Buffer.from('文件原文') } })
    agent.session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [
      { type: 'file', attachment: { attachmentId, bytes: 12, name: '剧本.txt' } },
    ] }), { surfaceOp: 'append' })
    const ambiguous = await split({ source })
    assert(ambiguous.isError)
    expect(ambiguous.error.message).toContain('同名')
    const { messageSeq } = first.value as { messageSeq: number }
    expect((await split({ source: { ...source, messageSeq } })).value).toMatchObject({ preview: '桌面原文' })
    expect((await split({ source: { ...source, id } })).value).toMatchObject({ preview: '桌面原文' })
    expect((await split({ source: { ...source, id: attachmentId } })).value).toMatchObject({ preview: '文件原文' })
    agent.session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [
      { type: 'text', text: `Document 剧本.txt (media ${newMediaObjectId()})\n另一份` },
      { type: 'text', text: `Document 剧本.txt (media ${id})\n投影` },
    ] }), { surfaceOp: 'append' })
    expect((await split({ source })).isError).toBe(true)
  })

  it('从文字创作域核对作品原文和版本，拒绝其他域', async () => {
    const { ctx, split } = await setup('拆作品')
    const { WRITING_SCOPE } = await import('@hua/playbooks')
    const source = { kind: 'work', id: uuidv7() }
    const scope = { ...WRITING_SCOPE }
    const documentId = uuidv7()
    const draft = { documentId: uuidv7(), version: 3 }
    ctx.provide('playbooks', { read: () => ({ scope, source: { documentId, version: 2 }, finalDrafts: [draft] }) })
    ctx.provide('documents', {
      read: (id: string, { version }: { version: number }) => ({ document: { scope }, content: id === documentId && version === 2 ? '稿件原文' : id === draft.documentId && version === 3 ? '第二集\n 原文' : '' }),
    })
    expect((await split({ source })).value).toMatchObject({ preview: '稿件原文' })
    expect((await split({ source: { ...source, ...draft } })).value).toMatchObject({ preview: '第二集\n 原文' })
    expect((await split({ source: { ...source, ...draft, version: 2 } })).isError).toBe(true)
    const commit = vi.spyOn(ctx.canvas, 'splitText')
    const parts = [{ title: '第二集', start: 1 }]
    expect((await split({ source: { ...source, ...draft }, parts })).value).toMatchObject({ status: 'created' })
    expect(commit.mock.calls[0]?.[0].draft).toEqual({ ...draft, scriptId: source.id })
    scope.id = newProjectId()
    expect((await split({ source })).isError).toBe(true)
  })

  it('文件只从当前工作区解析，保留字节序标记和换行', async () => {
    const { ctx, projectId, split } = await setup('拆文件')
    ctx.canvas.workspaces = () => [{ projectId, path: '/work', title: '工作区', sessionIds: [] }]
    const bytes = Buffer.from('\uFEFF原文\r\n')
    ctx.provide('fs', {
      resolve: (path: string) => Promise.resolve(path), processPath: (path: string) => path,
      contains: (root: string, file: string) => file.startsWith(root + '/'),
      stat: () => Promise.resolve({ type: 'file', size: bytes.length }), readBytes: () => Promise.resolve(bytes),
    })
    expect((await split({ source: { kind: 'file', id: '/work/story.txt' } })).value).toMatchObject({ preview: '\uFEFF原文\r\n' })
    expect((await split({ source: { kind: 'file', id: '/other/story.txt' } })).isError).toBe(true)
  })

  it('报告字符位置和字数；拒绝歧义、重叠、倒序、正文入参、空白、越界和过期来源', async () => {
    const { split, list } = await setup('序🌅\n甲\r\n空白\n乙\n尾')
    const a = { title: '甲', start: 2, end: 3 }
    const b = { title: '乙', start: 4, end: 5 }
    for (const args of [{ parts: [a, a] }, { parts: [b, a] }, { parts: [{ ...a, start: '\n' }] },
      { parts: [a, { ...b, title: '  ' }] }, { parts: [{ ...b, text: '伪造' }] }, { parts: [{ ...a, start: 0 }] },
      { parts: [a], digest: 'changed' }, { parts: [] }]) {
      expect((await split(args)).isError, JSON.stringify(args)).toBe(true)
    }
    expect(list()).toHaveLength(0)
    expect((await split({ parts: [a, b] })).value).toMatchObject({ gaps: [
      { start: 1, end: 4, characters: 3 }, { start: 7, end: 10, characters: 3 }, { start: 12, end: 13, characters: 1 },
    ] })
  })
})
