import { Context } from '@deepseek-ai/cordis'
import { createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId, SessionSeq, type Session, type SessionEvent } from '@deepseek-ai/dsh-session'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { executeDefinitionFixture } from '@deepseek-ai/dsh-tool-testkit'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { describe, expect, it, onTestFinished } from 'vitest'
import { createSampleNotesTools, SampleNotesError, SampleNotesService, sampleNotesToolMetadata } from '../src/index.ts'
import type { SampleNotesPresentation } from '../src/types.ts'

function resultEvent(meta: SampleNotesPresentation, isError = false): SessionEvent {
  return {
    type: 'tool/result',
    seq: SessionSeq(0),
    time: 1,
    data: {
      turn: 0,
      step: 0,
      message: createToolResultMessage({ callId: ToolCallId('call'), content: [], isError }),
      meta: presentationJson(meta),
    },
    surfaceOp: 'append',
  }
}

async function createTestAgent(): Promise<{ ctx: Context; agent: Agent }> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx, { tools: { mode: 'native' } })
  const harness = await mountAgentLoopTestHarness(ctx)
  const agent = await harness.create(SessionId('sample-notes-test'))
  return { ctx, agent }
}

async function invoke(
  ctx: Context,
  agent: Agent,
  tool: ReturnType<typeof createSampleNotesTools>[number],
  callId: string,
  args: unknown,
): Promise<unknown> {
  const result = await executeDefinitionFixture(ctx, tool, {
    callId: ToolCallId(callId),
    name: tool.name,
    arguments: args,
    agent,
    signal: new AbortController().signal,
  })
  if (result.isError) throw Object.assign(new Error(result.error.message), { code: result.error.info?.code })
  return result.value
}

function recordResult(session: Session, callId: string, presentation: SampleNotesPresentation, isError = false): void {
  session.append('tool/result', {
    turn: 0,
    step: 0,
    message: createToolResultMessage({ callId: ToolCallId(callId), content: [], isError }),
    meta: presentationJson(presentation),
  }, { surfaceOp: 'append' })
}

function presentationJson(presentation: SampleNotesPresentation) {
  return {
    version: presentation.version,
    action: presentation.action,
    notes: presentation.notes.map(note => ({ id: note.id, text: note.text })),
  }
}

describe('sample-notes Host capability', () => {
  it('classifies each tool by its read or draft effect', () => {
    expect(sampleNotesToolMetadata).toEqual({
      sample_note_add: { sideEffect: 'draft', kind: 'instant', produces: ['session_note'] },
      sample_note_list: { sideEffect: 'read', kind: 'instant', requires: ['session_note'] },
      sample_note_remove: { sideEffect: 'draft', kind: 'instant', requires: ['session_note'] },
    })
  })

  it('validates and normalizes notes before the tool result records them', () => {
    const service = new SampleNotesService(new Context())
    expect(service.add('call-1', '  A remembered detail  ')).toEqual({ id: 'call-1', text: 'A remembered detail' })
    expect(() => service.add('call-2', '   ')).toThrow(SampleNotesError)
    expect(() => service.add('call-3', 'x'.repeat(281))).toThrow(SampleNotesError)
  })

  it('routes add, list, and remove Agent calls through the Host service', async () => {
    const { ctx, agent } = await createTestAgent()
    const events: SessionEvent[] = []
    const service = new SampleNotesService(new Context())
    const [add, list, remove] = createSampleNotesTools(service)
    const added = await invoke(ctx, agent, add!, 'call-add', { text: 'A remembered detail' }) as { action: string; notes: { id: string; text: string }[] }
    expect(added).toEqual({ action: 'added', notes: [{ id: 'call-add', text: 'A remembered detail' }] })
    recordResult(agent.session, 'call-add', { version: 1, action: 'added', notes: added.notes })
    events.push(resultEvent({ version: 1, action: 'added', notes: added.notes }))
    await expect(new SampleNotesService(new Context()).list({ readEvents: async () => structuredClone(events) })).resolves.toEqual(added.notes)
    await expect(invoke(ctx, agent, list!, 'call-list', {})).resolves.toEqual({ action: 'listed', notes: added.notes })
    await expect(invoke(ctx, agent, remove!, 'call-remove', { note_id: 'call-add' })).resolves.toEqual({
      action: 'removed', notes: [{ id: 'call-add', text: 'A remembered detail' }],
    })
    recordResult(agent.session, 'call-remove', { version: 1, action: 'removed', notes: [{ id: 'call-add', text: 'A remembered detail' }] })
    events.push(resultEvent({ version: 1, action: 'removed', notes: [{ id: 'call-add', text: 'A remembered detail' }] }))
    await expect(service.list({ readEvents: async () => events })).resolves.toEqual([])
    await expect(new SampleNotesService(new Context()).list({ readEvents: async () => structuredClone(events) })).resolves.toEqual([])
  })

  it('returns corrective stable errors for invalid additions and stale removals', async () => {
    const { ctx, agent } = await createTestAgent()
    const service = new SampleNotesService(new Context())
    const [add, , remove] = createSampleNotesTools(service)

    await expect(invoke(ctx, agent, add!, 'error-add', { text: '  ' })).rejects.toHaveProperty('code', 'HUA_SAMPLE_NOTE_INVALID')
    await expect(invoke(ctx, agent, add!, 'error-add-message', { text: '  ' })).rejects.toThrow('1 and 280 characters')
    await expect(invoke(ctx, agent, remove!, 'error-remove', { note_id: 'stale' })).rejects.toHaveProperty('code', 'HUA_SAMPLE_NOTE_NOT_FOUND')
    await expect(invoke(ctx, agent, remove!, 'error-remove-message', { note_id: 'stale' })).rejects.toThrow('sample_note_list')
  })

  it('ignores failed tool calls while rebuilding Session state', async () => {
    const note = { id: 'call-add', text: 'Remember this' }
    const session = { readEvents: async () => [resultEvent({ version: 1, action: 'added', notes: [note] }, true)] }
    await expect(new SampleNotesService(new Context()).list(session)).resolves.toEqual([])
  })

  it('returns the recorded note when removing a note in the Session log', async () => {
    const note = { id: 'call-add', text: 'Remember this' }
    const saved = resultEvent({ version: 1, action: 'added', notes: [note] })
    await expect(new SampleNotesService(new Context()).remove({ readEvents: async () => [saved] }, note.id)).resolves.toEqual(note)
  })

  it('rejects removal of a note absent from the Session log', async () => {
    const service = new SampleNotesService(new Context())
    await expect(service.remove({ readEvents: async () => [] }, 'missing')).rejects.toMatchObject({ code: 'HUA_SAMPLE_NOTE_NOT_FOUND' })
  })
})
