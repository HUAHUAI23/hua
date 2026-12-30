/** Defines durable chat threads, messages, run events, and scoped assistant payloads. */
import { z } from 'zod'
import { ChatQualityReviewPartSchema } from './quality-review.schemas'
import { ViewingDetailSchema } from '../media/viewing-detail'
export { ChatQualityReviewPartSchema, QualityReviewResponseSchema, QualityReviewFindingSchema } from './quality-review.schemas'
export type { ChatQualityReviewPart, QualityReviewFinding } from './quality-review.schemas'
import { AttachmentTextRefSchema, ExtractedDocumentSchema } from '../media/document-text'
import { StoryboardVideoSyncSchema } from '../series/storyboard-video-sync'

import { StyleFieldSchema } from '../agent/style-profile.schemas'
import { ChainKeySchema } from '../agent/chain.schemas'
import { AgentPlanStatusSchema } from '../agent/plan-graph.schemas'
import {
  AssetOperationSummarySchema,
  StoryAssetMergeIntentSchema,
  StoryAssetMergeProposalSchema,
  StoryAssetRefRewriteSchema,
  StoryAssetTypeSchema,
} from '../story-assets/story-asset.schemas'
import { EpisodeBreakdownResultSchema } from '../series/episode.schemas'
import {
  DocumentSelectionSchema,
  DocumentTargetSchema,
  StoryDocumentDiffStatsSchema,
  StoryDocumentTypeSchema,
} from '../series/story-document.schemas'
import { ScriptBatchSummarySchema } from '../series/script-batch.schemas'
import { NodeFormProposalSchema, NodeFormSnapshotSchema } from '../canvas/node-form-revise.schemas'

const isoDateTime = z.string().datetime()
const id = z.string().min(1)
const cursor = z.string().trim().min(1).max(2_000)

/** Maximum text length that can be stored and returned in one chat message part. */
export const CHAT_MESSAGE_TEXT_MAX_CHARS = 1_000_000

export const ScriptBatchIntentSchema = z.object({
  batchIndex: z.number().int().min(1).max(10_000),
  batchLabel: z.string().trim().min(1).max(200),
  outline: z.boolean().default(false),
  /** Import identifies boundaries; the authoring composer may explicitly request rewriting. */
  preserveSource: z.boolean().optional(),
  preserveEpisodeBoundaries: z.boolean().optional(),
})

/**
 * Set by a caller that reads the result from the workspace itself (the production agent): the
 * advisory quality report attached to a reply is then not produced, saving its model call.
 */
const skipReview = z.boolean().optional()
/**
 * Write the document only: shot nodes already on the canvas are left as they are, even where the
 * text changed. The caller compiles them as its own step (the agent does, once the storyboard is accepted).
 */
const documentOnly = z.boolean().optional()

