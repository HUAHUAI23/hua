/**
 * The Mina help assistant (docs/design/assistants/02): a global, read-only
 * product expert with its own conversations, its own agent loop and its own
 * help documents. Nothing here is shared with the canvas or agent chats.
 */
import { z } from 'zod'

import { SupportedLocaleSchema } from '../../schemas/api-error.schemas'

const IsoDateTime = z.string().datetime({ offset: true })
const Id = z.string().min(1).max(200)

/** Where in Mina a question was asked. Routes declare it; articles are tagged with the same values. */
export const HelpAreaSchema = z.enum([
  'general',
  'home',
  'projects',
  'canvas',
  'studio.script',
  'studio.production',
  'script.workbench',
  'agents',
  'chat',
  'market',
  'assets',
  'account.ai_credentials',
  'account.models',
  'account.billing',
  'account.membership',
  'account.settings',
  'community',
  'admin',
])

export const HelpLocaleSchema = SupportedLocaleSchema

/** The page the person was on when they sent a message; facts for the model, never a filter. */
export const HelpContextSchema = z.object({
  area: HelpAreaSchema,
  routeId: z.string().max(300).optional(),
  locale: HelpLocaleSchema,
  /** The error the person opened help from, as Mina reported it. */
  errorCode: z.string().max(120).optional(),
  errorMessage: z.string().max(4000).optional(),
})

/** One section of a help article, as published and as the agent read it. */
export const HelpSectionRefSchema = z.object({
  sectionId: Id,
  articleKey: z.string().min(1).max(120),
  title: z.string(),
  headingPath: z.array(z.string()),
})
export const HelpSectionSchema = HelpSectionRefSchema.extend({ body: z.string(), areas: z.array(HelpAreaSchema) })

export const HelpUserPartSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string().min(1).max(20_000) }),
  z.object({ type: z.literal('image'), mediaObjectId: Id }),
])

/** What the agent looked at in a turn: shown quietly, kept for the trial console. */
export const HelpActivitySchema = z.discriminatedUnion('tool', [
  z.object({ tool: z.literal('search_help'), query: z.string(), area: HelpAreaSchema.optional(), mode: z.enum(['hybrid', 'lexical']), sectionIds: z.array(Id) }),
  z.object({ tool: z.literal('read_article'), key: z.string(), found: z.boolean() }),
])

/** A safe, user-facing phase of a help turn; this is progress metadata, never model reasoning. */
export const HelpProgressSchema = z.enum(['preparing', 'connecting', 'searching', 'reading', 'generating'])

export const HelpAssistantPartSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  /** A source the answer cites; the reader opens the whole article. */
  z.object({ type: z.literal('source'), section: HelpSectionRefSchema }),
  /** A place in Mina the answer offers to open; only a click navigates. */
  z.object({ type: z.literal('go'), destination: z.string().min(1).max(120) }),
  /** Document search mode: the sections found, shown as they are. */
  z.object({ type: z.literal('sections'), sections: z.array(HelpSectionSchema) }),
  z.object({ type: z.literal('activity'), activity: HelpActivitySchema }),
])
export const HelpMessagePartSchema = z.union([HelpUserPartSchema, HelpAssistantPartSchema])

/** How the turn retrieved, and why it was not a hybrid search when it was not. */
export const HelpRetrievalSchema = z.object({
  mode: z.enum(['hybrid', 'lexical']),
  reason: z.enum(['platform_off', 'not_configured', 'insufficient_credits', 'index_building', 'embedding_failed', 'backing_off', 'pricing_missing']).optional(),
})

/** Why there was no AI answer, and what the person can do about it (the same actions as everywhere else). */
export const HelpUnavailableSchema = z.object({
  code: z.string().max(120),
  messageKey: z.string().max(200).optional(),
  message: z.string().max(4000).optional(),
  params: z.record(z.string(), z.unknown()).optional(),
})

