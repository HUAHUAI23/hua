import { z } from 'zod'

import { PromptSourceSchema } from '../market/prompt-source'
import { MarketOriginSchema, MarketShellSchema } from '../market/shell.schemas'
import {
ScriptDocumentTypeSchema,
ScriptIdSchema,
ScriptIsoDateTimeSchema,
ScriptLocaleSchema,
ScriptModuleKeySchema,
ScriptSectionIdSchema,
ScriptStageSchema,
ScriptStagePresetSchema,
} from './base.schemas'

export const ScriptModelTierSchema = z.enum(['fast', 'main', 'judge'])
export const ScriptCheckpointPolicySchema = z.enum(['required', 'auto_if_ready'])
export const ScriptOutputModeSchema = z.enum(['replace', 'transform'])
export const ScriptOutputScopeSchema = z.enum(['stage', 'cursor_each'])

export const PlaybookSectionSchema = z.object({
  id: ScriptSectionIdSchema,
  title: z.string().trim().min(1).max(200),
  placeholder: z.string().max(1_000).default(''),
  docType: ScriptDocumentTypeSchema,
})
export const PlaybookStepOutputSchema = z.object({
  ownerStepId: ScriptIdSchema.optional(),
  docType: ScriptDocumentTypeSchema,
  sectionId: ScriptSectionIdSchema,
  scope: ScriptOutputScopeSchema,
  mode: ScriptOutputModeSchema,
})
export const SCRIPT_CONTEXT_EPISODES_MAX = 5
/**
 * Which episodes of an episode-by-episode result a step reads while it writes
 * episode N. `before` reads the nearest earlier episodes that have an adopted
 * result, `after` the episodes right after N; `all` reads every adopted
 * episode. An earlier stage's result is read for N itself plus the range; a
 * later stage's result (a reverse reference: what was actually written) only
 * for episodes before N. Omitted reads episode N alone.
 */
export const ScriptContextEpisodesSchema = z.union([
  z.literal('all'),
  z.object({
    before: z.number().int().min(0).max(SCRIPT_CONTEXT_EPISODES_MAX).default(0),
    after: z.number().int().min(0).max(SCRIPT_CONTEXT_EPISODES_MAX).default(0),
  }),
])
export const ScriptContextSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('stage_final'), stage: ScriptStageSchema, episodes: ScriptContextEpisodesSchema.optional() }),
  z.object({ kind: z.literal('step_final'), stage: ScriptStageSchema, step: z.number().int().min(1).max(100), stepId: ScriptIdSchema.optional() }),
])
/** What a step reads besides its own current text. */
export const ScriptStepContextSchema = z.object({
  includeInitialInput: z.boolean().default(true),
  /** Omitted follows every preceding result; [] intentionally reads none. */
  sources: z.array(ScriptContextSourceSchema).max(1_000).optional(),
})
export type ScriptContextSource = z.infer<typeof ScriptContextSourceSchema>
export type ScriptContextEpisodes = z.infer<typeof ScriptContextEpisodesSchema>
export type ScriptStepContext = z.infer<typeof ScriptStepContextSchema>
export const PlaybookStepSchema = z.object({
  id: ScriptIdSchema.optional(),
  context: ScriptStepContextSchema.optional(),
  instruction: z.string().max(100_000).optional(),
  no: z.number().int().min(1).max(100),
  title: z.string().trim().min(1).max(200),
  /** Modules every run of this step sends with its task. */
  modules: z.array(ScriptModuleKeySchema).max(100),
  /** Modules a router call loads only when their activation conditions hold for this run's material. */
  mayActivate: z.array(ScriptModuleKeySchema).max(100).default([]),
  /** The model tier this step writes with; absent writes with the default model. */
  modelTier: ScriptModelTierSchema.optional(),
  writes: z.array(PlaybookStepOutputSchema).max(8).default([]),
  checkpoint: ScriptCheckpointPolicySchema,
  report: z.object({
    sections: z.array(z.object({
      id: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/),
      title: z.string().trim().min(1).max(200),
    })).max(100),
  }).optional(),
})
export const SCRIPT_EPISODE_BATCH_MAX = 20
export const SCRIPT_CONTINUITY_MAX = 5
/** A stage that advances episode by episode. Its results are written once per
 * episode and the stage moves through the episodes in batches. */
