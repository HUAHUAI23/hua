import type {
  FreeChatAccountOutput, FreeChatConversationSummary, FreeChatLane, FreeChatOutputSummary, FreeChatPack, FreeChatPresetSummary, FreeChatProject,
} from '@mina/contracts/modules/free-chat'
import { previewText } from '@mina/contracts/modules/free-chat'

import type {
  AccountOutputRecord, CompactionRecord, ConversationRecord, LaneRecord, OutputRecord, PackRecord, PresetRecord, PresetRevisionRecord, ProjectRecord, ReferenceRecord,
} from '../free-chat.repository'

export const presetSummaryView = (preset: PresetRecord): FreeChatPresetSummary => ({
  id: preset.id, packId: preset.packId, name: preset.name, summary: preset.summary, revision: preset.revision,
  sortOrder: preset.sortOrder, hidden: false, updatedAt: preset.updatedAt,
})

export const packView = (pack: PackRecord, presets: readonly PresetRecord[]): FreeChatPack => ({
  id: pack.id, name: pack.name, description: pack.description, isDefault: pack.isDefault, sortOrder: pack.sortOrder,
  source: pack.marketListingId ? 'market' : 'user', exportable: !pack.marketListingId,
  presets: presets.filter(preset => preset.packId === pack.id).map(presetSummaryView), updatedAt: pack.updatedAt,
})

export const conversationSummaryView = (record: ConversationRecord): FreeChatConversationSummary => ({
  id: record.threadId,
  ...(record.title ? { title: record.title } : {}),
  ...(record.model ? { model: record.model } : {}),
  ...(record.lastMessageAt ? { lastMessageAt: record.lastMessageAt } : {}),
  ...(record.pinnedAt ? { pinnedAt: record.pinnedAt } : {}),
  packId: record.packId ?? null,
  ...(record.projectId ? { projectId: record.projectId } : {}),
  running: record.running,
  unread: !record.running && Boolean(record.lastMessageAt && (!record.lastReadAt || record.lastMessageAt > record.lastReadAt)),
  createdAt: record.createdAt,
  updatedAt: record.updatedAt,
})

export const outputSummaryView = (output: OutputRecord): FreeChatOutputSummary => ({
  id: output.id, name: output.name, revision: output.revision, charCount: output.charCount, preview: previewText(output.content, 200),
  ...(output.sourceLaneId ? { sourceLaneId: output.sourceLaneId } : {}), ...(output.sourceMessageId ? { sourceMessageId: output.sourceMessageId } : {}),
  ...(output.origin ? { origin: {
    outputId: output.origin.outputId, conversationId: output.origin.threadId, revision: output.origin.revision, available: output.origin.available ?? false,
    ...(output.origin.title ? { conversationTitle: output.origin.title } : {}),
  } } : {}),
  createdAt: output.createdAt, updatedAt: output.updatedAt,
})

export const accountOutputView = (output: AccountOutputRecord): FreeChatAccountOutput => ({
  ...outputSummaryView(output), conversationId: output.threadId, ...(output.conversationTitle ? { conversationTitle: output.conversationTitle } : {}),
  ...(output.projectId ? { projectId: output.projectId } : {}),
})

export const projectView = (project: ProjectRecord): FreeChatProject => ({
  id: project.id, name: project.name, conversationCount: project.conversationCount,
  ...(project.lastMessageAt ? { lastMessageAt: project.lastMessageAt } : {}), createdAt: project.createdAt, updatedAt: project.updatedAt,
})

export const laneView = (lane: LaneRecord, context: {
  revision?: PresetRevisionRecord
  preset?: PresetRecord
  references: readonly ReferenceRecord[]
  compaction?: CompactionRecord
}): FreeChatLane => ({
  id: lane.id,
  ordinal: lane.ordinal,
  name: lane.name,
  preset: lane.presetId && lane.presetRevision ? {
    id: lane.presetId, revision: lane.presetRevision, name: context.revision?.name ?? context.preset?.name ?? lane.name, hidden: Boolean(lane.systemPreset),
    outdated: Boolean(context.preset && !context.preset.deleted && (lane.systemPreset ? context.preset.revision !== lane.presetRevision : context.preset.revision > lane.presetRevision)),
    deleted: !context.preset || context.preset.deleted,
  } : null,
  carry: lane.carry,
  ...(lane.compress ? { compress: lane.compress } : {}),
  status: lane.status,
  seed: lane.seed,
  references: context.references.map(reference => ({
    position: reference.position, kind: reference.kind, ...(reference.sourceLaneId ? { sourceLaneId: reference.sourceLaneId } : {}),
    sourceLabel: reference.sourceLabel, turnCount: reference.turnCount, omittedTurns: reference.omittedTurns,
    tokenEstimate: reference.tokenEstimate, sourceUserOrders: reference.sourceUserOrders,
  })),
  ...(lane.compressSource ? { compressSource: lane.compressSource } : {}),
  ...(lane.createdFromMessageId ? { createdFromMessageId: lane.createdFromMessageId } : {}),
  autoCompaction: lane.autoCompaction ?? null,
  ...(context.compaction ? { compaction: {
    seq: context.compaction.seq, upToOrder: context.compaction.upToOrder, foldedTurns: context.compaction.foldedTurns,
    tokenEstimate: context.compaction.tokenEstimate, trigger: context.compaction.trigger, status: context.compaction.status,
    ...(context.compaction.model ? { model: context.compaction.model } : {}), createdAt: context.compaction.createdAt,
  } } : {}),
  ...(lane.lastMessageAt ? { lastMessageAt: lane.lastMessageAt } : {}),
  createdAt: lane.createdAt,
})
