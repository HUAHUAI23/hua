import { Context } from '@deepseek-ai/cordis'
import { createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionId, SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import { executeDefinitionFixture } from '@deepseek-ai/dsh-tool-testkit'
import { newCanvasId, newMediaObjectId, newNodeId, uuidv7 } from '@hua/ids'
import { CanvasError } from '@hua/canvas'
import type { CanvasId, NodeId } from '@hua/ids'
import type { ApplyResult, CanvasOp, CanvasService } from '@hua/canvas'
import { CanvasSectionSchema, type CanvasNode } from '@hua/contracts'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { canvasToolMetadata, createCanvasAddNodesTool, createCanvasReadTool, createCanvasUpdateNodeTool } from '../src/index.ts'
import { readCanvasNodesAddedPresentation, readCanvasReadPresentation, readCanvasUpdateNodePresentation } from '../src/types.ts'
import type { CanvasNodesAddedPresentation } from '../src/types.ts'

const sessionId = SessionId('canvas-tool-test')

function resultEvent(presentation: CanvasNodesAddedPresentation): SessionEvent {
  return {
    type: 'tool/result', seq: SessionSeq(0), time: 1,
    data: {
      turn: 0, step: 0,
      message: createToolResultMessage({ callId: ToolCallId('call-add'), content: [], isError: false }),
      meta: { presentationMeta: presentationJson(presentation) },
    },
    surfaceOp: 'append',
  }
}

async function createTestAgent(): Promise<{ ctx: Context; agent: Agent }> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx, { tools: { mode: 'native' } })
  const harness = await mountAgentLoopTestHarness(ctx)
  const agent = await harness.create(sessionId)
  return { ctx, agent }
}

async function invoke(
  ctx: Context,
  tool: ReturnType<typeof createCanvasAddNodesTool>,
  args: unknown,
  agent?: Agent,
) {
  return executeDefinitionFixture(ctx, tool, {
    callId: ToolCallId('call-add'), rootCallId: ToolCallId('root-call'),
    name: tool.name, arguments: args, signal: new AbortController().signal,
    ...(agent === undefined ? {} : { agent }),
  })
}

function presentationJson(presentation: CanvasNodesAddedPresentation) {
  return {
    schema: presentation.schema, version: presentation.version, canvasId: presentation.canvasId, seq: presentation.seq,
    nodes: presentation.nodes.map(node => ({ id: node.id, type: node.type, title: node.title, summary: node.summary })),
  }
}