export const RunIntentSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('style_selection'), field: StyleFieldSchema, start: z.number().int().nonnegative(), end: z.number().int().positive(), text: z.string().min(1).max(4000), version: z.number().int().positive(), action: z.enum(['discuss', 'rewrite']) }),
  z.object({ mode: z.literal('plan_episodes'), batchId: id.optional(),
    initial: z.boolean().optional(), instructions: z.string().max(8_000).optional(),
    episodeSeconds: z.number().int().positive().max(36_000).optional(),
    episodeCount: z.number().int().positive().max(1_000).optional(),
  }),
  z.object({ mode: z.literal('generate'), skipReview, redivide: z.boolean().optional(), documentOnly }),
  /** Explicit workbench action: extract this episode and plan its missing references. */
  z.object({ mode: z.literal('extract_episode_assets'), skipReview }),
  /** Explicit action: write this episode's whole storyboard from its script. */
  // `redivide`: the person asked to change how the storyboard is divided into shots; earlier shots may be merged away.
  z.object({ mode: z.literal('write_episode_storyboard'), skipReview, redivide: z.boolean().optional(),
    /** An earlier version of the storyboard the rewrite starts from; the current one when absent. */
    baseVersion: z.number().int().min(1).optional(), documentOnly }),
  /** Explicit workbench action: compile every shot of this episode's storyboard into video nodes. */
  z.object({ mode: z.literal('compile_episode_videos'), skipReview }),
  z.object({ mode: z.literal('revise'), assetEdits: z.array(id).min(1).max(100).optional(), priorImagePlanId: id.optional(), selection: DocumentSelectionSchema.optional(), targetIds: z.array(id).min(1).max(200).optional(),
    /** An earlier version of the target document the revision starts from; the current one when absent. */
    baseVersion: z.number().int().min(1).optional(),
    /** Explicit, user-selected advice. Resolved and scoped again by the server. */
    qualityReview: z.object({ messageId: id, reviewId: id, findingIds: z.array(id).min(1).max(8) }).optional(),
    skipReview, documentOnly,
  }),
  z.object({ mode: z.literal('fill_gaps'), targetIds: z.array(id).min(1).max(200), retryPlanId: id.optional(), priorImagePlanId: id.optional(), skipReview }),
  /** Review an earlier result again, as it stands now, without generating anything. */
  z.object({ mode: z.literal('review_again'), messageId: id, reviewId: id }),
  /** Look at rendered shots (docs/design/agent-plaza/23): each shot's video, read as one sheet of stills. */
  z.object({ mode: z.literal('watch_media'), items: z.array(z.object({ id, mediaObjectId: id, range: z.tuple([z.number().nonnegative(), z.number().positive()]).optional(), comparison: z.string().optional() })).min(1).max(40), detail: ViewingDetailSchema.optional(), skipReview }),
  z.object({ mode: z.literal('review_shots'), shots: z.array(z.object({ id, label: z.string().min(1).max(200), mediaObjectId: id,
    /** The shot's other takes with what their saved viewing found (docs/design/agent-plaza/40 §2.1). */
    otherTakes: z.array(z.object({ mediaObjectId: id, label: z.string().min(1).max(200), observed: z.object({
      summary: z.string(), cuts: z.array(z.number()).optional(),
      usable: z.array(z.object({ from: z.number(), to: z.number(), note: z.string() })),
      defects: z.array(z.object({ from: z.number(), to: z.number(), kind: z.string(), note: z.string() })),
    }).optional() })).max(100).optional(),
    compiledPrompt: z.string().max(60_000).optional() })).min(1).max(16),
    /** The session's editing mode: only in advanced mode can editing take ranges of other takes (40 §2.2). */
    editing: z.enum(['simple', 'advanced']).optional(), detail: ViewingDetailSchema.optional(), skipReview }),
  z.object({ mode: z.literal('confirm_asset_merges'), merges: z.array(StoryAssetMergeIntentSchema).min(1).max(50) }),
  z.object({ mode: z.literal('append'), scriptBatch: ScriptBatchIntentSchema.optional() }),
  /**
   * Edit one asset state's image from given pictures (docs/design/agent-plaza/12): the first `base`
   * source is the picture edited, `reference` sources lend what their note says. Explicit, so the
   * asset chain does not read the request to work out what was meant.
   */
  z.object({ mode: z.literal('edit_asset_image'), resultPolicy: z.enum(['primary', 'additional', 'candidate']).optional(), target: z.string().trim().min(1).max(200),
    sources: z.array(z.object({
      kind: z.enum(['media', 'current', 'asset_image']),
      /** A media object id for `media`, an image or state ref for `asset_image`; absent for `current`. */
      ref: z.string().trim().min(1).max(200).optional(),
      role: z.enum(['base', 'reference']),
      note: z.string().trim().optional(),
    })).max(12).default([]),
    replace: z.boolean().default(false),
  }),
  /** Analyse a reference video of the episode; `failed` reads again only the segments that failed. */
  z.object({ mode: z.literal('analyze_reference'), referenceId: id, scope: z.enum(['all', 'failed']).default('all'), detail: ViewingDetailSchema.optional() }),
])

export const ChatThreadStatusSchema = z.enum(['active', 'archived'])
/**
 * Workbench conversation marker. It separates stage, node-form and
 * document-selection transcripts within the same project/workflow scope;
 * ordinary canvas chat threads carry none.
 */
export const ChatThreadPurposeSchema = z.enum([
  'series_style',
  'series_script',
  'episode',
  /** One isolated observation queue per workflow. Created only by the production adapter. */
  'production_watch',
  'node_form',
  'document_selection',
  /** A free chat conversation (docs/design/free-chat); its lanes live in the free-chat module. */
  'free_chat',
  /** An agent session; its state, tools and context live behind the session's kernel. */
  'agent_session',
])
export const ChatMessageRoleSchema = z.enum(['user', 'assistant', 'system'])
export const ChatMessageStatusSchema = z.enum(['streaming', 'sent', 'retrying', 'failed', 'deleted'])
export const ChatAssistantErrorCodeSchema = z.enum([
  'AI_NOT_CONFIGURED',
  'AI_PROVIDER_AUTH_FAILED',
  'AI_PROVIDER_RATE_LIMITED',
  'AI_PROVIDER_QUOTA_EXHAUSTED',
  'AI_PROVIDER_ACCESS_DENIED',
  'AI_OUTPUT_EMPTY',
  'AI_OUTPUT_INCOMPLETE',
  'AI_OUTPUT_INTERRUPTED',
  'AI_OUTPUT_LIMIT',
  'AI_OUTPUT_FILTERED',
  'AI_RETRY_BUDGET_EXHAUSTED',
  'AI_PROVIDER_TIMEOUT',
  'AI_PROVIDER_NETWORK',
  'AI_PROVIDER_UNAVAILABLE',
  'AI_MODEL_INVALID',
  'AI_CONTEXT_TOO_LARGE',
  'AI_OUTPUT_LIMIT_REJECTED',
  'AI_PROVIDER_REQUEST_REJECTED',
  'AI_PROVIDER_REQUEST_FAILED',
  'AI_PROVIDER_ENDPOINT_INVALID',
  'AI_ATTACHMENT_READ_FAILED',
  'AI_RESPONSE_PERSIST_FAILED',
  'AI_BILLING_FAILED',
  'AGENT_BUDGET_EXCEEDED',
  'AGENT_BUDGET_UNAVAILABLE',
  'EPISODE_NUMBER_TAKEN',
  'CHAT_OPERATION_FAILED',
  'CHAT_RUN_CANCELLED',
  'CHAT_RUN_INTERRUPTED',
  'CHAT_ASSISTANT_RESPONSE_FAILED',
])
export const ChatAssistantRetryStateSchema = z.enum(['none', 'retrying', 'exhausted'])

