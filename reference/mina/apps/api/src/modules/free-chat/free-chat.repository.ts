/** Persistence boundary of free chat (docs/design/free-chat/02). */
import type { ChatMessagePart, ChatMessageRole, ChatMessageStatus } from '@mina/contracts/modules/chat'
import type {
  AutoCompaction, CarryCompression, CompactionTrigger, LaneCarry, LaneStatus, ReferenceContent, SeedRange,
} from '@mina/contracts/modules/free-chat'

import type { MinaDbTransaction } from '../../db/client'

export interface PackRecord {
  id: string
  accountId: string
  name: string
  description: string
  isDefault: boolean
  sortOrder: number
  marketListingId?: string
  updatedAt: string
}

export interface PresetRecord {
  id: string
  accountId: string
  packId: string
  name: string
  summary: string
  systemPrompt: string
  revision: number
  sortOrder: number
  deleted: boolean
  updatedAt: string
}

export interface PresetRevisionRecord {
  presetId: string
  revision: number
  name: string
  systemPrompt: string
}

export interface ConversationRecord {
  threadId: string
  accountId: string
  packId?: string
  title?: string
  model?: string
  activeLaneId: string
  laneCount: number
  outputCount: number
  pinnedAt?: string
  lastReadAt?: string
  lastMessageAt?: string
  autoCompaction?: AutoCompaction
  projectId?: string
  running: boolean
  createdAt: string
  updatedAt: string
}

export interface ProjectRecord {
  id: string
  accountId: string
  name: string
  conversationCount: number
  lastMessageAt?: string
  createdAt: string
  updatedAt: string
}

export interface LaneRecord {
  id: string
  accountId: string
  threadId: string
  ordinal: number
  name: string
  presetId?: string
  systemPreset?: PresetRevisionRecord
  presetRevision?: number
  carry: LaneCarry
  compress?: CarryCompression
  seed: SeedRange[]
  seedTokenEstimate: number
  status: LaneStatus
  compressSource?: SeedRange[]
  autoCompaction?: AutoCompaction
  createdFromMessageId?: string
  lastMessageAt?: string
  createdAt: string
}

export interface ReferenceRecord {
  laneId: string
  position: number
  kind: 'transcript' | 'summary'
  sourceLaneId?: string
  sourceLabel: string
  summaryMessageId?: string
  content: string
  contentMode: ReferenceContent
  turnCount: number
  omittedTurns: number
  sourceUserOrders: number[]
  tokenEstimate: number
}

export interface CompactionRecord {
  laneId: string
  seq: number
  upToOrder: number
  foldedTurns: number
  summary: string
  tokenEstimate: number
  trigger: CompactionTrigger
  model?: string
  runId?: string
  status: 'active' | 'reverted'
  createdAt: string
}

export interface OutputRecord {
  id: string
  accountId: string
  threadId: string
  name: string
  content: string
  revision: number
  charCount: number
  sourceLaneId?: string
  sourceMessageId?: string
  origin?: OutputOrigin
  createdAt: string
  updatedAt: string
}

/** The output a copy was taken from; title and availability are read with the list. */
export interface OutputOrigin {
  outputId: string
  threadId: string
  revision: number
  title?: string
  available?: boolean
}

/** An output with the conversation it lives in, for reading across conversations. */
export interface AccountOutputRecord extends OutputRecord {
  conversationTitle?: string
  projectId?: string
}

/** What context assembly reads of a message without touching its parts. */
export interface MessageMeta {
  id: string
  role: ChatMessageRole
  status: ChatMessageStatus
  orderIndex: number
  laneId?: string
  tokenEstimate: number
  preview: string
  /** The first part's type; marks compression request / summary messages. */
  firstPartType?: ChatMessagePart['type']
}

export interface MessageBody extends MessageMeta {
  parts: ChatMessagePart[]
  createdAt: string
  updatedAt: string
}

