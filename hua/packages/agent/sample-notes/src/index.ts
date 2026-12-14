/** End-to-end example of a Hua capability with one shared Host service. */

import { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { Session } from '@deepseek-ai/dsh-session'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { readSampleNotesPresentation } from './types.ts'
import type { SampleNote, SampleNotes } from './types.ts'

export type { SampleNote, SampleNotes, SampleNotesPresentation } from './types.ts'
export { sampleNotesToolMetadata } from './metadata.ts'

export const name = 'sample-notes'
export const inject = ['agents']

declare module '@deepseek-ai/cordis' {
  interface Context {
    sampleNotes: SampleNotesService
  }
}

/** Stable failures returned by sample-notes operations. */
export class SampleNotesError extends HarnessError {
  /** @param code - stable sample-notes failure code. @param message - correction guidance. */
  constructor(code: 'HUA_SAMPLE_NOTE_INVALID' | 'HUA_SAMPLE_NOTE_NOT_FOUND', message: string) {
    super(message, code)
    this.name = 'SampleNotesError'
  }
}

/** Service Definition and Host provider for notes reconstructed from Session tool results. */
export class SampleNotesService extends TypertRemoteService implements SampleNotes {
  constructor(ctx: Context) {
    super(ctx, 'sampleNotes')
  }

  /** List notes from the durable Session log. */
  @Remote('list')
  async remoteList(session: Session): Promise<readonly SampleNote[]> {
    return this.list(session)
  }

  /** List notes produced by successful calls in this Session. */
  async list(session: Pick<Session, 'readEvents'>): Promise<readonly SampleNote[]> {
    const events = await session.readEvents()
    const notes = new Map<string, SampleNote>()
    for (const event of events) {
      if (event.type !== 'tool/result' || event.data.message.isError) continue
      const meta: JsonValue | undefined = event.data.meta
      if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) continue
      const presentation = readSampleNotesPresentation(meta)
      if (presentation === null) continue
      for (const note of presentation.notes) {
        if (presentation.action === 'added') notes.set(note.id, note)
        if (presentation.action === 'removed') notes.delete(note.id)
      }
    }
    return [...notes.values()]
  }

  /** Validate one new note before returning it for durable tool-result recording. */
  add(callId: string, text: string): SampleNote {
    const normalized = text.trim()
    if (normalized.length === 0 || normalized.length > 280) {
      throw new SampleNotesError('HUA_SAMPLE_NOTE_INVALID', 'Write a note between 1 and 280 characters.')
    }
    return { id: callId, text: normalized }
  }

  /** Resolve one existing note before its removal is recorded by the tool result. */
  async remove(session: Pick<Session, 'readEvents'>, noteId: string): Promise<SampleNote> {
    const note = (await this.list(session)).find(item => item.id === noteId)
    if (note === undefined) {
      throw new SampleNotesError('HUA_SAMPLE_NOTE_NOT_FOUND', 'That note is no longer in this session. Use sample_note_list to refresh the note IDs.')
    }
    return note
  }
}

interface SampleNotesResult {
  readonly action: 'added' | 'listed' | 'removed'
  readonly notes: { id: string; text: string }[]
}

const output = {
  schema: {
    type: 'object',
    properties: {
      action: { type: 'string', required: true, enum: ['added', 'listed', 'removed'] },
      notes: {
        type: 'array',
        required: true,
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', required: true },
            text: { type: 'string', required: true },
          },
          additionalProperties: false,
        },
      },
    },
    additionalProperties: false,
  } as const,
  render: (_args: unknown, value: SampleNotesResult) => [{
    type: 'text' as const,
    text: value.action === 'added'
      ? `Saved note ${value.notes[0]?.id ?? ''}.`
      : value.action === 'removed'
        ? 'Removed the note.'
        : JSON.stringify(value.notes),
  }],
  presentationMeta: (_args: unknown, value: SampleNotesResult): JsonValue => ({
    version: 1,
    action: value.action,
    notes: value.notes.map(note => ({ id: note.id, text: note.text })),
  }),
}

/** Define the three Agent actions over the shared notes service. */
/**
 * Define add, list, and remove actions backed by the shared Host service.
 * @param service - the Host capability whose methods these tools call.
 * @returns the three model-visible tool definitions.
 */
export function createSampleNotesTools(service: SampleNotesService): readonly ToolDefinition[] {
  return [
    defineTool({
      name: 'sample_note_add',
      description: 'Save one short note in the current conversation when the user asks you to remember something. This changes the conversation notes and has no monetary cost.',
      parameters: {
        text: { type: 'string', required: true, description: 'Note text, 1–280 characters.' },
      },
      output,
      execute(args, exec) {
        requireAgent(exec.agent)
        const note = service.add(exec.callId, args.text)
        return Promise.resolve({ action: 'added' as const, notes: [note] })
      },
    }),
    defineTool({
      name: 'sample_note_list',
      description: 'List notes saved in the current conversation when the user asks what you have remembered. This only reads conversation notes.',
      parameters: {},
      output,
      async execute(_args, exec) {
        const agent = requireAgent(exec.agent)
        return { action: 'listed' as const, notes: [...await service.list(agent.session)] }
      },
    }),
    defineTool({
      name: 'sample_note_remove',
      description: 'Remove a saved note from the current conversation when the user asks to forget it. Use sample_note_list first to identify the note.',
      parameters: {
        note_id: { type: 'string', required: true, description: 'ID of the saved note to remove.' },
      },
      output,
      async execute(args, exec) {
        const agent = requireAgent(exec.agent)
        const note = await service.remove(agent.session, args.note_id)
        return { action: 'removed' as const, notes: [note] }
      },
    }),
  ]
}

/** Install the service and scoped Agent tools. */
export function apply(ctx: Context): void {
  const service = new SampleNotesService(ctx)
  const tools = createSampleNotesTools(service)
  const registrations = new Map<Agent, () => void | Promise<void>>()
  ctx.effect(() => async () => {
    const disposals = [...registrations.values()]
    registrations.clear()
    await Promise.all(disposals.map(dispose => Promise.resolve(dispose())))
  }, 'sample-notes: Agent tool registrations')
  ctx.inject(['agents'], scoped => {
    scoped.on('agent/created', ({ agent }) => {
      const dispose = agent.ctx.effect(() => {
        const unregister = tools.map(tool => agent.ctx.tools.register(tool))
        return () => { for (const unregisterTool of unregister) unregisterTool() }
      }, 'sample-notes: Agent tools')
      registrations.set(agent, dispose)
    })
    scoped.on('agent/disposed', ({ agent }) => {
      const dispose = registrations.get(agent)
      registrations.delete(agent)
      if (dispose) {
        void Promise.resolve(dispose()).catch((error: unknown) => {
          ctx.logger('sample-notes').warn('Failed to unregister Agent tools', { error })
        })
      }
    })
  })
}

function requireAgent(agent: Agent | undefined): Agent {
  if (agent !== undefined) return agent
  throw new SampleNotesError('HUA_SAMPLE_NOTE_INVALID', 'Use this tool from a conversation with an Agent.')
}
