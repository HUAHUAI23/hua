import type { EpisodeAssetUsage } from '@mina/contracts/modules/series/episode-asset'
import type { GenerationProfile } from '@mina/contracts/modules/agent/generation-profile'
import type { StyleProfile } from '@mina/contracts/modules/agent/style-profile'
import type { CompileIssue, ProductionPlanMode } from '@mina/contracts/modules/agent/plan-graph'
import type { AssetImageOutdatedReason, StoryAsset, StoryAssetImage, StoryAssetVoice } from '@mina/contracts/modules/story-assets'
import type { ResourceKind, TaskConfig, TaskKind } from '@mina/contracts/modules/tasks'
import type { MinaLocale } from '@mina/i18n'

import type { ModelSpec } from '../../tasks/models/model-spec'

export type ProductionChainKey = 'production.single_shot' | 'production.storyboard_to_video'

export type ParsedDuration =
  | { kind: 'default' }
  | { kind: 'seconds'; seconds: number }

export interface EnvelopeParseError {
  code: string
  line?: number
  message: string
  path?: string
}

export interface ParseResult<T> {
  errors: EnvelopeParseError[]
  ok: boolean
  value?: T
}

export interface ParsedStoryboardShot {
  body: string
  duration?: ParsedDuration
  index: number
  raw: string
  /** Stable identity from the shared storyboard protocol grammar. */
  shotId?: string
  title?: string
  /** The earlier unit this one continues from its last frame, as the storyboard says. */
  continues?: { shotId: string; basis?: string }
}

export interface ParsedShotProduction {
  aspect?: string
  /** The video prompt only; a keyframe section is split out into {@link keyframe}. */
  body: string
  duration?: ParsedDuration
  /**
   * The shot's opening still, when the model judged one necessary: its own still-frame
   * prompt (with @refs to the pure scene and the people) and the model's stated reason.
   */
  keyframe?: { prompt: string; reason?: string }
  plan?: ProductionPlanMode
  raw: string
}

export interface CompileUploadReference {
  kind: ResourceKind
  label?: string
  mediaObjectId: string
  refKey: string
}

export interface CompilerModelRegistry {
  get(kind: TaskKind, provider: string, model: string): ModelSpec
}

export interface CompileShotInput {
  chainKey: ProductionChainKey
  envelope: ParsedShotProduction
  generationProfile: GenerationProfile
  styleProfile?: StyleProfile
  itemKey: string
  locale: MinaLocale
  modelRegistry: CompilerModelRegistry
  sourceText: string
  storyAssets: StoryAsset[]
  episodeUsagesByAssetId?: ReadonlyMap<string, readonly EpisodeAssetUsage[]>
  shotId?: string
  /** Shared within one compiled plan so fallback imagery is emitted once per asset ref. */
  fallbackNodeByRefKey?: Map<string, string>
  title: string
  uploads?: CompileUploadReference[]
  /** Non-blocking diagnostics found before compiling (a substituted state, say), kept on the report. */
  warnings?: CompileIssue[]
  /** The storyboard shot this compiles, recorded so the node can later tell it is out of date. */
  sourceShot?: { body: string; duration?: { kind: string; seconds?: number } | undefined; title?: string | undefined }
  /**
   * The earlier unit this shot continues (its last frame is this shot's image 1), applied only when shot continuity is
   * on: its video's last frame becomes image 1, named @prev in the body.
   */
  continuation?: { shotId: string; label: string }
}

export interface AssetImageBinding {
  asset: StoryAsset
  image: StoryAssetImage
}

export interface AssetVoiceBinding {
  asset: StoryAsset
  voice: StoryAssetVoice
}

export interface PrimaryAssetImage {
  asset: StoryAsset
  image: StoryAssetImage | undefined
}

export interface PrimaryAssetVoice {
  asset: StoryAsset
  voice: StoryAssetVoice | undefined
}

export interface VisualReference {
  asset?: StoryAsset
  expectedKind: 'image'
  firstStart: number
  label: string
  mediaObjectId?: string
  /** The bound image is older than its state is now (style, description…): bound anyway, said as a fact. */
  imageOutdated?: AssetImageOutdatedReason[]
  refKey: string
  source:
    | { type: 'media_object'; mediaObjectId: string }
    | { type: 'generated'; nodeKey: string }
    /** The last frame of another shot's video: a continuation (docs/design/agent-plaza/36). */
    | { type: 'shot_output'; shotId: string }
    | { type: 'placeholder'; label: string }
}

export interface AudioReference {
  asset?: StoryAsset
  expectedKind: 'audio'
  firstStart: number
  label: string
  mediaObjectId?: string
  /** The bound image is older than its state is now (style, description…): bound anyway, said as a fact. */
  imageOutdated?: AssetImageOutdatedReason[]
  refKey: string
  source:
    | { type: 'media_object'; mediaObjectId: string }
    | { type: 'placeholder'; label: string }
}

export interface ResolvedPromptReference {
  asset?: StoryAsset
  firstStart: number
  kind: 'visual' | 'audio' | 'video'
  label: string
  mediaObjectId?: string
  /** The bound image is older than its state is now (style, description…): bound anyway, said as a fact. */
  imageOutdated?: AssetImageOutdatedReason[]
  refKey: string
  source:
    | { type: 'media_object'; mediaObjectId: string }
    | { type: 'generated'; nodeKey: string }
    /** The last frame of another shot's video: a continuation (docs/design/agent-plaza/36). */
    | { type: 'shot_output'; shotId: string }
    | { type: 'placeholder'; label: string }
}

export interface PackedReferenceSlots {
  audios: AudioReference[]
  truncatedRefs: ResolvedPromptReference[]
  videos: ResolvedPromptReference[]
  visuals: VisualReference[]
}

export interface ReferenceSlotLimits {
  maxAudios: number
  maxImages: number
  maxVideos: number
}

export interface VideoCapabilityProbe {
  defaultDurationSeconds: number
  /** The shortest and longest clip the video model offers, when it offers any. */
  durationRange(): { min: number; max: number } | undefined
  maxAudios: number
  /** Image-to-image input cap of the profile image model. */
  maxImageInputs: number
  maxImages: number
  maxVideos: number
  canPrepareVideo(input: {
    audioCount?: number
    durationSeconds: number
    imageCount?: number
    mode: ProductionPlanMode
  }): boolean
  resolveDuration(input: {
    duration?: ParsedDuration
    mode: ProductionPlanMode
  }): { adjusted: boolean; seconds: number }
  videoTaskDraft(input: {
    durationSeconds: number
    mode: ProductionPlanMode
    prompt: string
  }): TaskConfig
  /** Width / height of the profile image model's output, when its params state a shape. */
  imageFrameRatio: number | undefined
  /** The video frame, e.g. "16:9", when the profile states one. */
  videoAspectRatio: string | undefined
  /**
   * Whether an image asked for the video's frame comes out in that frame — by a native aspect
   * ratio or a pixel size of the same shape. When false, a shot's opening still states the frame
   * in words. Unknown shapes and a model that cannot be asked count as false.
   */
  imageDrawsVideoFrame: boolean
  imageTaskDraft(input: {
    prompt: string
    /** Ask for this frame when the image model takes an aspect ratio natively (a shot's opening still). */
    aspectRatio?: string
  }): TaskConfig
}