export const HelpMessageSchema = z.object({
  id: Id,
  conversationId: Id,
  role: z.enum(['user', 'assistant']),
  parts: z.array(HelpMessagePartSchema),
  context: HelpContextSchema.optional(),
  status: z.enum(['streaming', 'complete', 'failed', 'cancelled']),
  /** Assistant turns: an agent answer, or document search because no model was available. */
  mode: z.enum(['agent', 'search']).optional(),
  model: z.string().optional(),
  retrieval: HelpRetrievalSchema.optional(),
  unavailable: HelpUnavailableSchema.optional(),
  rating: z.enum(['up', 'down']).optional(),
  createdAt: IsoDateTime,
})

export const HelpCompactionSchema = z.object({
  throughMessageId: Id,
  summary: z.string(),
  createdAt: IsoDateTime,
})

export const HelpConversationSchema = z.object({
  id: Id,
  title: z.string(),
  model: z.string().optional(),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
})

export const HelpConversationDetailSchema = z.object({
  conversation: HelpConversationSchema,
  messages: z.array(HelpMessageSchema),
  compactions: z.array(HelpCompactionSchema),
})

export const HelpConversationListResponseSchema = z.object({ items: z.array(HelpConversationSchema) })
export const HelpConversationParamsSchema = z.object({ conversationId: Id })
export const HelpMessageParamsSchema = z.object({ messageId: Id })
export const UpdateHelpConversationSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  /** null returns the conversation to the default model. */
  model: z.string().min(1).max(200).nullable().optional(),
})

export const SendHelpMessageSchema = z.object({
  conversationId: Id.optional(),
  parts: z.array(HelpUserPartSchema).min(1).max(9),
  context: HelpContextSchema,
  /** A model picked before the conversation existed. */
  model: z.string().min(1).max(200).optional(),
})

export const HelpFeedbackSchema = z.object({
  rating: z.enum(['up', 'down']).nullable(),
  note: z.string().trim().max(2000).optional(),
})

/** What the card shows before anything is sent. */
export const HelpBootstrapQuerySchema = z.object({ area: HelpAreaSchema, locale: HelpLocaleSchema })
export const HelpBootstrapSchema = z.object({
  suggestions: z.array(z.string()),
  /** Whether a model is available to answer; otherwise the card is in document search mode. */
  answering: z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('agent'), model: z.string().optional(), source: z.enum(['system', 'user']) }),
    z.object({ mode: z.literal('search'), unavailable: HelpUnavailableSchema }),
  ]),
  /** Destinations the answer may offer; the web app registers how each one opens. */
  published: z.boolean(),
})

export const HelpArticleQuerySchema = z.object({ locale: HelpLocaleSchema })
export const HelpArticleKeyParamsSchema = z.object({ key: z.string().min(1).max(120) })
export const HelpArticleViewSchema = z.object({
  key: z.string(),
  locale: HelpLocaleSchema,
  title: z.string(),
  summary: z.string(),
  body: z.string(),
  areas: z.array(HelpAreaSchema),
})

/** Server-sent events of one send. A dropped connection loses nothing: the turn finishes and is saved. */
export const HelpStreamEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('conversation'), conversation: HelpConversationSchema }),
  z.object({ type: z.literal('message'), message: HelpMessageSchema }),
  z.object({ type: z.literal('delta'), messageId: Id, text: z.string() }),
  z.object({ type: z.literal('activity'), messageId: Id, activity: HelpActivitySchema }),
  z.object({ type: z.literal('progress'), messageId: Id, phase: HelpProgressSchema }),
  z.object({ type: z.literal('done'), message: HelpMessageSchema }),
])

/* ---------- Administration ---------- */

export const HelpArticleKeySchema = z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,118}[a-z0-9]$/)

export const HelpArticleRevisionSchema = z.object({
  id: Id,
  articleId: Id,
  locale: HelpLocaleSchema,
  version: z.number().int().positive(),
  title: z.string(),
  summary: z.string(),
  body: z.string(),
  areas: z.array(HelpAreaSchema),
  createdAt: IsoDateTime,
})