export interface NewLane {
  id: string
  name: string
  presetId?: string
  systemPreset?: PresetRevisionRecord
  presetRevision?: number
  carry: LaneCarry
  compress?: CarryCompression
  seed: SeedRange[]
  seedTokenEstimate: number
  status: LaneStatus
  compressSource?: SeedRange[]
  createdFromMessageId?: string
  references: Omit<ReferenceRecord, 'laneId'>[]
}

export interface FreeChatRepository {
  // Packs and presets
  listPacks(accountId: string): Promise<{ packs: PackRecord[]; presets: PresetRecord[] }>
  ensureDefaultPack(accountId: string, input: { id: string; name: string; description: string }): Promise<void>
  findPack(accountId: string, packId: string): Promise<PackRecord | undefined>
  countPacks(accountId: string): Promise<number>
  createPack(input: { id: string; accountId: string; name: string; description: string }): Promise<PackRecord>
  updatePack(accountId: string, packId: string, input: { name?: string | undefined; description?: string | undefined }): Promise<PackRecord | undefined>
  deletePack(accountId: string, packId: string): Promise<boolean>
  reorderPacks(accountId: string, ids: readonly string[]): Promise<void>
  findPreset(accountId: string, presetId: string, options?: { includeDeleted?: boolean }): Promise<PresetRecord | undefined>
  countPresets(accountId: string, packId: string): Promise<number>
  createPreset(input: { id: string; accountId: string; packId: string; name: string; summary: string; systemPrompt: string }): Promise<PresetRecord>
  /** Writes a new revision only when the prompts or the name change. */
  updatePreset(accountId: string, presetId: string, input: { [K in 'name' | 'summary' | 'systemPrompt' | 'packId']?: PresetRecord[K] | undefined }): Promise<PresetRecord | undefined>
  deletePreset(accountId: string, presetId: string): Promise<boolean>
  reorderPresets(accountId: string, packId: string, ids: readonly string[]): Promise<void>
  findPresetRevision(presetId: string, revision: number): Promise<PresetRevisionRecord | undefined>
  countLanesOnOlderRevision(accountId: string, presetId: string, revision: number): Promise<number>
  importPack(input: { accountId: string; packId: string; name: string; description: string; presets: Array<{ id: string; name: string; summary: string; systemPrompt: string }> }): Promise<PackRecord>

  // Conversations
  createConversation(input: { threadId: string; accountId: string; userId: string; lane: NewLane; packId?: string; projectId?: string }): Promise<void>
  /** Newest first; unpinned only, unless a project is named (a project lists all of its own). */
  listConversations(input: { accountId: string; limit: number; before?: { at: string; id: string }; q?: string; projectId?: string; unfiled?: boolean }): Promise<ConversationRecord[]>
  listPinnedConversations(accountId: string): Promise<ConversationRecord[]>
  findConversation(accountId: string, threadId: string): Promise<ConversationRecord | undefined>
  updateConversation(accountId: string, threadId: string, input: { pinnedAt?: string | null; lastReadAt?: string; autoCompaction?: AutoCompaction | null; activeLaneId?: string; deletedAt?: string | null; packId?: string | null; projectId?: string | null }): Promise<boolean>

  // Projects
  listProjects(accountId: string): Promise<ProjectRecord[]>
  findProject(accountId: string, projectId: string): Promise<ProjectRecord | undefined>
  createProject(input: { id: string; accountId: string; name: string }): Promise<ProjectRecord>
  renameProject(accountId: string, projectId: string, name: string): Promise<boolean>
  /** Its conversations stay, out of any project. */
  deleteProject(accountId: string, projectId: string): Promise<boolean>
  countProjects(accountId: string): Promise<number>
  countPinned(accountId: string): Promise<number>
  listDeletedConversations(before: string, limit: number): Promise<string[]>