export const ChatTextPartSchema = z.object({
  type: z.literal('text'),
  text: z.string().trim().max(CHAT_MESSAGE_TEXT_MAX_CHARS),
})

export const CreateChatTextPartSchema = z.object({
  type: z.literal('text'),
  text: z.string().trim().min(1).max(20_000),
})

export const ChatImagePartSchema = z.object({
  type: z.literal('image'),
  mediaObjectId: id,
  alt: z.string().trim().max(500).optional(),
  byteSize: z.number().int().nonnegative().optional(),
  height: z.number().int().positive().optional(),
  mimeType: z.string().min(1).optional(),
  width: z.number().int().positive().optional(),
})

export const PrepareChatAttachmentSchema = z.object({ mediaObjectId: id, name: z.string().trim().min(1).max(500) })

export const ChatFilePartSchema = z.object({
  type: z.literal('file'),
  mediaObjectId: id,
  name: z.string().trim().min(1).max(500),
  extracted: ExtractedDocumentSchema.optional(),
  extractedRef: AttachmentTextRefSchema.optional(),
  byteSize: z.number().int().nonnegative().optional(),
  mimeType: z.string().min(1).optional(),
})

export const ChatErrorPartSchema = z.object({
  type: z.literal('error'),
  code: ChatAssistantErrorCodeSchema.optional(),
  message: z.string().trim().min(1).max(2_000),
  messageKey: z.string().trim().min(1).max(200).optional(),
  params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  retryable: z.boolean().optional(),
  retryState: ChatAssistantRetryStateSchema.optional(),
})

export const ChatPlanPartSchema = z.object({
  type: z.literal('plan'),
  planId: id,
  chainKey: ChainKeySchema,
  status: AgentPlanStatusSchema,
  itemCount: z.number().int().nonnegative(),
  blockedCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative(),
  /** Non-blocking compiler diagnostics. */
  warningCount: z.number().int().nonnegative().optional(),
})

/** AI-authored navigation metadata for a script document. */
export const ChatDocumentOutlineEntrySchema = z.object({
  /** Exact line copied from the generated script, used only to locate it. */
  anchor: z.string().trim().min(1).max(500),
  level: z.enum(['episode', 'scene']),
  /** Human-facing summary written by the model. */
  title: z.string().trim().min(1).max(300),
})

export const ChatDocumentBatchSchema = z.object({
  id: id.optional(),
  index: z.number().int().positive().max(10_000),
  label: z.string().trim().min(1).max(200),
  summary: ScriptBatchSummarySchema.optional(),
})

export const ChatDocumentLandingSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('committed'),
    documentId: id,
    batchId: id.optional(),
    fromVersion: z.number().int().nonnegative(),
    toVersion: z.number().int().min(1),
    stats: StoryDocumentDiffStatsSchema.optional(),
  }),
  z.object({
    kind: z.literal('proposal'),
    documentId: id,
    batchId: id.optional(),
    proposalId: id,
    baseVersion: z.number().int().min(1),
    hunkIds: z.array(id).max(5_000),
    stats: StoryDocumentDiffStatsSchema,
  }),
])

