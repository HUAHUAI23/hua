import { z } from 'zod'
import type { AgentTool, ToolContext } from '../../agent-kernel/public/capability'

import { roomCommand, RoomResponseSchema, type RoomCommand } from '@mina/contracts/modules/production/edit-protocol'
export { roomCommand, type RoomCommand }
export type RoomPort = (
  context: Pick<ToolContext, 'sessionId' | 'accountId' | 'idempotencyKey'>,
  command: RoomCommand,
  by: 'agent' | 'person',
) => Promise<unknown>

export const roomTools = (run: RoomPort): AgentTool[] => {
  const tool = (name: string, action: RoomCommand['action'], description: string): AgentTool => {
    const schema = roomCommand.options.find((option) => option.shape.action.value === action)!
    return {
      name,
      description: () => description,
      when: (settings) => settings.editing === 'advanced',
      parameters: z.object(Object.fromEntries(Object.entries(schema.shape).filter(([key]) => key !== 'action'))),
      kind: 'instant',
      sideEffect: ['read', 'source', 'audio'].includes(action) ? 'read' : 'draft',
      execution: { kind: 'local' },
      requires: [],
      produces: [],
      execute: async (context, args) => {
        const command = schema.parse({ ...(args as object), action: schema.shape.action.value })
        const result = await run(context, command, 'agent')
        return { status: 'ok', summary: name + ' completed. See the structured result.', data: result }
      },
    }
  }
  return [
    {
      name: 'import_attachment',
      description: () => 'Add a user audio, video or image attachment from this editor conversation to the bin by its exact attachment handle. This does not change the cut. Use the returned mediaObjectId with measure_audio or write_edit.',
      when: settings => settings.editing === 'advanced' && settings.editingOwner === 'editor',
      parameters: z.object({ handle: z.string().min(1).max(512) }),
      kind: 'instant', sideEffect: 'draft', execution: { kind: 'local' }, requires: [], produces: [],
      execute: async (context, args) => {
        const attachment = await context.attachment(String(args.handle))
        if (!attachment) return { status: 'error', summary: 'Use a user attachment handle from this editor conversation.' }
        const { ref: mediaObjectId, name } = attachment
        const result = await run(context, { action: 'add', mediaObjectId, name: name.slice(0, 512) }, 'agent')
        const item = RoomResponseSchema.parse(result).media.find(m => m.media === mediaObjectId && !m.missing)
        if (!item) return { status: 'error', summary: 'The file was not added to the bin. Check the attachment format.' }
        return { status: 'ok', summary: 'In bin: ' + name + ' (' + item.kind + ') ' + mediaObjectId, data: { mediaObjectId, kind: item.kind, duration: item.duration } }
      },
    },
    tool(
      'handoff_editroom',
      'handoff',
      'First handoff requires a nonempty storyboard with a successful video output for every shot. Reopen or update an existing room even during pickups. A handoff is not delivery.',
    ),
    tool(
      'read_room',
      'read',
      'Read the shared editing requirements, history, uploads and pickup requests. For older materials or events pass nextMediaBefore as mediaBefore or nextEventBefore as eventBefore. Optionally read an earlier version.',
    ),
    tool(
      'write_requirements',
      'write',
      'Save the complete editing requirements against baseVersion. Attribute your assumptions and preserve human requests.',
    ),
    tool(
      'propose_pickup',
      'pickup',
      'Propose a new or revised VIDEO shot only. Never use for attachments, music, or failed exports. Include relevant versions, reason and timeline. Only a human can dispatch to production. No spending authority.',
    ),
    tool(
      'read_room_source',
      'source',
      'Read an original message or document snapshot from the handoff by sourceId. Use watch with take=mediaObjectId to inspect a reference image. Follow nextOffset to continue.',
    ),
    tool(
      'measure_audio',
      'audio',
      'Measure the selected audio or video in the bin. Duration and silence ranges in ms, peak in dBFS, normalized waveform. No speech interpretation.',
    ),
    tool('revise_pickup', 'revise', 'Revise a pending proposal with the current revision and full desired details.'),
    tool('ask_pickup_question', 'question', 'Ask for clarification on a confirmed pickup.'),
    tool('cancel_pickup', 'cancel', 'Withdraw an open pickup. Already submitted work may still arrive.'),
    tool(
      'return_pickup',
      'return',
      'Report the outcome of a pickup to the editor, including refusals or failures. All prior takes remain available.',
    ),
  ]
}