  // Lanes
  listLanes(threadId: string): Promise<LaneRecord[]>
  findLane(threadId: string, laneId: string): Promise<LaneRecord | undefined>
  createLane(input: { accountId: string; threadId: string; userId: string; lane: NewLane; activate: boolean }): Promise<LaneRecord>
  updateLane(threadId: string, laneId: string, input: { name?: string | undefined; autoCompaction?: AutoCompaction | null | undefined }): Promise<LaneRecord | undefined>
  setLaneStatus(threadId: string, laneId: string, status: LaneStatus, tx?: MinaDbTransaction): Promise<void>
  /** Replaces the lane's compressed history with verbatim reference blocks. */
  replaceLaneReferences(threadId: string, laneId: string, input: { references: Omit<ReferenceRecord, 'laneId'>[]; seed?: SeedRange[]; status: LaneStatus }): Promise<void>
  touchLane(threadId: string, laneId: string, at: string): Promise<void>
  listReferences(laneIds: readonly string[]): Promise<ReferenceRecord[]>
  upsertSummaryReference(input: Omit<ReferenceRecord, 'position'> & { accountId: string }, tx?: MinaDbTransaction): Promise<void>

  // Compactions
  latestCompactions(laneIds: readonly string[]): Promise<CompactionRecord[]>
  listCompactions(laneId: string): Promise<CompactionRecord[]>
  findCompaction(laneId: string, seq: number): Promise<CompactionRecord | undefined>
  insertCompaction(input: Omit<CompactionRecord, 'seq' | 'status' | 'createdAt'> & { accountId: string; userId?: string; keep: number }, tx?: MinaDbTransaction): Promise<CompactionRecord>
  revertLatestCompaction(laneId: string): Promise<CompactionRecord | undefined>

  // Messages (read-only views over chat tables)
  listMessageMetas(input: { threadId: string; lanes: Array<{ laneId: string; fromOrder?: number; toOrder?: number }>; beforeOrder?: number; limit: number }): Promise<MessageMeta[]>
  loadMessages(threadId: string, ids: readonly string[]): Promise<MessageBody[]>
  findMessageMeta(threadId: string, messageId: string): Promise<MessageMeta | undefined>
  outline(threadId: string, laneId: string | undefined, limit: number): Promise<{ items: Array<{ messageId: string; laneId: string; orderIndex: number; preview: string }>; truncated: boolean }>
  laneStats(threadId: string): Promise<Array<{ laneId: string; messages: number; firstOrder: number; lastOrder: number }>>

  // Outputs
  listOutputs(threadId: string): Promise<OutputRecord[]>
  findOutput(threadId: string, outputId: string): Promise<OutputRecord | undefined>
  createOutput(input: {
    id: string; accountId: string; threadId: string; userId: string; name: string; content: string; sourceLaneId?: string; sourceMessageId?: string
    sourceVersion?: number; excerpt?: { start: number; end: number }; origin?: { outputId: string; threadId: string; revision: number }
  }): Promise<OutputRecord>
  updateOutput(threadId: string, outputId: string, input: { name?: string | undefined; content?: string | undefined; originRevision?: number; keepRevisions: number }): Promise<OutputRecord | undefined>
  /** The live copy of another conversation's output, if this conversation took one in. */
  findOutputCopy(threadId: string, originOutputId: string): Promise<OutputRecord | undefined>
  /** Outputs across the account's live conversations, newest first; copies whose origin is still live are left out. */
  listAccountOutputs(input: { accountId: string; q?: string; excludeThreadId?: string; preferProjectId?: string; limit: number }): Promise<AccountOutputRecord[]>
  /** One live output of a live conversation of the account. */
  findAccountOutput(accountId: string, outputId: string): Promise<AccountOutputRecord | undefined>
  deleteOutput(threadId: string, outputId: string): Promise<boolean>
  listOutputRevisions(outputId: string): Promise<Array<{ revision: number; charCount: number; createdAt: string }>>
  findOutputRevision(outputId: string, revision: number): Promise<string | undefined>
  /** The conversation an output belongs to, deleted or not. */
  findOutputThread(outputId: string): Promise<string | undefined>
  countOutputs(threadId: string): Promise<number>

  // Settings
  getSettings(accountId: string): Promise<AutoCompaction | undefined>
  saveSettings(accountId: string, autoCompaction: AutoCompaction): Promise<void>
}
