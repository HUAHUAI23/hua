import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolCallId, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import { describe, expect, it } from 'vitest'
import { createSampleNotesTools, SampleNotesError, SampleNotesService, sampleNotesToolMetadata } from '../src/index.ts'
import type { SampleNotesPresentation } from '../src/types.ts'

function resultEvent(meta: { presentationMeta: SampleNotesPresentation }, isError = false): SessionEvent {
  return {
    type: 'tool/result',
    seq: 0,
    data: { turn: 0, step: 0, message: { role: 'tool', toolCallId: brandString<ToolCallId>('call'), content: [], isError }, meta },
  } as SessionEvent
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
    expect(() => service.add('call-2', '   ')).toThrowError(SampleNotesError)
    expect(() => service.add('call-3', 'x'.repeat(281))).toThrowError(SampleNotesError)
  })

  it('routes add, list, and remove Agent calls through the Host service', async () => {
    const events: SessionEvent[] = []
    const session = {
      id: brandString('session-1'),
      readEvents: async () => events,
    } as Session
    const service = new SampleNotesService(new Context())
    const [add, list, remove] = createSampleNotesTools(service)
    const agent = { session } as Agent
    const invoke = (tool: typeof add, callId: string, args: unknown): Promise<unknown> => tool.execute(args, {
      callId: brandString<ToolCallId>(callId),
      name: tool.name,
      arguments: args,
      agent,
      signal: new AbortController().signal,
      deferContext: () => {},
      concludeTurn: () => {},
    } as ToolRunContext)

    const added = await invoke(add!, 'call-add', { text: 'A remembered detail' }) as { action: string; notes: { id: string; text: string }[] }
    expect(added).toEqual({ action: 'added', notes: [{ id: 'call-add', text: 'A remembered detail' }] })
    events.push(resultEvent({ presentationMeta: { version: 1, action: 'added', notes: added.notes } }))
    const restoredSession = { readEvents: async () => structuredClone(events) } as Session
    await expect(new SampleNotesService(new Context()).list(restoredSession)).resolves.toEqual(added.notes)
    await expect(invoke(list!, 'call-list', {})).resolves.toEqual({ action: 'listed', notes: added.notes })
    await expect(invoke(remove!, 'call-remove', { note_id: 'call-add' })).resolves.toEqual({
      action: 'removed', notes: [{ id: 'call-add', text: 'A remembered detail' }],
    })
    events.push(resultEvent({ presentationMeta: { version: 1, action: 'removed', notes: [{ id: 'call-add', text: 'A remembered detail' }] } }))
    await expect(service.list(session)).resolves.toEqual([])
    await expect(new SampleNotesService(new Context()).list({ readEvents: async () => structuredClone(events) })).resolves.toEqual([])
  })

  it('returns corrective stable errors for invalid additions and stale removals', async () => {
    const service = new SampleNotesService(new Context())
    const [add, , remove] = createSampleNotesTools(service)
    const agent = { session: { readEvents: async () => [] } } as Agent
    const invoke = (tool: typeof add, args: unknown) => tool.execute(args, {
      callId: brandString<ToolCallId>('error-call'),
      name: tool.name,
      arguments: args,
      agent,
      signal: new AbortController().signal,
      deferContext: () => {},
      concludeTurn: () => {},
    } as ToolRunContext)

    await expect(invoke(add!, { text: '  ' })).rejects.toMatchObject({
      code: 'HUA_SAMPLE_NOTE_INVALID',
      message: expect.stringContaining('1 and 280 characters'),
    })
    await expect(invoke(remove!, { note_id: 'stale' })).rejects.toMatchObject({
      code: 'HUA_SAMPLE_NOTE_NOT_FOUND',
      message: expect.stringContaining('sample_note_list'),
    })
  })

  it('ignores failed tool calls while rebuilding Session state', async () => {
    const note = { id: 'call-add', text: 'Remember this' }
    const session = { readEvents: async () => [resultEvent({ version: 1, action: 'added', notes: [note] }, true)] } as Session
    await expect(new SampleNotesService(new Context()).list(session)).resolves.toEqual([])
  })

  it('returns the recorded note when removing a note in the Session log', async () => {
    const note = { id: 'call-add', text: 'Remember this' }
    const saved = resultEvent({ presentationMeta: { version: 1, action: 'added', notes: [note] } })
    await expect(new SampleNotesService(new Context()).remove({ readEvents: async () => [saved] }, note.id)).resolves.toEqual(note)
  })

  it('rejects removal of a note absent from the Session log', async () => {
    const service = new SampleNotesService(new Context())
    await expect(service.remove({ readEvents: async () => [] }, 'missing')).rejects.toMatchObject({ code: 'HUA_SAMPLE_NOTE_NOT_FOUND' })
  })
})
