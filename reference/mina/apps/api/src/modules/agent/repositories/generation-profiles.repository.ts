import type {
  GenerationProfile,
  GenerationProfileLayer,
  GenerationProfileScope,
  ImageGenerationDefaults,
  VideoGenerationDefaults,
} from '@mina/contracts/modules/agent/generation-profile'

export interface UpsertGenerationProfileRecordInput {
  accountId: string
  id: string
  imageDefaults: ImageGenerationDefaults
  timestamp: string
  videoDefaults: VideoGenerationDefaults
  /** Inserts both defaults; conflicts update only the submitted kinds. */
  updateKinds?: readonly ('imageDefaults' | 'videoDefaults')[]
}

export interface UpsertGenerationProfileLayerRecordInput {
  accountId: string
  id: string
  imageDefaults: ImageGenerationDefaults | null
  scope: GenerationProfileScope
  timestamp: string
  videoDefaults: VideoGenerationDefaults | null
  /** Absent writes null: follow the level above. */
  realPersonMode?: boolean | null
  /** A switch from the panel must not overwrite a concurrent change to a different setting. */
  onlyRealPersonMode?: boolean
  /** Absent writes null: follow the level above. */
  shotContinuity?: boolean | null
  /** Absent writes null: follow the level above. */
  qualityReview?: boolean | null
}

export interface GenerationProfilesRepository {
  findAccountProfile(accountId: string): Promise<GenerationProfile | undefined>
  /** A project's or canvas's own override, without anything inherited. */
  findLayer(input: { accountId: string; scope: GenerationProfileScope }): Promise<GenerationProfileLayer | undefined>
  upsertLayer(input: UpsertGenerationProfileLayerRecordInput, tx?: import('../../../db/client').MinaDbTransaction): Promise<GenerationProfileLayer>
  upsertProfile(input: UpsertGenerationProfileRecordInput): Promise<GenerationProfile>
}
