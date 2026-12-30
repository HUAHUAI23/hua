import type { CapabilityPack } from '../agent-kernel/public/capability'
import { editingTools } from './editing/editing'
import { createEditingPack } from './editing/pack'
import { roomTools, type RoomPort } from './editing/room-tools'
export { roomCommand, type RoomPort, type RoomCommand } from './editing/room-tools'
import { createVideoStudioPack } from './video-studio/pack'
import type { ProductionPorts } from './video-studio/ports'

/**
 * Capability packs (docs/design/agent-plaza/08): what the platform can do for an agent, grouped
 * by domain. A pack depends on the kernel's tool contract and on ports of its own, never on a
 * production module and never on an agent.
 */
export const createCapabilityPacks = (ports: { production: ProductionPorts; room?: RoomPort }): CapabilityPack[] => {
  const studio = createVideoStudioPack(ports.production)
  const editing = editingTools(ports.production)
  const room = ports.room ? roomTools(ports.room) : []
  const shared = editing.filter(tool => ['watch', 'list_takes'].includes(tool.name))
  const handoff = room.filter(tool => ['handoff_editroom', 'read_room', 'read_room_source', 'ask_pickup_question', 'return_pickup'].includes(tool.name))
  const video = { ...studio, tools: [...studio.tools, ...shared, ...handoff] }
  return ports.room ? [video, createEditingPack(studio, editing, room)] : [video]
}

export type { ProductionPorts } from './video-studio/ports'
