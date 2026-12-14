import { Context } from '@deepseek-ai/cordis'
import { createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionId, SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import { executeDefinitionFixture } from '@deepseek-ai/dsh-tool-testkit'
import { newCanvasId, newNodeId } from '@hua/ids'
import { CanvasError } from '@hua/canvas'
import type { CanvasId, NodeId } from '@hua/ids'
import type { ApplyResult, CanvasOp, CanvasService } from '@hua/canvas'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { canvasToolMetadata, createCanvasAddNodesTool } from '../src/index.ts'
import { readCanvasNodesAddedPresentation } from '../src/types.ts'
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
    expect(canvasToolMetadata).toEqual({
      canvas_add_nodes: { sideEffect: 'draft', kind: 'instant', requires: ['canvas'], produces: ['canvas-node', 'canvas-change'] },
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
    expect(result.error.message).toContain('bound canvas')
    expect(apply).not.toHaveBeenCalled()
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
      { nodes: [{ title: ' ', text: 'Text' }] },
      { nodes: [{ title: 'Title', text: '\n ' }] },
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
    expect(result.error.message).toContain('Correct the text-node content')
    expect(apply).toHaveBeenCalledOnce()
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
