import {
  OPENAI_GPT_IMAGE_2_5_FLARE_MODEL,
  OPENAI_GPT_IMAGE_2_5_SUNBURST_MODEL,
  OPENAI_GPT_IMAGE_2_6_FLARE_MODEL,
  OPENAI_GPT_IMAGE_2_6_SUNBURST_MODEL,
  VOLCENGINE_SEEDREAM_5_5_MODEL,
  VOLCENGINE_SEEDREAM_5_PRO_MODEL,
} from './image-model-params.schemas'
import { VOLCENGINE_SEEDANCE_2_0_MINI_MODEL, VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL, VOLCENGINE_SEEDANCE_2_5_MODEL } from './video-model-params.schemas'

export interface IntegratedMediaModel {
  capability: 'image' | 'video'
  /** The short name shown wherever the model is picked or listed. */
  displayName: string
  model: string
  provider: 'google' | 'openai' | 'volcengine'
}

/**
 * Every integrated media model with its short name. The canvas model menu, the model catalog,
 * pricing administration and connection settings all read this list, so one model never shows up
 * under two names, and a settings page can offer real choices instead of asking for raw ids.
 * Order is the order pickers list them in.
 */
export const INTEGRATED_MEDIA_MODELS: readonly IntegratedMediaModel[] = [
  { provider: 'google', capability: 'image', model: 'gemini-3.1-flash-image-preview', displayName: 'Gemini 3.1 Flash Image' },
  { provider: 'google', capability: 'image', model: 'gemini-3-pro-image-preview', displayName: 'Gemini 3 Pro Image' },
  { provider: 'google', capability: 'video', model: 'veo-3.1-generate-preview', displayName: 'Veo 3.1' },
  { provider: 'google', capability: 'video', model: 'veo-3.1-fast-generate-preview', displayName: 'Veo 3.1 Fast' },
  { provider: 'volcengine', capability: 'image', model: VOLCENGINE_SEEDREAM_5_PRO_MODEL, displayName: 'Seedream 5.0 Pro' },
  { provider: 'volcengine', capability: 'image', model: VOLCENGINE_SEEDREAM_5_5_MODEL, displayName: 'Seedream 5.5' },
  { provider: 'volcengine', capability: 'video', model: 'doubao-seedance-2-0-260128', displayName: 'Seedance 2.0' },
  { provider: 'volcengine', capability: 'video', model: 'doubao-seedance-2-0-fast-260128', displayName: 'Seedance 2.0 Fast' },
  { provider: 'volcengine', capability: 'video', model: 'doubao-seedance-1-5-pro-251215', displayName: 'Seedance 1.5 Pro' },
  { provider: 'volcengine', capability: 'video', model: VOLCENGINE_SEEDANCE_2_5_MODEL, displayName: 'Seedance 2.5' },
  { provider: 'volcengine', capability: 'video', model: VOLCENGINE_SEEDANCE_2_0_MINI_MODEL, displayName: 'Seedance 2.0 mini' },
  { provider: 'volcengine', capability: 'video', model: VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL, displayName: 'Seedance 2.5 Flash' },
  { provider: 'openai', capability: 'image', model: OPENAI_GPT_IMAGE_2_5_SUNBURST_MODEL, displayName: 'GPT Image 2.5 Sunburst' },
  { provider: 'openai', capability: 'image', model: OPENAI_GPT_IMAGE_2_5_FLARE_MODEL, displayName: 'GPT Image 2.5 Flare' },
  { provider: 'openai', capability: 'image', model: OPENAI_GPT_IMAGE_2_6_SUNBURST_MODEL, displayName: 'GPT Image 2.6 Sunburst' },
  { provider: 'openai', capability: 'image', model: OPENAI_GPT_IMAGE_2_6_FLARE_MODEL, displayName: 'GPT Image 2.6 Flare' },
]

const displayNames = new Map(INTEGRATED_MEDIA_MODELS.map((item) => [item.model, item.displayName]))

/** The short name, or the raw id for a model this list does not know (a custom admin entry). */
export const mediaModelDisplayName = (model: string): string => displayNames.get(model) ?? model

/** The models one provider serves for one capability, in picker order. */
export const integratedMediaModels = (provider: string, capability?: 'image' | 'video'): IntegratedMediaModel[] =>
  INTEGRATED_MEDIA_MODELS.filter((item) => item.provider === provider && (!capability || item.capability === capability))