export const PlaybookEpisodicSchema = z.object({
  batchSize: z.number().int().min(1).max(SCRIPT_EPISODE_BATCH_MAX),
  /** The step each later batch starts from; earlier steps run once. */
  resumeStep: z.number().int().min(1).max(100).default(1),
  /** How many preceding episodes' adopted results of this stage each episode reads. */
  continuity: z.number().int().min(0).max(SCRIPT_CONTINUITY_MAX).default(0),
  /**
   * An earlier episode-by-episode stage this one follows: episode N is ready to
   * write once that stage has adopted episode N. Absent, the stage works on its
   * own and reads whatever exists. A reference that no longer names an earlier
   * episodic stage is ignored.
   */
  follows: ScriptStageSchema.optional(),
})
export const PlaybookStageSchema = z.object({
  stage: ScriptStageSchema,
  title: z.string().trim().min(1).max(200),
  preset: ScriptStagePresetSchema.optional(),
  locale: ScriptLocaleSchema,
  instruction: z.string().max(100_000),
  /** Shown when the stage first opens, before any step has produced output. */
  openingMessage: z.string().max(10_000).optional(),
  /** The stage result. Its title follows the last step's title. */
  deliverable: z.array(PlaybookSectionSchema).length(1),
  steps: z.array(PlaybookStepSchema).min(1).max(100),
  episodic: PlaybookEpisodicSchema.optional(),
  source: z.enum(['builtin', 'override']).default('builtin'),
})

/** Modules are one library shared by the whole method; steps refer to them by
 * key and decide whether a module always joins or joins on demand. `stage`
 * records where a module was created, nothing more. */
export const ScriptPlaybookModuleSchema = z.object({
  key: ScriptModuleKeySchema,
  stage: ScriptStageSchema,
  locale: ScriptLocaleSchema,
  name: z.string().trim().min(1).max(200),
  /** Natural-language conditions the module router weighs when a step loads this module on demand. */
  activateWhen: z.array(z.string().trim().min(1).max(1_000)).max(20).default([]),
  params: z.record(z.string(), z.unknown()).default({}),
  body: z.string().max(100_000),
  isEnabled: z.boolean().default(true),
  completeness: z.enum(['complete', 'compressed', 'pending']).default('complete'),
  version: z.number().int().min(1).default(1),
  source: z.enum(['builtin', 'override', 'custom']).default('builtin'),
  fingerprint: z.string().min(1).max(128).optional(),
})
export const ScriptPlaybookSnapshotSchema = z.object({
  schemaVersion: z.literal(4),
  promptSource: PromptSourceSchema.optional(),
  fingerprint: z.string().min(1).max(128),
  locale: ScriptLocaleSchema,
  modules: z.array(ScriptPlaybookModuleSchema).max(100),
  stages: z.array(PlaybookStageSchema).min(1).max(100),
})
export const ScriptPlaybookSchema = z.object({
  stageOrder: z.array(ScriptStageSchema).min(1).max(100).optional(),
  revision: z.number().int().positive().default(1),
  id: ScriptIdSchema,
  accountId: ScriptIdSchema,
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2_000),
  isDefault: z.boolean(),
  isSystem: z.boolean().optional(),
  locale: ScriptLocaleSchema,
  /** Present on a method held through the creative market. */
  market: MarketShellSchema.optional(),
  origin: MarketOriginSchema.optional(),
  createdAt: ScriptIsoDateTimeSchema,
  updatedAt: ScriptIsoDateTimeSchema,
})

/** Execution choices expose metadata, never the method's prompts. */
export const ScriptPlaybookChoiceSchema = ScriptPlaybookSchema.pick({
  id: true, name: true, description: true, locale: true, isDefault: true, isSystem: true,
}).extend({
  source: z.enum(['system', 'own', 'market']),
  available: z.boolean(),
  readable: z.boolean(),
  privatePrompts: z.boolean().default(false),
})
export const ScriptPlaybookChoicesQuerySchema = z.object({
  cursor: ScriptIdSchema.optional(),
  search: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
})
export const ScriptPlaybookChoicesResponseSchema = z.object({
  items: z.array(ScriptPlaybookChoiceSchema).max(50),
  defaultItem: ScriptPlaybookChoiceSchema,
  nextCursor: ScriptIdSchema.optional(),
})
export type ScriptPlaybookChoice = z.infer<typeof ScriptPlaybookChoiceSchema>
export type ScriptPlaybookChoicesQuery = z.infer<typeof ScriptPlaybookChoicesQuerySchema>

