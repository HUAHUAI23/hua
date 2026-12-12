import type { SystemModelOption } from '@mina/contracts/modules/admin'
import {
  OPENAI_GPT_IMAGE_2_5_FLARE_MODEL,
  OPENAI_GPT_IMAGE_2_5_SUNBURST_MODEL,
  OPENAI_GPT_IMAGE_2_6_FLARE_MODEL,
  OPENAI_GPT_IMAGE_2_6_SUNBURST_MODEL,
  VOLCENGINE_SEEDREAM_5_5_MODEL,
  VOLCENGINE_SEEDREAM_5_PRO_MODEL,
} from '@mina/contracts/modules/tasks/image-model-params'
import { VOLCENGINE_SEEDANCE_2_0_MINI_MODEL, VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL, VOLCENGINE_SEEDANCE_2_5_MODEL } from '@mina/contracts/modules/tasks/video-model-params'

// These IDs match the media adapters already shipped with the application.
export const systemModelSeeds: SystemModelOption[] = [
  ['google', 'image', 'gemini-3.1-flash-image-preview', 'Gemini 3.1 Flash Image'],
  ['google', 'image', 'gemini-3-pro-image-preview', 'Gemini 3 Pro Image'],
  ['google', 'video', 'veo-3.1-generate-preview', 'Veo 3.1'],
  ['google', 'video', 'veo-3.1-fast-generate-preview', 'Veo 3.1 Fast'],
  ['volcengine', 'image', VOLCENGINE_SEEDREAM_5_PRO_MODEL, 'Seedream 5.0 Pro'],
  ['volcengine', 'image', VOLCENGINE_SEEDREAM_5_5_MODEL, 'Seedream 5.5'],
  ['volcengine', 'video', 'doubao-seedance-2-0-260128', 'Seedance 2.0'],
  ['volcengine', 'video', 'doubao-seedance-2-0-fast-260128', 'Seedance 2.0 Fast'],
  ['volcengine', 'video', 'doubao-seedance-1-5-pro-251215', 'Seedance 1.5 Pro'],
  ['volcengine', 'video', VOLCENGINE_SEEDANCE_2_5_MODEL, 'Seedance 2.5'],
  ['volcengine', 'video', VOLCENGINE_SEEDANCE_2_0_MINI_MODEL, 'Seedance 2.0 mini'],
  ['volcengine', 'video', VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL, 'Seedance 2.5 Flash'],
  ['openai', 'image', OPENAI_GPT_IMAGE_2_5_SUNBURST_MODEL, 'GPT Image 2.5 Sunburst'],
  ['openai', 'image', OPENAI_GPT_IMAGE_2_5_FLARE_MODEL, 'GPT Image 2.5 Flare'],
  ['openai', 'image', OPENAI_GPT_IMAGE_2_6_SUNBURST_MODEL, 'GPT Image 2.6 Sunburst'],
  ['openai', 'image', OPENAI_GPT_IMAGE_2_6_FLARE_MODEL, 'GPT Image 2.6 Flare'],
].map(([provider, capability, modelId, label]) => ({ provider, capability, modelId, label, origin: 'builtin' })) as SystemModelOption[]