export const AdminHelpArticleSchema = z.object({
  id: Id,
  key: z.string(),
  archived: z.boolean(),
  /** The latest revision in each locale. */
  revisions: z.array(HelpArticleRevisionSchema),
  /** Locales whose latest revision is not in the active release (or that the release still has after archiving). */
  unpublishedLocales: z.array(HelpLocaleSchema),
  createdAt: IsoDateTime,
})
export const AdminHelpArticleListResponseSchema = z.object({ items: z.array(AdminHelpArticleSchema) })
export const AdminHelpArticleParamsSchema = z.object({ articleId: Id })
export const CreateHelpArticleSchema = z.object({ key: HelpArticleKeySchema })
export const SaveHelpArticleRevisionSchema = z.object({
  locale: HelpLocaleSchema,
  title: z.string().trim().min(1).max(200),
  summary: z.string().trim().max(1000),
  body: z.string().max(200_000),
  areas: z.array(HelpAreaSchema).max(HelpAreaSchema.options.length),
  /** The version this edit started from; 0 for the first one in this locale. */
  baseVersion: z.number().int().nonnegative(),
})

export const HelpSettingsSchema = z.object({
  /** The system prompt in each locale: standards, not examples. */
  prompts: z.partialRecord(HelpLocaleSchema, z.string().max(40_000)),
  /** The model answers default to on platform AI; it must be one the platform offers. */
  recommendedModel: z.string().max(200).optional(),
  /** Questions offered on an empty card, per area and locale. */
  suggestions: z.record(z.string(), z.array(z.string().trim().min(1).max(200)).max(8)),
})
export const AdminHelpSettingsSchema = HelpSettingsSchema.extend({
  version: z.number().int().nonnegative(),
  /** Whether the active release uses this version. */
  published: z.boolean(),
})
export const SaveHelpSettingsSchema = HelpSettingsSchema.extend({ baseVersion: z.number().int().nonnegative() })

export const HelpVectorSettingsSchema = z.object({
  /** The platform's embedding model, served by the platform language channels; none means lexical search only. */
  embeddingModel: z.string().max(200).optional(),
  dimensions: z.number().int().min(8).max(8192).optional(),
})
export const HelpIndexBuildSchema = z.object({
  releaseId: Id,
  spaceId: Id,
  model: z.string(),
  dimensions: z.number().int(),
  status: z.enum(['queued', 'building', 'ready', 'failed']),
  attempts: z.number().int(),
  sections: z.number().int(),
  embedded: z.number().int(),
  nextRetryAt: IsoDateTime.optional(),
  lastErrorCode: z.string().optional(),
  updatedAt: IsoDateTime,
})
export const AdminHelpVectorViewSchema = HelpVectorSettingsSchema.extend({
  revision: z.number().int().nonnegative(),
  activeSpace: z.object({ id: Id, model: z.string(), dimensions: z.number().int() }).optional(),
  /** A new space being built for the active release; it takes over once ready. */
  pendingSpace: z.object({ id: Id, model: z.string(), dimensions: z.number().int() }).optional(),
  builds: z.array(HelpIndexBuildSchema),
  /** Whether platform AI is on: without it no embedding is ever called. */
  platformEnabled: z.boolean(),
})
export const SaveHelpVectorSettingsSchema = HelpVectorSettingsSchema.extend({ expectedRevision: z.number().int().nonnegative() })

export const HelpReleaseSchema = z.object({
  id: Id,
  sequence: z.number().int().positive(),
  articleCount: z.number().int(),
  settingsVersion: z.number().int().nonnegative(),
  active: z.boolean(),
  createdAt: IsoDateTime,
})
export const HelpReleaseChangeSchema = z.object({
  articleKey: z.string(),
  locale: HelpLocaleSchema,
  title: z.string(),
  change: z.enum(['added', 'changed', 'removed']),
})
export const AdminHelpReleasesViewSchema = z.object({
  releases: z.array(HelpReleaseSchema),
  activeRevision: z.number().int().nonnegative(),
  /** What publishing now would change against the active release. */
  pending: z.array(HelpReleaseChangeSchema),
  settingsChanged: z.boolean(),
})
export const PublishHelpReleaseSchema = z.object({ expectedActiveRevision: z.number().int().nonnegative() })
export const AdminHelpReleaseParamsSchema = z.object({ releaseId: Id })