export const ChatDocumentPartSchema = z.object({
  videoSync: StoryboardVideoSyncSchema.optional(),
  /**
   * Shots of the same run that did not compile. They were left as they were on the canvas while
   * the shots in `videoSync` landed; each names why, so it can be run again on its own.
   */
  videoFailures: z.array(z.object({
    shot: z.number().int().positive(),
    shotId: z.string().min(1).optional(),
    reason: z.string().max(1_000),
    repairAttempts: z.number().int().min(0),
    unanswered: z.literal(true).optional(),
    /** The localized message of a failure that is not a validation reason. */
    messageKey: z.string().min(1).max(120).optional(),
  })).max(200).optional(),
  type: z.literal('document'),
  protocol: z.enum(['storyboard', 'markdown']),
  text: z.string().min(1).max(500_000).refine(value => value.trim().length > 0),
  /** Present only when a script chain was explicitly asked to analyze structure. */
  outline: z.array(ChatDocumentOutlineEntrySchema).max(2_000).optional(),
  /** Present only for an imported script batch; ordinary revisions are not files. */
  batch: ChatDocumentBatchSchema.optional(),
  /** Shot-level changes computed before a differential storyboard overwrite. */
  changes: z.array(z.object({
    after: z.string().max(100_000),
    before: z.string().max(100_000),
    shotId: id,
  })).max(200).optional(),
  /** Durable navigation target added by the server after document landing. */
  landing: ChatDocumentLandingSchema.optional(),
})

export const ChatAssetChangesPartSchema = z.object({
  type: z.literal('asset_changes'),
  applied: z.array(AssetOperationSummarySchema),
  rejected: z.array(AssetOperationSummarySchema),
  refRewrites: z.array(StoryAssetRefRewriteSchema).max(500).optional(),
  unresolved: z.array(z.string().trim().min(1).max(300)).max(40).optional(),
})

/** Result card of an applied episode breakdown (created server-side). */
export const ChatEpisodeChangesPartSchema = EpisodeBreakdownResultSchema.extend({
  type: z.literal('episode_changes'),
})

export const ChatRunConfirmationPartSchema = z.object({
  type: z.literal('run_confirmation'),
  chainKey: ChainKeySchema,
  title: z.string().trim().min(1).max(500),
  affected: z.array(z.object({
    identityKey: id,
    label: z.string().max(500).optional(),
    summary: z.string().max(1000).optional(),
    reason: z.string().trim().min(1).max(1_000),
    /** A hand-edited target is re-planned but never overwritten. */
    handEdited: z.boolean().default(false),
    hasOutput: z.boolean().default(false),
  })).max(200).default([]),
  /**
   * The message body to send when confirming, so the confirmed run
   * carries the request the user actually made instead of a
   * placeholder. Defaults are the client's business.
   */
  confirmText: z.string().trim().min(1).max(20_000).optional(),
  /** Re-send visual references when a shot selection continues the original request. */
  confirmImages: z.array(ChatImagePartSchema).max(32).optional(),
  selectTargets: z.boolean().optional(),
  documentTarget: DocumentTargetSchema.optional(),
  imagelessAssets: z.array(z.object({
    refKey: z.string().min(1),
    name: z.string().trim().min(1).max(160),
    assetType: StoryAssetTypeSchema,
  })).max(200).default([]),
  assetMerges: z.array(StoryAssetMergeProposalSchema).max(50).optional(),
  estimatedModelCalls: z.number().int().nonnegative(),
  staleAfterRun: z.number().int().nonnegative(),
  runIntent: RunIntentSchema,
  promptModuleSuggestion: z.object({
    chainKey: ChainKeySchema,
    content: z.string().trim().min(1).max(50_000),
    name: z.string().trim().min(1).max(160),
  }).optional(),
})

export const ChatHandoffPartSchema = z.object({
  type: z.literal('handoff'),
  chainKey: ChainKeySchema,
  reason: z.string().trim().min(1).max(2_000),
  suggestedText: z.string().trim().min(1).max(20_000).optional(),
})

export const ChatNodeFormProposalPartSchema = NodeFormProposalSchema.extend({
  type: z.literal('node_form_proposal'),
})

export const ChatSplitRulesPartSchema = z.object({ type: z.literal('split_rules'), instructions: z.string().max(8000) })

export const ChatStyleChangePartSchema = z.object({ type: z.literal('style_change'), profileId: id, fromVersion: z.number().int().nonnegative(), toVersion: z.number().int().positive(), changed: z.array(StyleFieldSchema) })

/**
 * Canvas nodes a user message refers to (the canvas assistant's selection). The server reads
 * them from the workflow when the message is sent and freezes what it read in `facts`, so a
 * replay sees the nodes as they were; `nodes` is what the transcript shows.
 */
export const ChatCanvasNodesPartSchema = z.object({
  type: z.literal('canvas_nodes'),
  nodes: z.array(z.object({ id, nodeType: z.string().min(1).max(60), title: z.string().max(300) })).min(1).max(50),
  facts: z.string(),
})

/** A free chat output referenced from a user message, pinned to the revision that was sent. */
export const ChatOutputRefPartSchema = z.object({
  type: z.literal('output_ref'),
  outputId: id,
  revision: z.number().int().positive(),
  name: z.string().trim().min(1).max(120),
})

