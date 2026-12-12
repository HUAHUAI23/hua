import { z } from 'zod'

export const ChainKeySchema = z.enum([
  'conversation.general',
  /** Free chat reply: prompts and history come from the conversation's lane. */
  'conversation.free',
  /** Free chat compression: a lane summary or a manual compaction. */
  'conversation.compact',
  /** One reasoning segment of an agent session: context and tools come from the session's kernel. */
  'agent.turn',
  'writing.novel',
  'writing.screenplay',
  'writing.storyboard',
  'writing.episode_breakdown',
  'writing.episode_plan',
  'assets.curation',
  'assets.extract',
  'style.bind',
  'production.single_shot',
  'production.storyboard_to_video',
  'production.node_form_revise',
  /** Breaks a reference video down into shots, look, structure and story (docs/design/agent-plaza/11). */
  'reference.analyze',
  /** Looks at rendered shots against the storyboard and the reference (docs/design/agent-plaza/23). */
  'production.review',
  'production.watch',
])

/** Chains whose prompts come from the conversation itself, never from a prompt package. */
export const SELF_PROMPTED_CHAIN_KEYS = ['conversation.free', 'conversation.compact', 'agent.turn'] as const
/** Chains that read pluggable prompt-package modules. */
export const PromptPackChainKeySchema = ChainKeySchema.exclude(SELF_PROMPTED_CHAIN_KEYS)

export const ChainFamilySchema = z.enum(['conversation', 'writing', 'assets', 'style', 'production'])
export const ChainResultKindSchema = z.enum(['text', 'asset_changes', 'episode_changes', 'plan', 'form_changes'])

/**
 * What a chain works on in a conversation: the whole canvas, or one node
 * form (its thread is the node's own). A chain that accepts neither runs
 * only on behalf of another (a review inside an agent session).
 */
export const ChainTargetSchema = z.enum(['canvas', 'node_form'])

export const ChainCatalogEntrySchema = z.object({
  /** Absent means the canvas: every chain that predates the field works on the canvas. */
  accepts: z.array(ChainTargetSchema).optional(),
  defaultHistoryEnabled: z.boolean(),
  key: ChainKeySchema,
  family: ChainFamilySchema,
  resultKind: ChainResultKindSchema,
  titleMessageKey: z.string().trim().min(1).max(200),
  descriptionMessageKey: z.string().trim().min(1).max(200),
})

export const ChainCatalogResponseSchema = z.object({
  items: z.array(ChainCatalogEntrySchema),
})

export const ChainParamsSchema = z.object({
  chainKey: ChainKeySchema,
})

export type ChainCatalogEntry = z.infer<typeof ChainCatalogEntrySchema>
export type ChainCatalogResponse = z.infer<typeof ChainCatalogResponseSchema>
export type ChainFamily = z.infer<typeof ChainFamilySchema>
export type ChainTarget = z.infer<typeof ChainTargetSchema>

/** The targets a chain accepts; a catalogue entry without the field accepts the canvas. */
export const chainAccepts = (chain: { accepts?: readonly ChainTarget[] | undefined }, target: ChainTarget): boolean =>
  (chain.accepts ?? ['canvas']).includes(target)
export type ChainKey = z.infer<typeof ChainKeySchema>
export type PromptPackChainKey = z.infer<typeof PromptPackChainKeySchema>
export type ChainParams = z.infer<typeof ChainParamsSchema>
export type ChainResultKind = z.infer<typeof ChainResultKindSchema>
