import type { QualityReviewSettings } from '@mina/contracts/schemas/model-call'
import type { StyleProfileService } from '../services/style-profile.service'
import type { KnowledgeRuntimePort, KnowledgeRunBinding, KnowledgeContextSnapshot } from '../../knowledge/knowledge-runtime.port'
import type { StoryboardIntentClassifier } from './context/storyboard-intent'
import type { AssetIntentClassifier } from './context/asset-intent'
import type {
  ChainCatalogEntry,
  ChainFamily,
  ChainKey,
  ChainResultKind,
  ChainTarget,
} from '@mina/contracts/modules/agent/chain'
import type { MinaLocale } from '@mina/i18n'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import type { ShotBindings } from '@mina/contracts/modules/canvas/shot-bindings'
import type { WorkflowNodeRuntime } from '@mina/contracts/modules/workflows'
import type { ChatDocumentOutlineEntry } from '@mina/contracts/modules/chat'
import type { ChatMessage } from '@mina/contracts/modules/chat'
import type { CredentialSource } from '@mina/contracts/modules/ai-credentials'

import type { AiChatModelFactory } from '../../chat/ai-chat-provider'
import type {
  GenerateAssistantMessageInput,
  GenerateAssistantMessageResult,
  StreamAssistantMessageDelta,
} from '../../chat/assistant-responder'
import type { ChatAttachmentReader } from '../../chat/chat-attachment-reader'
import type { ProjectRepository } from '../../projects/projects.repository'
import type { EpisodeAssetsService } from '../../series/episode-assets.service'
import type { EpisodesService } from '../../series/episodes.service'
import type { StoryDocumentsService } from '../../series/story-documents.service'
import type { ScriptBatchesService } from '../../series/script-batches.service'
import type { StoryAssetsRepository } from '../../story-assets/story-assets.repository'
import type { StoryAssetsService } from '../../story-assets/story-assets.service'
import type { StyleProfilesRepository } from '../repositories/style-profiles.repository'
import type { StyleProfileWorkflowEventPublisher } from '../style-profile-workflow-event-publisher'
import type { ModelRegistry } from '../../tasks/models/model-registry'
import type { LlmCallTraceRecorder } from './runtime/llm-trace'
import type { AgentPlansService } from '../services/agent-plans.service'
import type { GenerationProfileService } from '../services/generation-profile.service'
import type { PromptModulesService } from '../services/prompt-modules.service'
import type { AgentContextSettingsService } from '../services/context-settings.service'
import type { ReferenceVideoService } from '../../reference-video/reference-video.service'

/** Read-only source for the first normalized script import in a project. */
export interface ScriptBatchReader {
  findFirstProjectScriptBatch(input: {
    accountId: string
    projectId: string
  }): Promise<{
    content: string
    label: string
    outline?: ChatDocumentOutlineEntry[]
  } | undefined>
  previousBatchContext?(
    accountId: string,
    batchId: string,
    locale: MinaLocale,
  ): Promise<string | undefined>
}

/**
 * Context the runtime assembles for a chain before execution. Chains
 * declare what they need; `buildChainContext` resolves it once so
 * executors never hand-roll project/asset/profile lookups.
 */
export interface ChainContextNeeds {
  attachments: boolean
  /** Whether the chain needs the live collaborative canvas identity set. */
  canvasNodes?: boolean
  /**
   * Story documents the chain reads (episode docs resolve through the
   * thread's episode; script batches through an explicit target). Independent of
   * these declarations, a run carrying a `documentTarget` always gets
   * its target's current document loaded, so refinement instructions
   * iterate on the current draft by default.
   */
  documents?: {
    edit?: boolean
    episodeScript?: boolean
    masterScript?: boolean
    scriptBatch?: boolean
    storyboard?: boolean
  }
  generationProfile: boolean
  /**
   * Built-in default for whether the model sees prior thread
   * messages. Account context settings may override this per chain.
   */
  history: boolean
  priorPlan?: boolean
  storyAssets: boolean
  styleProfile: boolean
  /** The episode's reference video, when it has one that is analysed and followed (docs/design/agent-plaza/11). */
  reference?: boolean
}

export interface ChainDefinition {
  /** What the chain works on; absent means the canvas (see ChainTargetSchema). */
  accepts?: readonly ChainTarget[]
  contextNeeds: ChainContextNeeds
  descriptionMessageKey: string
  family: ChainFamily
  key: ChainKey
  resultKind: ChainResultKind
  titleMessageKey: string
}

/** Default pluggable prompt module seeded for a chain. */
export interface DefaultPromptModule {
  content: string
  isEnabled: boolean
  name: string
}

/**
 * The prompt surface a chain owns. System and output protocols are
 * code built-ins (never user-editable); default modules seed the
 * user-editable middle layer.
 */
export interface ChainPrompts {
  defaultModules: (locale: MinaLocale) => DefaultPromptModule[]
  outputProtocol: (locale: MinaLocale) => string
  systemProtocol: (locale: MinaLocale) => string
}

export type ChainExecutor = (
  input: GenerateAssistantMessageInput,
  onDelta: (delta: StreamAssistantMessageDelta) => void | Promise<void>,
) => Promise<GenerateAssistantMessageResult>

