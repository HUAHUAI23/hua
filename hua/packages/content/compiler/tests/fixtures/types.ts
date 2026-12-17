/**
 * Standalone schema types for CHN compiler regression fixtures.
 * Pure data shapes aligned with CHN.md §3.2, AST-1b, and GEN-ARKa model capabilities.
 */

/** Supported compiler rendering locales. */
export type FixtureLocale = 'zh-Hans' | 'en'

/** Fixture category grouping for regression organization. */
export type FixtureCategory =
  | 'same_name_characters'
  | 'variant_resolution'
  | 'uploads'
  | 'voice_binding'
  | 'continuation_and_keyframe'
  | 'bilingual_slot_order'
  | 'slot_overflow_blocking'
  | 'duration_fallback'
  | 'mode_fallback'

/** Asset category aligned with AST-1b StoryAssets. */
export type FixtureAssetType = 'character' | 'scene' | 'prop'

/** One variant snapshot inside a fixture asset. */
export interface FixtureAssetVariant {
  readonly id: string
  readonly refKey: string
  readonly stateKey: string
  readonly title: string
  readonly isDefault: boolean
  readonly inheritsFromVariantId?: string
}

/** One image binding snapshot inside a fixture asset. */
export interface FixtureAssetImage {
  readonly id: string
  readonly variantId: string
  readonly refKey: string
  readonly mediaId: string
  readonly isPrimary: boolean
  readonly caption?: string
  readonly outdatedReasons?: readonly ('asset' | 'style')[]
  readonly supplied?: boolean
}

/** One story asset snapshot visible to the deterministic compiler. */
export interface FixtureAssetSnapshot {
  readonly id: string
  readonly type: FixtureAssetType
  readonly refKey: string
  readonly name: string
  readonly description?: string
  readonly defaultVariantId: string
  readonly voiceRefKey?: string
  readonly voiceMediaId?: string
  readonly variants: readonly FixtureAssetVariant[]
  readonly images: readonly FixtureAssetImage[]
}

/** One user-uploaded media reference in the authorized or unauthorized manifest. */
export interface FixtureUploadRef {
  readonly refKey: string
  readonly kind: 'image' | 'video' | 'audio'
  readonly mediaId: string
  readonly authorized: boolean
  readonly label?: string
}

/** Video model capability snapshot aligned with @hua/model-catalog Volcengine Ark specs. */
export interface FixtureModelCapabilities {
  readonly maxReferenceImages: number
  readonly maxReferenceVideos: number
  readonly maxReferenceAudios: number
  readonly supportsFirstFrame: boolean
  readonly supportsLastFrame: boolean
  readonly supportsReferenceImages: boolean
  readonly supportsReferenceVideos: boolean
  readonly supportsReferenceAudio: boolean
  readonly minDurationSeconds: number
  readonly maxDurationSeconds: number
}

/** Generation model profile snapshot for a fixture case. */
export interface FixtureModelProfile {
  readonly modelKey: string
  readonly displayName: string
  readonly defaultDurationSeconds: number
  readonly aspectRatio: string
  readonly resolution: string
  readonly capabilities: FixtureModelCapabilities
}

/** Episode or shot-level variant binding hint from upstream context. */
export interface FixtureEpisodeVariantBinding {
  readonly assetId: string
  readonly variantId: string
  readonly shotId?: string
  readonly segmentKey?: string
}

/** Requested duration parsed from storyboard or shot production envelope. */
export type FixtureDurationSpec =
  | { readonly kind: 'seconds'; readonly seconds: number }
  | { readonly kind: 'default' }

/** Optional keyframe specification for a shot input. */
export interface FixtureKeyframeInput {
  readonly reason?: string
  readonly prompt: string
}

/** Input payload for a single shot in a regression fixture. */
export interface FixtureShotInput {
  readonly documentId: string
  readonly documentVersion: number
  readonly shotId: string
  readonly ordinal: number
  readonly title: string
  readonly rawEnvelope: string
  readonly sourceShotBody: string
  readonly sourceDuration?: FixtureDurationSpec
  readonly draftDuration?: FixtureDurationSpec
  readonly continuesFromShotId?: string
  readonly episodeVariantBindings?: readonly FixtureEpisodeVariantBinding[]
  readonly keyframe?: FixtureKeyframeInput
}

/** Media slot kind on a compiled generation node. */
export type FixtureMediaSlotKind =
  | 'firstFrame'
  | 'lastFrame'
  | 'inputImages'
  | 'referenceImages'
  | 'referenceVideos'
  | 'referenceAudios'