export const CreateScriptPlaybookSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2_000).default(''),
  mode: z.enum(['blank', 'fork']).default('fork'),
  sourceId: ScriptIdSchema.optional(),
  locale: ScriptLocaleSchema.optional(),
})
export const UpdateScriptPlaybookSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(2_000).optional(),
}).refine((value) => Object.keys(value).length > 0)
export const ScriptPlaybookParamsSchema = z.object({ id: ScriptIdSchema })
export const ScriptPlaybookStageParamsSchema = ScriptPlaybookParamsSchema.extend({ stage: ScriptStageSchema })
export const ScriptPlaybookModuleParamsSchema = ScriptPlaybookParamsSchema.extend({
  moduleKey: ScriptModuleKeySchema,
})
export const ScriptPlaybookLocaleQuerySchema = z.object({ locale: ScriptLocaleSchema.default('zh-Hans') })
export const SaveScriptPlaybookStageSchema = PlaybookStageSchema.omit({ source: true })
/** An autosaved stage: the method revision it was edited from guards against overwriting another window's save. */
export const PutScriptPlaybookStageSchema = SaveScriptPlaybookStageSchema.extend({
  expectedRevision: z.number().int().positive().optional(),
})
export const SaveScriptPlaybookWorkflowSchema = z.object({
  stages: z.array(SaveScriptPlaybookStageSchema).min(1).max(100),
  expectedRevision: z.number().int().positive(),
})
export const SaveScriptPlaybookModuleSchema = ScriptPlaybookModuleSchema.omit({
  fingerprint: true,
  source: true,
})
export const PutScriptPlaybookModuleSchema = SaveScriptPlaybookModuleSchema.extend({
  expectedRevision: z.number().int().positive().optional(),
})
const ScriptPlaybookTransferShape = {
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2_000).default(''),
  locale: ScriptLocaleSchema.optional(),
  stages: z.array(SaveScriptPlaybookStageSchema).max(100),
  modules: z.array(SaveScriptPlaybookModuleSchema).max(100),
}
export const ImportScriptPlaybookSchema = z.strictObject({ format: z.literal('mina.script-playbook.v4'), ...ScriptPlaybookTransferShape })
export const SCRIPT_PLAYBOOK_TRANSFER_FORMAT = 'mina.script-playbook.v4' as const
export const ScriptPlaybookImportPreviewResponseSchema = z.object({
  valid: z.boolean(), diagnostics: z.array(z.string()),
  stages: z.number().int().nonnegative(), modules: z.number().int().nonnegative(),
})
export const ScriptPlaybookResponseSchema = z.object({ item: ScriptPlaybookSchema })
export const ScriptPlaybookListResponseSchema = z.object({ items: z.array(ScriptPlaybookSchema) })
export const ScriptPlaybookStageResponseSchema = z.object({ item: PlaybookStageSchema, revision: z.number().int().positive().optional() })
export const ScriptPlaybookModuleResponseSchema = z.object({
  item: ScriptPlaybookModuleSchema,
  builtin: ScriptPlaybookModuleSchema.optional(),
  overridden: z.boolean(),
  revision: z.number().int().positive().optional(),
})
export const ScriptStageTemplatesQuerySchema = ScriptPlaybookLocaleQuerySchema.extend({ stage: ScriptStageSchema })
/** The stage templates an author adds from: a blank stage and the two episode templates. */
export const ScriptStageTemplatesResponseSchema = z.object({ items: z.object({
  blank: PlaybookStageSchema, episode_outline: PlaybookStageSchema, episode_script: PlaybookStageSchema,
}) })
/** A module without its instructions: what lists, pickers and step rows need. Bodies are read one at a time. */
export const ScriptPlaybookModuleSummarySchema = ScriptPlaybookModuleSchema.pick({
  key: true, stage: true, locale: true, name: true, activateWhen: true, isEnabled: true, completeness: true, source: true,
}).extend({ bodyLength: z.number().int().nonnegative() })
export const ScriptPlaybookModuleListResponseSchema = z.object({ items: z.array(ScriptPlaybookModuleSummarySchema) })
/** Everything the method editor loads at once: stages in order and the module library as summaries. */
export const ScriptPlaybookEditorWorkflowSchema = z.object({
  revision: z.number().int().positive(),
  fingerprint: z.string().min(1).max(128),
  locale: ScriptLocaleSchema,
  stages: z.array(PlaybookStageSchema).min(1).max(100),
  modules: z.array(ScriptPlaybookModuleSummarySchema).max(100),
})
/** The built-in reference modules an author may copy into a method. */
export const ScriptBuiltinModuleListResponseSchema = z.object({ items: z.array(ScriptPlaybookModuleSummarySchema) })
export const ImportScriptBuiltinModulesSchema = z.object({ keys: z.array(ScriptModuleKeySchema).min(1).max(100) })
export const ImportScriptBuiltinModulesResponseSchema = z.object({
  items: z.array(ScriptPlaybookModuleSummarySchema), revision: z.number().int().positive(),
})
export const ScriptPlaybookStepParamsSchema = ScriptPlaybookStageParamsSchema.extend({ step: z.coerce.number().int().min(1).max(100) })
/** One block of an assembled prompt, in the order the model reads it. */
export const ScriptPromptPreviewSectionSchema = z.object({
  kind: z.enum(['system_protocol', 'output_protocol', 'output_language', 'stage_instruction', 'module', 'step_instruction', 'step_constraint', 'routed_modules']),
  /** `system`: the system message, shared by the stage's steps. `step`: in the user message, after the material the step reads. */
  placement: z.enum(['system', 'step']).default('system'),
  moduleKey: ScriptModuleKeySchema.optional(),
  moduleName: z.string().max(200).optional(),
  text: z.string(),
  chars: z.number().int().nonnegative(),
})
export const ScriptPromptPreviewInputSchema = z.object({
  kind: z.enum(['initial_input', 'reference', 'current_text', 'author_request', 'prior_requests', 'creative_notes']),
  title: z.string().max(300).optional(),
})
/** What a step would send, without calling a model: its rules and methods in full, in reading order, and the material it reads, named but not filled. */
export const ScriptPromptPreviewResponseSchema = z.object({
  stage: ScriptStageSchema,
  step: z.number().int().min(1).max(100),
  sections: z.array(ScriptPromptPreviewSectionSchema),
  inputs: z.array(ScriptPromptPreviewInputSchema),
  onDemand: z.array(z.object({ key: ScriptModuleKeySchema, name: z.string().max(200), activateWhen: z.array(z.string()) })),
  systemChars: z.number().int().nonnegative(),
  modelTier: ScriptModelTierSchema,
})
export type PlaybookSection = z.infer<typeof PlaybookSectionSchema>
export type PlaybookStep = z.infer<typeof PlaybookStepSchema>
export type PlaybookStepOutput = z.infer<typeof PlaybookStepOutputSchema>
export type PlaybookStage = z.infer<typeof PlaybookStageSchema>
export type ScriptPlaybookModule = z.infer<typeof ScriptPlaybookModuleSchema>
export type ScriptPlaybookModuleSummary = z.infer<typeof ScriptPlaybookModuleSummarySchema>
export type ScriptPlaybookEditorWorkflow = z.infer<typeof ScriptPlaybookEditorWorkflowSchema>
export type ScriptPromptPreview = z.infer<typeof ScriptPromptPreviewResponseSchema>
export type ScriptPromptPreviewSection = z.infer<typeof ScriptPromptPreviewSectionSchema>
export type ScriptPlaybook = z.infer<typeof ScriptPlaybookSchema>
export type ScriptPlaybookSnapshot = z.infer<typeof ScriptPlaybookSnapshotSchema>
export type ImportScriptPlaybookInput = z.infer<typeof ImportScriptPlaybookSchema>
export type ScriptModelTier = z.infer<typeof ScriptModelTierSchema>
export type PlaybookEpisodic = z.infer<typeof PlaybookEpisodicSchema>
export type ScriptStagePreset = z.infer<typeof ScriptStagePresetSchema>