export const AdminHelpFeedbackItemSchema = z.object({
  messageId: Id,
  conversationId: Id,
  rating: z.enum(['up', 'down']),
  note: z.string().optional(),
  question: z.string(),
  answer: z.string(),
  context: HelpContextSchema.optional(),
  retrieval: HelpRetrievalSchema.optional(),
  sources: z.array(HelpSectionRefSchema),
  createdAt: IsoDateTime,
})
export const AdminHelpFeedbackViewSchema = z.object({
  items: z.array(AdminHelpFeedbackItemSchema),
  /** Assistant turns in the last 30 days by how they retrieved. */
  retrieval: z.object({
    hybrid: z.number().int(),
    lexical: z.record(z.string(), z.number().int()),
    search: z.number().int(),
  }),
})
export const AdminHelpFeedbackQuerySchema = z.object({ rating: z.enum(['up', 'down']).default('down') })

/** The trial console: ask against the drafts or the active release, on the administrator's own AI access. */
export const HelpTrialSchema = z.object({
  question: z.string().trim().min(1).max(20_000),
  context: HelpContextSchema,
  content: z.enum(['draft', 'active']),
  model: z.string().min(1).max(200).optional(),
})

export type HelpArea = z.infer<typeof HelpAreaSchema>
export type HelpLocale = z.infer<typeof HelpLocaleSchema>
export type HelpContext = z.infer<typeof HelpContextSchema>
export type HelpSectionRef = z.infer<typeof HelpSectionRefSchema>
export type HelpSection = z.infer<typeof HelpSectionSchema>
export type HelpUserPart = z.infer<typeof HelpUserPartSchema>
export type HelpAssistantPart = z.infer<typeof HelpAssistantPartSchema>
export type HelpMessagePart = z.infer<typeof HelpMessagePartSchema>
export type HelpActivity = z.infer<typeof HelpActivitySchema>
export type HelpProgress = z.infer<typeof HelpProgressSchema>
export type HelpRetrieval = z.infer<typeof HelpRetrievalSchema>
export type HelpUnavailable = z.infer<typeof HelpUnavailableSchema>
export type HelpMessage = z.infer<typeof HelpMessageSchema>
export type HelpCompaction = z.infer<typeof HelpCompactionSchema>
export type HelpConversation = z.infer<typeof HelpConversationSchema>
export type HelpConversationDetail = z.infer<typeof HelpConversationDetailSchema>
export type SendHelpMessage = z.infer<typeof SendHelpMessageSchema>
export type HelpFeedback = z.infer<typeof HelpFeedbackSchema>
export type HelpBootstrap = z.infer<typeof HelpBootstrapSchema>
export type HelpArticleView = z.infer<typeof HelpArticleViewSchema>
export type HelpStreamEvent = z.infer<typeof HelpStreamEventSchema>
export type HelpArticleRevision = z.infer<typeof HelpArticleRevisionSchema>
export type AdminHelpArticle = z.infer<typeof AdminHelpArticleSchema>
export type SaveHelpArticleRevision = z.infer<typeof SaveHelpArticleRevisionSchema>
export type HelpSettings = z.infer<typeof HelpSettingsSchema>
export type AdminHelpSettings = z.infer<typeof AdminHelpSettingsSchema>
export type SaveHelpSettings = z.infer<typeof SaveHelpSettingsSchema>
export type HelpVectorSettings = z.infer<typeof HelpVectorSettingsSchema>
export type HelpIndexBuild = z.infer<typeof HelpIndexBuildSchema>
export type AdminHelpVectorView = z.infer<typeof AdminHelpVectorViewSchema>
export type SaveHelpVectorSettings = z.infer<typeof SaveHelpVectorSettingsSchema>
export type HelpRelease = z.infer<typeof HelpReleaseSchema>
export type HelpReleaseChange = z.infer<typeof HelpReleaseChangeSchema>
export type AdminHelpReleasesView = z.infer<typeof AdminHelpReleasesViewSchema>
export type AdminHelpFeedbackItem = z.infer<typeof AdminHelpFeedbackItemSchema>
export type AdminHelpFeedbackView = z.infer<typeof AdminHelpFeedbackViewSchema>
export type HelpTrial = z.infer<typeof HelpTrialSchema>