/** Source bound to a compiled media slot. */
export type FixtureMediaSlotSource =
  | { readonly type: 'media_object'; readonly mediaId: string }
  | { readonly type: 'plan_node_output'; readonly nodeKey: string }
  | { readonly type: 'shot_output'; readonly shotId: string; readonly role: 'last_frame' }

/** Expected media slot entry on a compiled node. */
export interface FixtureExpectedMediaSlot {
  readonly key: string
  readonly slot: FixtureMediaSlotKind
  readonly order: number
  readonly source: FixtureMediaSlotSource
}

/** Expected rendered mention token mapped to a slot key. */
export interface FixtureExpectedPromptMention {
  readonly slotKey: string
  readonly token: string
}

/** Expected keyframe image node generated ahead of the video node. */
export interface FixtureExpectedKeyframeNode {
  readonly key: string
  readonly mediaSlots: readonly FixtureExpectedMediaSlot[]
  readonly renderedPromptContains: readonly string[]
  readonly renderedPromptExcludes: readonly string[]
}

/** Expected directed edge between plan nodes. */
export interface FixtureExpectedEdge {
  readonly fromNodeKey: string
  readonly toNodeKey: string
}

/** Expected non-blocking adjustment written to the compile report. */
export interface FixtureExpectedAdjustment {
  readonly code: string
  readonly from?: string | number
  readonly to?: string | number
  readonly refKey?: string
}

/** Expected blocking reference recorded in report.blockedRefs. */
export interface FixtureExpectedBlockedRef {
  readonly refKey: string
  readonly reason: string
}

/** Expected diagnostic issue recorded in report.issues. */
export interface FixtureExpectedIssue {
  readonly code: string
  readonly severity: 'warning' | 'error'
  readonly refKey?: string
}

/** Video compilation mode selected by the compiler. */
export type FixtureCompileMode = 'text_to_video' | 'first_frame' | 'reference_images'

/** Expected per-shot compilation output and diagnostics. */
export interface FixtureShotExpectation {
  readonly identity: {
    readonly documentId: string
    readonly shotId: string
  }
  readonly status: 'planned' | 'blocked'
  readonly insertable: boolean
  readonly mode: FixtureCompileMode
  readonly durationSeconds: number
  readonly continuesFromShotId?: string
  readonly renderedPromptContains: readonly string[]
  readonly renderedPromptExcludes: readonly string[]
  readonly promptMentions: readonly FixtureExpectedPromptMention[]
  readonly mediaSlots: readonly FixtureExpectedMediaSlot[]
  readonly keyframeNode?: FixtureExpectedKeyframeNode
  readonly edges: readonly FixtureExpectedEdge[]
  readonly adjustments: readonly FixtureExpectedAdjustment[]
  readonly blockedRefs: readonly FixtureExpectedBlockedRef[]
  readonly issues: readonly FixtureExpectedIssue[]
  readonly deterministic: true
}

/** One shot paired with its expected compilation outcome. */
export interface FixtureShotCase {
  readonly input: FixtureShotInput
  readonly expected: FixtureShotExpectation
}

/** Graph-level validation case for shot ordering, duplicates, missing predecessors, or cycles. */
export interface FixtureGraphValidationCase {
  readonly id: string
  readonly description: string
  readonly shots: readonly {
    readonly shotId: string
    readonly ordinal: number
    readonly continuesFromShotId?: string
  }[]
  readonly expectedErrorCode:
    | 'duplicate_shot_id'
    | 'missing_predecessor_shot'
    | 'continuation_cycle'
  readonly expectedOffendingShotIds: readonly string[]
}

/** Complete compiler regression fixture scenario. */
export interface CompilerFixtureCase {
  readonly id: string
  readonly title: string
  readonly category: FixtureCategory
  readonly locale: FixtureLocale
  readonly description: string
  readonly minaReference?: string
  readonly modelProfile: FixtureModelProfile
  readonly assets: readonly FixtureAssetSnapshot[]
  readonly uploads: readonly FixtureUploadRef[]
  readonly shots: readonly FixtureShotCase[]
  readonly graphInsertable: boolean
  readonly graphValidationCases?: readonly FixtureGraphValidationCase[]
}

/** Top-level JSON file envelope for a compiler fixture dataset. */
export interface CompilerFixtureDataset {
  readonly schemaVersion: 1
  readonly datasetId: string
  readonly description: string
  readonly cases: readonly CompilerFixtureCase[]
}