export const CompactionDetailSchema = z.enum(['brief', 'standard', 'detailed'])

/** The visible request line of a free chat compression run; never part of any model context. */
export const ChatCompressRequestPartSchema = z.object({
  type: z.literal('compress_request'),
  purpose: z.enum(['lane_summary', 'manual']),
  sourceLabel: z.string().trim().min(1).max(300),
  turns: z.number().int().nonnegative(),
  detail: CompactionDetailSchema,
  focus: z.string().trim().max(500).optional(),
  /** Manual compaction: the last folded message. */
  upToOrder: z.number().int().nonnegative().optional(),
})

/** The summary a compression run produced; carried into model context only as a reference. */
export const ChatReferenceSummaryPartSchema = z.object({
  type: z.literal('reference_summary'),
  text: z.string().max(100_000),
  edited: z.boolean().optional(),
})

/**
 * A reference to something another domain owns and renders (a card, a progress row, an event
 * line). Chat stores and carries it; it never interprets `namespace`, `kind` or `data`.
 */
export const ChatRefPartSchema = z.object({
  type: z.literal('ref'),
  namespace: z.string().trim().min(1).max(60),
  kind: z.string().trim().min(1).max(60),
  id: z.string().trim().min(1).max(200),
  version: z.number().int().nonnegative().optional(),
  /** A short plain-text reading of the reference, for surfaces that have no renderer for it. */
  label: z.string().trim().max(500).optional(),
})

export const ChatMessagePartSchema = z.discriminatedUnion('type', [
  ChatRefPartSchema,
  ChatQualityReviewPartSchema,
  ChatStyleChangePartSchema,
  ChatTextPartSchema,
  ChatImagePartSchema,
  ChatFilePartSchema,
  ChatErrorPartSchema,
  ChatPlanPartSchema,
  ChatDocumentPartSchema,
  ChatAssetChangesPartSchema,
  ChatEpisodeChangesPartSchema,
  ChatRunConfirmationPartSchema,
  ChatHandoffPartSchema,
  ChatNodeFormProposalPartSchema,
  ChatSplitRulesPartSchema,
  ChatOutputRefPartSchema,
  ChatCompressRequestPartSchema,
  ChatReferenceSummaryPartSchema,
  ChatCanvasNodesPartSchema,
])

export const CreateChatImagePartSchema = z.object({
  type: z.literal('image'),
  mediaObjectId: id,
  alt: z.string().trim().max(500).optional(),
})

export const CreateChatFilePartSchema = z.object({
  type: z.literal('file'),
  mediaObjectId: id,
  name: z.string().trim().min(1).max(500).optional(),
})

export const CreateChatMessagePartSchema = z.discriminatedUnion('type', [
  CreateChatTextPartSchema,
  CreateChatImagePartSchema,
  CreateChatFilePartSchema,
])

export const ChatThreadSchema = z.object({
  id,
  accountId: id,
  workflowId: id.optional(),
  /** Project-level stage or document-selection thread; exclusive with workflowId. */
  projectId: id.optional(),
  /** Node-local conversation. Draft form conversations intentionally omit it. */
  nodeId: id.optional(),
  purpose: ChatThreadPurposeSchema.optional(),
  title: z.string().min(1).optional(),
  /** The language model this conversation runs on, by official id; absent: the account's default. */
  model: z.string().min(1).max(300).optional(),
  /** A creative-market trial conversation: only the listing's trial chains, no canvas. */
  marketTrialListingId: id.optional(),
  status: ChatThreadStatusSchema,
  lastMessageAt: isoDateTime.optional(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
})

export const ChatRunStepKindSchema = z.enum(['llm', 'compile', 'apply', 'persist', 'chain', 'tool'])
export const ChatRunStepStatusSchema = z.enum(['start', 'delta', 'complete', 'failed'])
export const ChatRunStepDataSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))

export const ChatRunStepSnapshotSchema = z.object({
  data: ChatRunStepDataSchema.optional(),
  eventSequence: z.number().int().positive(),
  finishedAt: isoDateTime.optional(),
  kind: ChatRunStepKindSchema,
  preview: z.string().max(2_000).optional(),
  sequence: z.number().int().positive(),
  startedAt: isoDateTime,
  state: z.enum(['running', 'complete', 'failed']),
  stepId: z.string().trim().min(1).max(160),
})

export const ChatRunTimelineSchema = z.object({
  messageId: id,
  runId: id,
  steps: z.array(ChatRunStepSnapshotSchema),
  threadId: id,
  updatedAt: isoDateTime,
})