describe('canvas_add_nodes', () => {
  it('registers as a non-spend draft action', () => {
    expect(canvasToolMetadata.canvas_add_nodes).toEqual({
      sideEffect: 'draft', kind: 'instant', requires: ['canvas'], produces: ['canvas-node', 'canvas-change'],
    })
  })

  it('resolves the Agent Session and applies a batch once with the root call origin', async () => {
    const { ctx, agent } = await createTestAgent()
    const canvasId = newCanvasId()
    const nodeIds: readonly NodeId[] = [newNodeId(), newNodeId()]
    const canvasForSession = vi.fn(() => canvasId)
    const apply = vi.fn((_id: CanvasId, ops: readonly CanvasOp[], _origin: Parameters<CanvasService['apply']>[2]): ApplyResult => {
      const created: Record<string, NodeId> = {}
      for (const op of ops) {
        if (op.op !== 'add_node' || op.tempId === undefined) continue
        const nodeId = nodeIds[Number(op.tempId)]
        if (nodeId !== undefined) created[op.tempId] = nodeId
      }
      return { seq: 12, created }
    })
    const writer: Pick<CanvasService, 'canvasForSession' | 'apply'> = { canvasForSession, apply }
    const tool = createCanvasAddNodesTool(writer)
    const result = await invoke(ctx, tool, {
      nodes: [{ title: 'Scene', text: 'Morning light' }, { title: 'Dialogue', text: 'We begin here.' }],
    }, agent)

    expect(result.isError).toBe(false)
    if (result.isError) throw new Error(result.error.message)
    expect(canvasForSession).toHaveBeenCalledExactlyOnceWith(agent.session.id)
    expect(apply).toHaveBeenCalledOnce()
    expect(apply.mock.calls[0]?.[0]).toBe(canvasId)
    expect(apply.mock.calls[0]?.[1]).toEqual([
      { op: 'add_node', tempId: '0', node: { nodeType: 'text', title: 'Scene', text: 'Morning light' } },
      { op: 'add_node', tempId: '1', node: { nodeType: 'text', title: 'Dialogue', text: 'We begin here.' } },
    ])
    expect(apply.mock.calls[0]?.[2]).toEqual({ author: 'agent', sessionId: agent.session.id, callId: 'root-call' })
    expect(result.value).toEqual({
      canvasId, seq: 12,
      nodes: [
        { id: nodeIds[0], type: 'text', title: 'Scene', summary: 'Morning light' },
        { id: nodeIds[1], type: 'text', title: 'Dialogue', summary: 'We begin here.' },
      ],
    })
    expect(result.content).toEqual([{
      type: 'text',
      text: `Added 2 text nodes to the canvas at sequence 12.\n${nodeIds[0]} [text] Scene: Morning light\n${nodeIds[1]} [text] Dialogue: We begin here.`,
    }])
    const replayedMeta = result.meta
    if (replayedMeta === undefined) throw new Error('Missing canvas result metadata')
    expect(readCanvasNodesAddedPresentation(replayedMeta)).toEqual({
      schema: 'hua.canvas.nodes-added.v1', version: 1,
      canvasId,
      seq: 12,
      nodes: [
        { id: nodeIds[0], type: 'text', title: 'Scene', summary: 'Morning light' },
        { id: nodeIds[1], type: 'text', title: 'Dialogue', summary: 'We begin here.' },
      ],
    })
    agent.session.append('tool/result', {
      turn: 0,
      step: 0,
      message: createToolResultMessage({ callId: ToolCallId('call-add'), content: result.content, isError: false }),
      meta: replayedMeta,
    }, { surfaceOp: 'append' })
    const event = (await agent.session.readEvents()).find(entry => entry.type === 'tool/result')
    expect(event?.type).toBe('tool/result')
    if (event?.type === 'tool/result') expect(readCanvasNodesAddedPresentation(event.data.meta)).toEqual({
      schema: 'hua.canvas.nodes-added.v1', version: 1,
      canvasId,
      seq: 12,
      nodes: [
        { id: nodeIds[0], type: 'text', title: 'Scene', summary: 'Morning light' },
        { id: nodeIds[1], type: 'text', title: 'Dialogue', summary: 'We begin here.' },
      ],
    })
  })

  it('does not apply when the Session has no bound canvas', async () => {
    const { ctx, agent } = await createTestAgent()
    const apply = vi.fn((_id: CanvasId, _ops: readonly CanvasOp[], _origin: Parameters<CanvasService['apply']>[2]): ApplyResult => {
      throw new Error('apply must not be called')
    })
    const writer: Pick<CanvasService, 'canvasForSession' | 'apply'> = { canvasForSession: () => undefined, apply }
    const tool = createCanvasAddNodesTool(writer)
    const result = await invoke(ctx, tool, { nodes: [{ title: 'Scene', text: 'Morning' }] }, agent)

    expect(result.isError).toBe(true)
    if (!result.isError) throw new Error('Expected a rejected call')
    expect(result.error.info).toMatchObject({ name: 'CanvasToolError', code: 'HUA_CANVAS_NOT_BOUND' })
    expect(result.error.message).toContain('list_canvases')
    expect(apply).not.toHaveBeenCalled()
  })

  it('leaves placement to the Host and maps optional image and video settings without starting generation', async () => {
    const { ctx, agent } = await createTestAgent()
    const canvasId = newCanvasId()
    const created = { 0: newNodeId(), 1: newNodeId(), 2: newNodeId() }
    const apply = vi.fn(() => ({ seq: 1, created }))
    const tool = createCanvasAddNodesTool({ canvasForSession: () => canvasId, apply })
    const image = { nodeType: 'image_generation', title: 'Cat', prompt: 'Cat\non a mat' }
    const video = { nodeType: 'video_generation', title: 'Harbor', prompt: 'Boat in rain', model: 'video-model', params: { durationSeconds: 8, resolution: '1080p' } }
    const result = await invoke(ctx, tool, {
      nodes: [image, { ...image, model: 'image-model', params: { size: '1024x1024' } }, video],
    }, agent)
    if (result.isError) throw new Error(result.error.message)
    expect(apply).toHaveBeenCalledExactlyOnceWith(canvasId, [
      { op: 'add_node', tempId: '0', node: image },
      { op: 'add_node', tempId: '1', node: { ...image, model: 'image-model', params: { size: '1024x1024' } } },
      { op: 'add_node', tempId: '2', node: video },
    ], { author: 'agent', sessionId: agent.session.id, callId: 'root-call' })
    expect(result.value).toMatchObject({
      nodes: [
        { id: created[0], type: 'image_generation', title: 'Cat', summary: 'Cat on a mat' },
        { id: created[1], type: 'image_generation', title: 'Cat', summary: 'Cat on a mat' },
        { id: created[2], type: 'video_generation', title: 'Harbor', summary: 'Boat in rain' },
      ],
    })
  })

  it('returns a corrective error for empty or incomplete text and rejects caller identity fields', async () => {
    const { ctx, agent } = await createTestAgent()
    const apply = vi.fn((_id: CanvasId, _ops: readonly CanvasOp[], _origin: Parameters<CanvasService['apply']>[2]): ApplyResult => {
      throw new Error('apply must not be called')
    })
    const writer: Pick<CanvasService, 'canvasForSession' | 'apply'> = { canvasForSession: () => newCanvasId(), apply }
    const tool = createCanvasAddNodesTool(writer)

    for (const args of [
      { nodes: [] },
      { nodes: [{ title: 'Note', text: 'ok' }, { title: 'Cat', nodeType: 'image_generation', prompt: ' ' }] },
      { nodes: [{ title: 'Clip', nodeType: 'video_generation', prompt: ' ' }] },
      { nodes: [{ title: 'Cat', nodeType: 'image_generation', text: 'Cat' }] },
      { nodes: [{ title: 'Cat', nodeType: 'image_generation', prompt: 'Cat', model: '' }] },
      { nodes: [{ title: 'Note', text: 'ok', prompt: 'Cat' }] },
      { nodes: [{ title: ' ', text: 'Text' }] },
      { nodes: [{ title: 'Title', text: '\n ' }] },
      { nodes: [{ title: 'Title', text: 'Text' }], section: { kind: 'episode_assets', scriptId: 'script', episode: 1 } },
      { nodes: [{ title: 'Title', text: 'Text' }], section: { kind: 'episode_assets', scriptId: uuidv7(), episode: 0 } },
      { nodes: [{ title: 'Title', text: 'Text' }], author: 'person', sessionId: 'other', callId: 'other' },
    ]) {
      const result = await invoke(ctx, tool, args, agent)
      expect(result.isError).toBe(true)
      if (!result.isError) throw new Error('Expected a rejected call')
      expect(result.error.info).toMatchObject({ code: 'HUA_CANVAS_INVALID_ARGS' })
    }
    expect(apply).not.toHaveBeenCalled()
  })

  it('preserves a CNV rejection code and does not leave the tool with a second write path', async () => {
    const { ctx, agent } = await createTestAgent()
    const failure = new CanvasError('Canvas node initialization is invalid', 'HUA_CANVAS_OP_INVALID')
    const apply = vi.fn((_id: CanvasId, _ops: readonly CanvasOp[], _origin: Parameters<CanvasService['apply']>[2]): ApplyResult => { throw failure })
    const writer: Pick<CanvasService, 'canvasForSession' | 'apply'> = { canvasForSession: () => newCanvasId(), apply }
    const tool = createCanvasAddNodesTool(writer)
    const result = await invoke(ctx, tool, { nodes: [{ title: 'Scene', text: 'Morning' }] }, agent)

    expect(result.isError).toBe(true)
    if (!result.isError) throw new Error('Expected a rejected call')
    expect(result.error.info).toMatchObject({ name: 'CanvasToolError', code: 'HUA_CANVAS_OP_INVALID' })
    expect(result.error.message).toContain('requested node fields or frame')
    expect(apply).toHaveBeenCalledOnce()
  })

  it('logs unknown Host failures with a stable code while keeping details out of the result', async () => {
    const { ctx, agent } = await createTestAgent()
    const failure = new Error('private storage detail')
    const warn = vi.fn()
    const apply = vi.fn((_id: CanvasId, _ops: readonly CanvasOp[], _origin: Parameters<CanvasService['apply']>[2]): ApplyResult => { throw failure })
    const tool = createCanvasAddNodesTool({ canvasForSession: () => newCanvasId(), apply }, { warn })
    const result = await invoke(ctx, tool, { nodes: [{ title: 'Scene', text: 'Morning' }] }, agent)

    expect(result.isError).toBe(true)
    if (!result.isError) throw new Error('Expected a rejected call')
    expect(result.error.info).toMatchObject({ code: 'HUA_CANVAS_UNAVAILABLE' })
    expect(result.error.message).not.toContain('private storage detail')
    expect(warn).toHaveBeenCalledWith('Canvas tool operation failed', {
      tool: 'canvas_add_nodes', code: 'HUA_CANVAS_UNAVAILABLE', cause: failure,
    })
  })

  it('records metadata that can be reconstructed from a Session tool-result event', () => {
    const presentation: CanvasNodesAddedPresentation = {
      schema: 'hua.canvas.nodes-added.v1', version: 1,
      canvasId: newCanvasId(),
      seq: 5,
      nodes: [{ id: newNodeId(), type: 'text', title: 'Scene', summary: 'Morning light' }],
    }
    const event = resultEvent(presentation)
    if (event.type !== 'tool/result') throw new Error('Expected a tool result')
    expect(readCanvasNodesAddedPresentation(event.data.meta)).toEqual(presentation)
    expect(readCanvasNodesAddedPresentation({ ...presentation, schema: 'other' })).toBeNull()
    expect(readCanvasNodesAddedPresentation({ ...presentation, version: 2 })).toBeNull()
    expect(readCanvasNodesAddedPresentation({ ...presentation, nodes: [{ ...presentation.nodes[0], id: 'bad' }] })).toBeNull()
  })
})

