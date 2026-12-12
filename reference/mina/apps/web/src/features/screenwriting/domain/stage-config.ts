import type { ScriptDocumentType,ScriptOverview,ScriptStagePreset,ScriptStageRunStatus } from '@mina/contracts/modules/screenwriting'

export type ScriptStageSlug = string

export interface ScriptStageConfig {
  /** The stage's own deliverable: what the document panel opens by default. */
  docType: ScriptDocumentType
  /** Documents exposed as this stage's primary outputs. Shared configuration
   * documents such as the story bible have their own global entry. */
  docTypes: readonly ScriptDocumentType[]
  number: number
  /** Present exactly when the stage advances by episode; its value is the default auto-write count. */
  batchSize?: number | undefined
  /** The template the stage came from; shown, never branched on. */
  preset?: ScriptStagePreset | undefined
  title: string
  slug: ScriptStageSlug
  steps: number
}

/** Whether a stage writes one result per episode rather than one for the whole work. */
export const isEpisodicStage = (config: Pick<ScriptStageConfig, 'batchSize'>) => Boolean(config.batchSize)

/**
 * The stage's documents, ordered by the stage's own docTypes and narrowed to the
 * episodes currently on screen — a 40-episode script must not list 40 beatsheets
 * while the cursor sits on five of them.
 */
export const stageOutputDocuments = <T extends { docType: ScriptDocumentType; episodeId?: string | undefined }>(
  config: ScriptStageConfig,
  documents: readonly T[],
  visibleEpisodeIds: readonly string[],
): T[] => config.docTypes.flatMap((docType) => documents.filter((item) =>
  item.docType === docType && (!item.episodeId || visibleEpisodeIds.includes(item.episodeId))))

/**
 * An explicit document choice is a temporary view override, not a second
 * episode selector. Once the route moves to another episode, an old
 * episode-scoped id must stop winning over the route's primary document.
 */
export const scopedOpenDocument = <T extends {
  docType: ScriptDocumentType
  episodeId?: string | undefined
  id: string
}>(input: {
  documents: readonly T[]
  explicitDocumentId?: string
  primaryDocType: ScriptDocumentType
  primaryDocumentIds?: readonly string[]
  selectedEpisodeId?: string
}): T | undefined => {
  const primary = input.documents.find((document) => document.docType === input.primaryDocType && (!input.primaryDocumentIds || input.primaryDocumentIds.includes(document.id))
    && (input.selectedEpisodeId ? document.episodeId === input.selectedEpisodeId : !document.episodeId))
  const explicit = input.documents.find((document) => document.id === input.explicitDocumentId)
  if (!explicit) return primary
  if (!explicit.episodeId) return explicit
  return explicit.episodeId === input.selectedEpisodeId ? explicit : primary
}

/** 共享工具是否可用由真实数据能力决定，不靠阶段编号猜测。 */
export const storyBibleInteraction = (
  documents: readonly Pick<ScriptOverview['documents'][number], 'hasContent' | 'docType'>[],
  episodes: readonly Pick<ScriptOverview['episodes'][number], 'id'>[],
) => ({
  showDiagnostics: episodes.length > 0,
  showEntry: documents.some((document) => document.docType === 'story_bible' && document.hasContent),
})

export const stageConfigsFor = (stages: ScriptOverview['stages']): ScriptStageConfig[] => stages.map(stage => {
  const docTypes = stage.docTypes ?? []
  return { number: stage.stage, title: stage.title, steps: stage.totalSteps, slug: `stage_${stage.stage}`, docTypes,
    docType: docTypes[0] ?? '', ...(stage.batchSize ? { batchSize: stage.batchSize } : {}), ...(stage.preset ? { preset: stage.preset } : {}) }
})

/** Shown while the work's stages load. */
const pendingStage: ScriptStageConfig = { number: 1, title: '', steps: 1, slug: 'stage_1', docTypes: [], docType: '' }

export const configForStage = (value?: string | number, stages?: ScriptOverview['stages']): ScriptStageConfig => {
  const configs = stageConfigsFor(stages ?? [])
  return configs.find(item => item.slug === value || item.number === Number(value)) ?? configs[0] ?? pendingStage
}

export const maxUnlockedStage = (stages: ScriptOverview['stages']): ScriptStageConfig['number'] => {
  return Math.max(1, ...stages.map(stage => stage.stage))
}

export type ScriptConfirmTarget = 'next_episode' | 'next_step' | 'stage'

export interface ScriptConfirmedCursorSelection {
  episode: number
}

/** An episodic stage reopens at the episode the writer is viewing. */
export const reopenEpisodeSelection = (
  config: Pick<ScriptStageConfig, 'batchSize'>,
  episodeNumber?: number,
): { episodeNumber?: number } =>
  isEpisodicStage(config) && episodeNumber ? { episodeNumber } : {}

/** After reopen, the server cursor wins over a stale batch/episode URL. */
export const reopenedCursorSelection = (input: {
  batchSize?: number | undefined
  cursorFrom?: number | undefined
}): ScriptConfirmedCursorSelection | undefined => {
  if (!input.cursorFrom || input.cursorFrom < 1 || !input.batchSize) return undefined
  return { episode: input.cursorFrom }
}

/** 确认游标推进时，界面选择与运行时游标必须同步切换。 */
export const confirmedCursorSelection = (input: {
  batchSize?: number | undefined
  cursorFrom?: number | undefined
  target: ScriptConfirmTarget
}): ScriptConfirmedCursorSelection | undefined =>
  input.target === 'next_episode' ? reopenedCursorSelection(input) : undefined

/** What confirming the current step moves to; an episodic stage's last step moves to its next episode. */
export const checkpointConfirmTarget = (input: {
  batchSize?: number | undefined
  cursorTo?: number | undefined
  step: number
  totalEpisodes?: number | undefined
  totalSteps: number
}): ScriptConfirmTarget => {
  if (input.step < input.totalSteps) return 'next_step'
  const hasMoreEpisodes = Boolean(input.batchSize && input.totalEpisodes && (input.cursorTo ?? 0) < input.totalEpisodes)
  return hasMoreEpisodes ? 'next_episode' : 'stage'
}

export const nextActionFor = (status: ScriptStageRunStatus): 'start' | 'gate' | 'run' | 'confirm' | 'blocked' | 'done' => {
  if (status === 'idle') return 'start'
  if (status === 'awaiting_gate') return 'gate'
  if (status === 'awaiting_checkpoint' || status === 'blocked') return 'confirm'
  if (status === 'needs_rebase') return 'blocked'
  if (status === 'stage_done') return 'done'
  return 'run'
}

/** The work's delivery is its last stage's adopted result: per episode when that stage is episodic. */
export const scriptDeliveryReady = (overview: Pick<ScriptOverview, 'stages' | 'episodes' | 'documents'>): boolean => {
  const delivery = overview.stages.at(-1)
  const types = delivery?.docTypes ?? []
  if (!delivery || !types.length) return false
  const adopted = (episodeId?: string) => types.every(type => overview.documents.some(document => document.docType === type
    && document.episodeId === episodeId && document.finalizedVersion === document.version))
  if (!delivery.batchSize) return adopted()
  return overview.episodes.length > 0 && overview.episodes.every(episode => adopted(episode.id))
}

/** Production works episode by episode, so only an episodic delivery can be imported. */
export const scriptCanHandoff = (overview: Pick<ScriptOverview, 'stages' | 'episodes' | 'documents'>): boolean =>
  Boolean(overview.stages.at(-1)?.batchSize) && scriptDeliveryReady(overview)