export const ChatGenerationSchema = z.object({ runId: id, attempt: z.number().int().positive() })
export const ChatStreamCursorSchema = ChatGenerationSchema.extend({
  sequence: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  length: z.number().int().nonnegative(),
})

export const ChatMessageSchema = z.object({
  id,
  threadId: id,
  accountId: id,
  role: ChatMessageRoleSchema,
  status: ChatMessageStatusSchema,
  orderIndex: z.number().int().nonnegative(),
  clientMessageId: id.optional(),
  parts: z.array(ChatMessagePartSchema).min(1),
  runTimeline: ChatRunTimelineSchema.optional(),
  generation: ChatGenerationSchema.optional(),
  /** Transient bounded preview. Absent on persisted terminal messages. */
  stream: ChatStreamCursorSchema.optional(),
  /** Free chat: the lane (context window) this message belongs to. */
  laneId: id.optional(),
  /** Present once a message has more than one version (regenerate / edit). */
  versions: z.object({ count: z.number().int().positive(), selected: z.number().int().positive() }).optional(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
})

/** An earlier or alternative version of a message, kept when it was regenerated or edited. */
export const ChatMessageVersionSchema = z.object({
  version: z.number().int().positive(),
  status: ChatMessageStatusSchema,
  parts: z.array(ChatMessagePartSchema),
  pairedUserVersion: z.number().int().positive().optional(),
  model: z.string().optional(),
  createdAt: isoDateTime,
})

export const CreateChatThreadSchema = z.object({
  /** Find the latest matching thread or create it atomically. Explicit new conversations omit this. */
  ensure: z.boolean().optional(),
  workflowId: id.optional(),
  projectId: id.optional(),
  nodeId: id.optional(),
  purpose: ChatThreadPurposeSchema.optional(),
  title: z.string().trim().min(1).max(200).optional(),
}).superRefine((input, ctx) => {
  if (input.workflowId && input.projectId) {
    ctx.addIssue({
      code: 'custom',
      message: 'A thread binds to a workflow or a project, not both.',
      path: ['projectId'],
    })
  }
  if (input.purpose === 'node_form' && !input.workflowId) {
    ctx.addIssue({
      code: 'custom',
      message: 'A node form thread requires a workflow.',
      path: ['workflowId'],
    })
  }
  if (input.purpose === 'document_selection' && !input.projectId) {
    ctx.addIssue({
      code: 'custom',
      message: 'A document selection thread requires a project.',
      path: ['projectId'],
    })
  }
  if (input.nodeId && input.purpose !== 'node_form') {
    ctx.addIssue({
      code: 'custom',
      message: 'A node id is only valid for node form threads.',
      path: ['nodeId'],
    })
  }
})

/** A new title, or another model for the conversation (`null`: back to the default). */
export const UpdateChatThreadSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  model: z.string().trim().min(1).max(300).nullable().optional(),
}).refine(value => value.title !== undefined || value.model !== undefined, { message: 'Nothing to update.' })

export const ListChatThreadsQuerySchema = z.object({
  cursor: cursor.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  workflowId: id.optional(),
  projectId: id.optional(),
  nodeId: id.optional(),
  purpose: ChatThreadPurposeSchema.optional(),
})

export const ChatThreadParamsSchema = z.object({
  threadId: id,
})

export const ChatMessageParamsSchema = z.object({
  messageId: id,
  threadId: id,
})

/**
 * What an agent knows that a chain run should see beside the call's own words
 * (docs/design/agent-plaza/34 §6.3 P1): everything the person said in the session, in order, and
 * the brief with whose each fact is. Server-side only: set by the agent adapter, stored on the run.
 */
export const ChainCallerContextSchema = z.object({
  sourceScope:z.string().optional(),
  personWords: z.string().optional(),
  brief: z.string().optional(),
})
export type ChainCallerContext = z.infer<typeof ChainCallerContextSchema>

export const CreateChatMessageSchema = z.object({
  assistantResponse: z.boolean().optional(),
  chainKey: id.optional(),
  /** Typed run semantics, recorded durably on the run. */
  runIntent: RunIntentSchema.optional(),
  clientMessageId: id.optional(),
  /** Where a chain-produced document lands (see series contracts). */
  documentTarget: DocumentTargetSchema.optional(),
  /** Current node form truth for this run; stored on the assistant run, not as a chat bubble. */
  formTarget: NodeFormSnapshotSchema.optional(),
  /** Canvas nodes the message refers to; valid on a canvas thread only. */
  canvasNodeIds: z.array(id).min(1).max(50).optional(),
  parts: z.array(CreateChatMessagePartSchema).min(1).max(32),
})

export const ListChatMessagesQuerySchema = z.object({
  cursor: cursor.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  /** Free chat: only this lane's messages. */
  laneId: id.optional(),
  /** Free chat: a page centred on this order index, for jumping to unloaded history. */
  aroundOrder: z.coerce.number().int().nonnegative().optional(),
})

