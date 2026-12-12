import type {
  GenerationDefaultsSource,
  ImageGenerationDefaults,
  VideoGenerationDefaults,
} from '@mina/contracts/modules/agent/generation-profile'

import { descriptorByValue, modelValue, type ModelDescriptor } from './generation-profile-defaults'

/**
 * A project's or canvas's own choice per kind. `null` follows whatever the
 * level above resolves to, so the "inherit" option is the absence of a value
 * rather than a copy that would silently stop tracking the parent.
 */
export interface GenerationLayerChoice {
  assistantModel?: string | null
  imageDefaults: ImageGenerationDefaults | null
  videoDefaults: VideoGenerationDefaults | null
  /** 真人模式: `null` follows the project (or stays off where nothing above sets it). */
  realPersonMode: boolean | null
  /** 镜头接续: `null` follows the project (or stays on where nothing above sets it); absent leaves the layer's value. */
  shotContinuity?: boolean | null
  /** AI 质检: `null` follows the project (or stays on where nothing above sets it); absent leaves the layer's value. */
  qualityReview?: boolean | null
}

export const emptyGenerationLayerChoice = (): GenerationLayerChoice => ({ imageDefaults: null, videoDefaults: null, realPersonMode: null })

/** The select value that means "follow the level above". Model values always contain `::`. */
export const INHERIT_MODEL_VALUE = 'inherit'

export type InheritSource = GenerationDefaultsSource

export const defaultsModelValue = (defaults: Pick<ImageGenerationDefaults, 'model' | 'providerName'>): string =>
  modelValue({ model: defaults.model, provider: defaults.providerName })

/** A model's display name from the catalog; the raw id when the catalog no longer lists it. */
export const defaultsModelName = (
  models: readonly ModelDescriptor[],
  defaults: Pick<ImageGenerationDefaults, 'model' | 'providerName'>,
): string => descriptorByValue([...models], defaultsModelValue(defaults))?.displayName ?? defaults.model