function textNode(id: NodeId, title: string, text: string, x: number): CanvasNode {
  return {
    id,
    createdBy: 'agent',
    data: { nodeType: 'text', title, text },
    frame: { position: { x, y: 20 } },
  }
}

describe('canvas_read', () => {
  it('reconstructs the full managed section from the logged tool message alone', async () => {
    const { ctx, agent } = await createTestAgent()
    const id = newCanvasId()
    const section = CanvasSectionSchema.parse({ kind: 'episode_shots', episodeId: { scriptId: uuidv7(), episode: 2 } })
    const node: CanvasNode = {
      id: newNodeId(), createdBy: 'person', frame: { position: { x: 120, y: 240 } },
      data: { nodeType: 'node_group', title: 'Shots', config: { section } },
    }
    const read = vi.fn(() => ({ id, seq: 1, nodes: [node], edges: [] }))
    const tool = createCanvasReadTool({ canvasForSession: () => id, read })
    const result = await invoke(ctx, tool, { nodeIds: [node.id], depth: 'full' }, agent)
    if (result.isError) throw new Error(result.error.message)
    agent.session.append('tool/result', {
      turn: 0, step: 0,
      message: createToolResultMessage({ callId: ToolCallId('call-add'), content: result.content, isError: false }),
    }, { surfaceOp: 'append' })
    const event = (await agent.session.readEvents()).find(entry => entry.type === 'tool/result')
    if (event?.type !== 'tool/result') throw new Error('Missing canvas read result')
    const block = event.data.message.content[0]
    if (block?.type !== 'text') throw new Error('Missing canvas read text')
    expect(JSON.parse(block.text)).toMatchObject({ canvasId: id, seq: 1, nodes: [node] })
    expect(read).toHaveBeenCalledOnce()
  })

  it('counts M2 types present in the snapshot', async () => {
    const { ctx, agent } = await createTestAgent()
    const id = newCanvasId()
    const node: CanvasNode = {
      ...textNode(newNodeId(), '', '', 0),
      data: { nodeType: 'video_generation', title: 'Clip', prompt: '', params: {}, mediaSlots: {}, mediaView: { versions: [] } },
    }
    const tool = createCanvasReadTool({ canvasForSession: () => id, read: () => ({ id, seq: 1, nodes: [node], edges: [] }) })
    const result = await invoke(ctx, tool, {}, agent)
    expect(result).toMatchObject({ value: { typeCounts: { video_generation: 1, text: 0 } } })
  })

  it('reads paged summaries and selected full node data from one Host snapshot', async () => {
    const { ctx, agent } = await createTestAgent()
    const canvasId = newCanvasId()
    const first = textNode(newNodeId(), 'Scene', 'Morning light', 0)
    const second = textNode(newNodeId(), 'Dialogue', 'We begin here.', 320)
    const read = vi.fn(() => ({ id: canvasId, seq: 7, nodes: [first, second], edges: [] }))
    const tool = createCanvasReadTool({ canvasForSession: () => canvasId, read })

    const page = await invoke(ctx, tool, { limit: 1 }, agent)
    expect(page.isError).toBe(false)
    if (page.isError) throw new Error(page.error.message)
    expect(page.value).toMatchObject({ canvasId, seq: 7, depth: 'summary', totalNodes: 2, returnedNodes: 1, nextOffset: 1 })
    expect(page.value).toMatchObject({ nodes: [{ id: first.id, type: 'text', title: 'Scene' }] })
    expect(read).toHaveBeenCalledOnce()
    if (page.meta === undefined) throw new Error('Missing read presentation metadata')
    expect(readCanvasReadPresentation(page.meta)).toMatchObject({
      schema: 'hua.canvas.read.v1', canvasId, seq: 7, totalNodes: 2, returnedNodes: 1, nextOffset: 1,
    })

    const full = await invoke(ctx, tool, { nodeIds: [second.id], depth: 'full' }, agent)
    expect(full.isError).toBe(false)
    if (full.isError) throw new Error(full.error.message)
    expect(full.value).toMatchObject({ nodes: [{
      id: second.id,
      type: 'text',
      title: 'Dialogue',
      createdBy: 'agent',
      data: { nodeType: 'text', title: 'Dialogue', text: 'We begin here.' },
      frame: { position: { x: 320, y: 20 } },
    }] })
  })

  it('returns a corrective error for full reads without IDs and missing nodes', async () => {
    const { ctx, agent } = await createTestAgent()
    const canvasId = newCanvasId()
    const read = vi.fn(() => ({ id: canvasId, seq: 0, nodes: [], edges: [] }))
    const tool = createCanvasReadTool({ canvasForSession: () => canvasId, read })

    const missingScope = await invoke(ctx, tool, { depth: 'full' }, agent)
    expect(missingScope.isError).toBe(true)
    if (!missingScope.isError) throw new Error('Expected a rejected full read')
    expect(missingScope.error.info).toMatchObject({ code: 'HUA_CANVAS_INVALID_ARGS' })
    expect(read).not.toHaveBeenCalled()

    const missingNode = await invoke(ctx, tool, { nodeIds: [newNodeId()] }, agent)
    expect(missingNode.isError).toBe(true)
    if (!missingNode.isError) throw new Error('Expected a missing-node error')
    expect(missingNode.error.info).toMatchObject({ code: 'HUA_CANVAS_NODE_NOT_FOUND' })
  })
})