export const ChatThreadResponseSchema = z.object({
  item: ChatThreadSchema,
})

export const ChatThreadListResponseSchema = z.object({
  items: z.array(ChatThreadSchema),
  nextCursor: cursor.optional(),
})

export const ChatMessageResponseSchema = z.object({
  item: ChatMessageSchema,
})

export const ChatMessageListResponseSchema = z.object({
  splitRules: ChatSplitRulesPartSchema.optional(),
  items: z.array(ChatMessageSchema),
  nextCursor: cursor.optional(),
  /** Free chat `aroundOrder` pages: a cursor for the newer side. */
  newerCursor: cursor.optional(),
})

const ChatEventBaseSchema = z.object({
  id,
  threadId: id,
  createdAt: isoDateTime,
  sourceClientId: id.optional(),
})

export const ChatConnectedEventSchema = ChatEventBaseSchema.extend({
  type: z.literal('chat.connected'),
  protocol: z.literal(2),
})

export const ChatMessageCreatedEventSchema = ChatEventBaseSchema.extend({
  type: z.literal('chat.message.created'),
  message: ChatMessageSchema,
})

export const ChatMessageUpdatedEventSchema = ChatEventBaseSchema.extend({
  type: z.literal('chat.message.updated'),
  message: ChatMessageSchema,
})

export const ChatThreadUpdatedEventSchema = ChatEventBaseSchema.extend({
  type: z.literal('chat.thread.updated'),
  thread: ChatThreadSchema,
})

export const ChatMessageDeltaEventSchema = ChatEventBaseSchema.extend({
  type: z.literal('chat.message.delta'),
  protocol: z.literal(2),
  runId: id,
  attempt: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
  delta: z.string().max(8_192),
  messageId: id,
  sequence: z.number().int().positive(),
})

export const ChatMessageSnapshotEventSchema = ChatEventBaseSchema.extend({
  type: z.literal('chat.message.snapshot'),
  protocol: z.literal(2),
  messageId: id,
  stream: ChatStreamCursorSchema,
  text: z.string().max(20_000),
})

export const ChatErrorEventSchema = ChatEventBaseSchema.extend({
  type: z.literal('chat.error'),
  code: z.string().min(1),
  message: z.string().min(1),
})

/**
 * Lifecycle event for one step of a durable assistant run. `llm` steps
 * additionally stream the raw model output as transient `preview`
 * tails (`status: 'delta'`) so the client can render live progress;
 * the latest preview tail is kept with the durable run timeline for
 * refresh recovery, while the authoritative full model request/response
 * record lives in the agent_llm_calls trace.
 */
export const ChatRunStepEventSchema = ChatEventBaseSchema.extend({
  type: z.literal('chat.run.step'),
  attempt: z.number().int().positive().optional(),
  data: ChatRunStepDataSchema.optional(),
  kind: ChatRunStepKindSchema,
  messageId: id.optional(),
  preview: z.string().max(2_000).optional(),
  runId: id,
  sequence: z.number().int().positive(),
  status: ChatRunStepStatusSchema,
  stepId: z.string().trim().min(1).max(160),
})

/**
 * Published on the thread socket after a chain save lands a new story
 * document version, so open workbench panels refresh without polling.
 */
export const ChatDocumentUpdatedEventSchema = ChatEventBaseSchema.extend({
  type: z.literal('chat.document.updated'),
  documentId: id,
  docType: StoryDocumentTypeSchema,
  episodeId: id.optional(),
  version: z.number().int().min(1),
})

/**
 * Something about the conversation changed outside its messages (state another domain keeps for
 * it). It carries no content: a client that knows the namespace re-reads what it shows.
 */
export const ChatSignalEventSchema = ChatEventBaseSchema.extend({
  type: z.literal('chat.signal'),
  namespace: z.string().min(1).max(60),
  kind: z.string().min(1).max(60),
})

export const ChatEventSchema = z.discriminatedUnion('type', [
  ChatSignalEventSchema,
  ChatConnectedEventSchema,
  ChatMessageDeltaEventSchema,
  ChatMessageSnapshotEventSchema,
  ChatMessageCreatedEventSchema,
  ChatMessageUpdatedEventSchema,
  ChatThreadUpdatedEventSchema,
  ChatErrorEventSchema,
  ChatRunStepEventSchema,
  ChatDocumentUpdatedEventSchema,
])