export interface ChainRuntimeDeps {
  /**
   * Before repairing a reply that failed its protocol, one small call judges whether the reply
   * attempts the task at all (see parseWithRepair). Omitted in runtimes that repair directly.
   */
  replyTriage?: boolean
  /** Advisory, one-call text review. Omitted in runtimes that do not enable it. */
  qualityReview?: {
    settings(): QualityReviewSettings | Promise<QualityReviewSettings>
    /** The 质检 switch of a canvas for this account (canvas, then project, otherwise on). Absent: always on. */
    enabledFor?(accountId: string, workflowId: string): Promise<boolean>
  }
  qualityReviewMessageReader?: {
    findMessage(accountId: string, threadId: string, messageId: string): Promise<ChatMessage | undefined>
  }
  knowledgeRuntime?: KnowledgeRuntimePort
  knowledgeBinding?: KnowledgeRunBinding
  knowledgeContext?: KnowledgeContextSnapshot
  /** How much a reasoning model thinks per call in this run; absent sends nothing (the model's own default). */
  reasoningEffort?: 'low' | 'medium' | 'high'
  /** The administrator's reasoning effort for agent steps and the agent's background work. */
  agentReasoning?: () => { turn: 'default' | 'low' | 'medium' | 'high'; chain: 'default' | 'low' | 'medium' | 'high' }
  assetIntentClassifier?: AssetIntentClassifier
  /** Optional decision provider; otherwise use the account's existing traced LLM. */
  storyboardIntentClassifier?: StoryboardIntentClassifier
  credentialBinding?: {
    source: CredentialSource
    versionId?: string
  }
  contextSettingsService: AgentContextSettingsService
  agentPlansService: AgentPlansService
  attachmentReader: ChatAttachmentReader
  episodeAssetsService: EpisodeAssetsService
  episodesService: EpisodesService
  scriptBatchesService?: ScriptBatchesService
  generationProfileService: GenerationProfileService
  storyDocumentsService: StoryDocumentsService
  reviewModelFactory?: () => Promise<AiChatModelFactory>
  /** Free chat: another model for folding older turns, when the user chose one for compaction. */
  compactionModel?: { modelFactory: AiChatModelFactory; credentialBinding?: { source: CredentialSource } }
  modelFactory: AiChatModelFactory
  /**
   * The account's reference-video model (the `video` role), when one is chosen; reference analysis
   * otherwise uses `modelFactory`.
   */
  videoModelFactory?: () => Promise<AiChatModelFactory | undefined>
  /** The account's speech model (role `audio`); absent or undefined when none is chosen: spoken words then come from subtitles. */
  audioModelFactory?: () => Promise<AiChatModelFactory | undefined>
  /** What the language-model catalogue says a model reads; undefined when it does not know. */
  languageModelFacts?: (modelId: string) => Promise<{ vision?: boolean; video?: boolean } | undefined>
  /** Reference videos of an episode (docs/design/agent-plaza/11). */
  mediaViewing?: import('../../media-viewing/media-viewing.service').MediaViewingService
  referenceVideos?: ReferenceVideoService
  /** Sink for the full per-call LLM trace and optional usage charge. */
  llmTrace: LlmCallTraceRecorder
  modelRegistry: ModelRegistry
  projectRepository: ProjectRepository
  promptModulesService: PromptModulesService
  storyAssetsRepository: StoryAssetsRepository
  storyAssetsService: StoryAssetsService
  styleProfileService?: StyleProfileService
  styleProfilesRepository: StyleProfilesRepository
  /** Announces style profile writes to open canvases; absent in tests that do not assert them. */
  styleProfileEventPublisher?: StyleProfileWorkflowEventPublisher
  scriptBatchReader: ScriptBatchReader
  timeoutMs: number
  /** Server-side read-only view of the collaborative canvas. */
  workflowSnapshotReader?: {
    snapshotCanvas(accountId: string, workflowId: string): Promise<WorkflowCanvasView>
    snapshotRuntime?(accountId: string, workflowId: string): Promise<WorkflowNodeRuntime[]>
  }
}

/** The collaborative canvas as a chain reads it: nodes and the shot bindings that index them. */
export interface WorkflowCanvasView {
  nodes: WorkflowCanvasNode[]
  shotBindings: ShotBindings
}

/**
 * One chain as a self-contained package: catalog metadata, the prompt
 * surface, and the executor factory live together in the chain's own
 * directory. Adding a chain means adding a directory and one line in
 * the chains index.
 */
export interface ChainModule {
  createExecutor: (deps: ChainRuntimeDeps) => ChainExecutor
  definition: ChainDefinition
  prompts: ChainPrompts
}

export const chainCatalogEntryFromDefinition = (definition: ChainDefinition): ChainCatalogEntry => ({
  ...(definition.accepts ? { accepts: [...definition.accepts] } : {}),
  defaultHistoryEnabled: definition.contextNeeds.history,
  descriptionMessageKey: definition.descriptionMessageKey,
  family: definition.family,
  key: definition.key,
  resultKind: definition.resultKind,
  titleMessageKey: definition.titleMessageKey,
})