describe('canvas_update_node', () => {
  it('passes node content updates for text, image and video nodes in one atomic apply with the root origin', async () => {
    const { ctx, agent } = await createTestAgent()
    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const apply = vi.fn((_id: CanvasId, _ops: readonly CanvasOp[], _origin: Parameters<CanvasService['apply']>[2]): ApplyResult => ({ seq: 8, created: {} }))
    const tool = createCanvasUpdateNodeTool({ canvasForSession: () => canvasId, apply })
    const result = await invoke(ctx, tool, {
      nodeId,
      patch: { nodeType: 'video_generation', title: 'Opening', prompt: 'Updated prompt', params: { durationSeconds: 8 } },
    }, agent)

    expect(result.isError).toBe(false)
    if (result.isError) throw new Error(result.error.message)
    expect(apply).toHaveBeenCalledOnce()
    expect(apply.mock.calls[0]?.[0]).toBe(canvasId)
    expect(apply.mock.calls[0]?.[1]).toEqual([
      {
        op: 'update_node',
        nodeId,
        patch: { nodeType: 'video_generation', title: 'Opening', prompt: 'Updated prompt', params: { durationSeconds: 8 } },
      },
    ])
    expect(apply.mock.calls[0]?.[2]).toEqual({ author: 'agent', sessionId: agent.session.id, callId: 'root-call' })
    expect(result.value).toEqual({ canvasId, seq: 8, nodeId, fields: ['title', 'prompt', 'params'] })
    if (result.meta === undefined) throw new Error('Missing update presentation metadata')
    expect(readCanvasUpdateNodePresentation(result.meta)).toEqual({
      schema: 'hua.canvas.node-updated.v1', version: 1, canvasId, seq: 8, nodeId, fields: ['title', 'prompt', 'params'],
    })
  })

  it('rejects identity fields and empty updates before calling Canvas Service', async () => {
    const { ctx, agent } = await createTestAgent()
    const canvasId = newCanvasId()
    const apply = vi.fn((_id: CanvasId, _ops: readonly CanvasOp[], _origin: Parameters<CanvasService['apply']>[2]): ApplyResult => ({ seq: 1, created: {} }))
    const tool = createCanvasUpdateNodeTool({ canvasForSession: () => canvasId, apply })

    for (const args of [
      { nodeId: newNodeId() },
      { nodeId: newNodeId(), patch: { nodeType: 'text' } },
      { nodeId: newNodeId(), patch: { nodeType: 'text', createdBy: 'person' } },
    ]) {
      const result = await invoke(ctx, tool, args, agent)
      expect(result.isError).toBe(true)
      if (!result.isError) throw new Error('Expected a rejected update')
      expect(result.error.info?.code).toMatch(/INVALID/)
    }
    expect(apply).not.toHaveBeenCalled()
  })

  it('uses operation guidance when CNV rejects an update', async () => {
    const { ctx, agent } = await createTestAgent()
    const failure = new CanvasError('Canvas node type cannot change', 'HUA_CANVAS_OP_INVALID')
    const apply = vi.fn((_id: CanvasId, _ops: readonly CanvasOp[], _origin: Parameters<CanvasService['apply']>[2]): ApplyResult => { throw failure })
    const tool = createCanvasUpdateNodeTool({ canvasForSession: () => newCanvasId(), apply })
    const result = await invoke(ctx, tool, { nodeId: newNodeId(), patch: { nodeType: 'text', text: 'Hi' } }, agent)

    expect(result.isError).toBe(true)
    if (!result.isError) throw new Error('Expected a rejected update')
    expect(result.error.info).toMatchObject({ code: 'HUA_CANVAS_OP_INVALID' })
    expect(result.error.message).toContain('Canvas node type cannot change')
    expect(result.error.message).toContain('requested node fields or frame')
  })

  it('sends ordered image nodes to the shared collage transaction and reports the new node', async () => {
    const { ctx, agent } = await createTestAgent()
    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const additionalNodeIds = [newNodeId(), newNodeId()]
    const result = { status: 'created', seq: 9, nodeId: newNodeId(), mediaId: newMediaObjectId(), width: 320, height: 180 } as const
    const collageImages = vi.fn<NonNullable<CanvasService['collageImages']>>().mockResolvedValue(result)
    const tool = createCanvasUpdateNodeTool({ canvasForSession: () => canvasId, apply: vi.fn(), collageImages })
    const options = { layout: 'grid', gap: 0, background: '#112233', showNames: true }
    const collage = { ...options, additionalNodeIds }
    const response = await invoke(ctx, tool, { nodeId, collage }, agent)
    expect(response.isError).toBe(false)
    expect(collageImages.mock.calls[0]?.[0]).toEqual({ canvasId, nodeIds: [nodeId, ...additionalNodeIds], ...options })
    expect(collageImages.mock.calls[0]?.[1]).toMatchObject({ author: 'agent', sessionId: agent.session.id })
    expect(JSON.stringify(response)).toContain(result.nodeId)
    expect((await invoke(ctx, tool, { nodeId, collage, crop: { aspect: '1:1' } }, agent)).isError).toBe(true)
    expect((await invoke(ctx, tool, { nodeId, collage: { ...collage, gap: -1 } }, agent)).isError).toBe(true)
    expect(collageImages).toHaveBeenCalledOnce()
    collageImages.mockResolvedValue({ status: 'count', maxImages: 2 })
    expect((await invoke(ctx, tool, { nodeId, collage }, agent)).isError).toBe(true)
  })

  it('crops an image node by aspect ratio and subject position through the shared Host cropImage service', async () => {
    const { ctx, agent } = await createTestAgent()
    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const sourceMediaId = newMediaObjectId()
    const croppedMediaId = newMediaObjectId()
    const apply = vi.fn((_id: CanvasId, _ops: readonly CanvasOp[], _origin: Parameters<CanvasService['apply']>[2]): ApplyResult => ({ seq: 1, created: {} }))
    const cropImage = vi.fn<NonNullable<CanvasService['cropImage']>>(() => Promise.resolve({
      canvasId,
      seq: 15,
      nodeId,
      sourceNodeId: nodeId,
      sourceMediaId,
      mediaId: croppedMediaId,
      width: 960,
      height: 540,
      rect: { x: 0, y: 0, width: 960, height: 540 },
      versionNumber: 2,
    }))
    const tool = createCanvasUpdateNodeTool({ canvasForSession: () => canvasId, apply, cropImage })

    const result = await invoke(ctx, tool, {
      nodeId,
      crop: { aspect: '16:9', position: 'top' },
    }, agent)

    expect(result.isError).toBe(false)
    if (result.isError) throw new Error(result.error.message)
    expect(apply).not.toHaveBeenCalled()
    expect(cropImage).toHaveBeenCalledOnce()
    expect(cropImage.mock.calls[0]?.[0]).toEqual({
      canvasId,
      nodeId,
      aspect: '16:9',
      position: 'top',
    })
    expect(cropImage.mock.calls[0]?.[1]).toEqual({
      author: 'agent',
      sessionId: agent.session.id,
      callId: 'root-call',
    })
    expect(result.value).toEqual({
      canvasId,
      seq: 15,
      nodeId,
      fields: ['crop'],
      mediaId: croppedMediaId,
      width: 960,
      height: 540,
      versionNumber: 2,
    })
    expect(readCanvasUpdateNodePresentation(result.meta)).toEqual({
      schema: 'hua.canvas.node-updated.v1',
      version: 1,
      canvasId,
      seq: 15,
      nodeId,
      fields: ['crop'],
      mediaId: croppedMediaId,
      width: 960,
      height: 540,
      versionNumber: 2,
    })

    // Rejects passing both patch and crop or free aspect without rect.
    const both = await invoke(ctx, tool, {
      nodeId,
      patch: { nodeType: 'image_generation', title: 'X' },
      crop: { aspect: '1:1' },
    }, agent)
    expect(both.isError).toBe(true)

    const freeNoRect = await invoke(ctx, tool, {
      nodeId,
      crop: { aspect: 'free' },
    }, agent)
    expect(freeNoRect.isError).toBe(true)
  })
})