export type ChatEvent = z.infer<typeof ChatEventSchema>
export type ChatSignalEvent = z.infer<typeof ChatSignalEventSchema>
export type ChatGeneration = z.infer<typeof ChatGenerationSchema>
export type ChatStreamCursor = z.infer<typeof ChatStreamCursorSchema>
export type ChatMessageDeltaEvent = z.infer<typeof ChatMessageDeltaEventSchema>
export type ChatMessageSnapshotEvent = z.infer<typeof ChatMessageSnapshotEventSchema>
export * from './stream-text'
export type ChatAssetChangesPart = z.infer<typeof ChatAssetChangesPartSchema>
export type ChatAssistantErrorCode = z.infer<typeof ChatAssistantErrorCodeSchema>
/** A complete chain result retained before document/message persistence. */
export const ChatGeneratedResponseSchema = z.object({ parts: z.array(ChatMessagePartSchema), status: z.literal('sent') })
export type ChatGeneratedResponse = z.infer<typeof ChatGeneratedResponseSchema>
export type ChatAssistantRetryState = z.infer<typeof ChatAssistantRetryStateSchema>
export type RunIntent = z.infer<typeof RunIntentSchema>
export type ScriptBatchIntent = z.infer<typeof ScriptBatchIntentSchema>
export type ChatDocumentBatch = z.infer<typeof ChatDocumentBatchSchema>
export type ChatDocumentPart = z.infer<typeof ChatDocumentPartSchema>
export type ChatDocumentLanding = z.infer<typeof ChatDocumentLandingSchema>
export type ChatDocumentOutlineEntry = z.infer<typeof ChatDocumentOutlineEntrySchema>
export type ChatDocumentUpdatedEvent = z.infer<typeof ChatDocumentUpdatedEventSchema>
export type ChatEpisodeChangesPart = z.infer<typeof ChatEpisodeChangesPartSchema>
export type ChatRunConfirmationPart = z.infer<typeof ChatRunConfirmationPartSchema>
export type ChatHandoffPart = z.infer<typeof ChatHandoffPartSchema>
export type ChatNodeFormProposalPart = z.infer<typeof ChatNodeFormProposalPartSchema>
export type ChatPlanPart = z.infer<typeof ChatPlanPartSchema>
export type ChatRunStepData = z.infer<typeof ChatRunStepDataSchema>
export type ChatRunStepEvent = z.infer<typeof ChatRunStepEventSchema>
export type ChatRunStepKind = z.infer<typeof ChatRunStepKindSchema>
export type ChatRunStepSnapshot = z.infer<typeof ChatRunStepSnapshotSchema>
export type ChatRunStepStatus = z.infer<typeof ChatRunStepStatusSchema>
export type ChatRunTimeline = z.infer<typeof ChatRunTimelineSchema>
export type ChatMessage = z.infer<typeof ChatMessageSchema>
export type ChatMessageParams = z.infer<typeof ChatMessageParamsSchema>
export type ChatMessagePart = z.infer<typeof ChatMessagePartSchema>
export type ChatMessageVersion = z.infer<typeof ChatMessageVersionSchema>
export type ChatOutputRefPart = z.infer<typeof ChatOutputRefPartSchema>
export type ChatRefPart = z.infer<typeof ChatRefPartSchema>
export type ChatCanvasNodesPart = z.infer<typeof ChatCanvasNodesPartSchema>
export type ChatCompressRequestPart = z.infer<typeof ChatCompressRequestPartSchema>
export type ChatReferenceSummaryPart = z.infer<typeof ChatReferenceSummaryPartSchema>
export type CompactionDetail = z.infer<typeof CompactionDetailSchema>
export type ChatMessageRole = z.infer<typeof ChatMessageRoleSchema>
export type ChatMessageStatus = z.infer<typeof ChatMessageStatusSchema>
export type ChatThread = z.infer<typeof ChatThreadSchema>
export type ChatThreadPurpose = z.infer<typeof ChatThreadPurposeSchema>
export type ChatThreadStatus = z.infer<typeof ChatThreadStatusSchema>
export type CreateChatMessageInput = z.infer<typeof CreateChatMessageSchema>
export type CreateChatMessagePartInput = z.infer<typeof CreateChatMessagePartSchema>
export type CreateChatThreadInput = z.infer<typeof CreateChatThreadSchema>
export type UpdateChatThreadInput = z.infer<typeof UpdateChatThreadSchema>
export type ListChatMessagesQuery = z.infer<typeof ListChatMessagesQuerySchema>
export type ListChatThreadsQuery = z.infer<typeof ListChatThreadsQuerySchema>
export type ChatThreadResponse = z.infer<typeof ChatThreadResponseSchema>
export type ChatThreadListResponse = z.infer<typeof ChatThreadListResponseSchema>
export type ChatMessageResponse = z.infer<typeof ChatMessageResponseSchema>
export type ChatMessageListResponse = z.infer<typeof ChatMessageListResponseSchema>
export { ChatStepEventBuffer, chatStepAttempt } from './step-event-buffer'
