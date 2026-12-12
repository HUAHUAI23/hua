import { DevImageSpec } from './dev/image.spec'
import { DevVideoSpec } from './dev/video.spec'
import { GoogleGeminiImageSpec } from './google/gemini.spec'
import { GoogleVeoSpec } from './google/veo.spec'
import { OpenAiGptImageSpec } from './openai/gpt-image.spec'
import { OpenAiGptImage26Spec } from './openai/gpt-image-26.spec'
import { VolcengineSeedreamProSpec } from './volcengine/seedream-pro.spec'
import { VolcengineSeedream55Spec } from './volcengine/seedream-55.spec'
import { VolcengineSeedanceSpec } from './volcengine/seedance.spec'
import { VolcengineSeedance25Spec } from './volcengine/seedance-25.spec'
import { VolcengineSeedance20MiniSpec } from './volcengine/seedance-20-mini.spec'
import { VolcengineSeedance25FlashSpec } from './volcengine/seedance-25-flash.spec'
import {
  OPENAI_GPT_IMAGE_2_5_FLARE_MODEL,
  OPENAI_GPT_IMAGE_2_5_SUNBURST_MODEL,
  OPENAI_GPT_IMAGE_2_6_FLARE_MODEL,
  OPENAI_GPT_IMAGE_2_6_SUNBURST_MODEL,
} from '@mina/contracts/modules/tasks/image-model-params'
import type { ModelRegistry } from './model-registry'

export const registerTaskModels = (registry: ModelRegistry): ModelRegistry => {
  registry.register(new DevImageSpec())
  registry.register(new DevVideoSpec())
  registry.register(new GoogleGeminiImageSpec('gemini-3.1-flash-image-preview'))
  registry.register(new GoogleGeminiImageSpec('gemini-3-pro-image-preview'))
  registry.register(new GoogleVeoSpec('veo-3.1-generate-preview'))
  registry.register(new GoogleVeoSpec('veo-3.1-fast-generate-preview'))
  registry.register(new VolcengineSeedreamProSpec())
  registry.register(new VolcengineSeedream55Spec())
  registry.register(new VolcengineSeedanceSpec('doubao-seedance-2-0-260128'))
  registry.register(new VolcengineSeedanceSpec('doubao-seedance-2-0-fast-260128'))
  registry.register(new VolcengineSeedanceSpec('doubao-seedance-1-5-pro-251215'))
  registry.register(new VolcengineSeedance25Spec())
  registry.register(new VolcengineSeedance20MiniSpec())
  registry.register(new VolcengineSeedance25FlashSpec())
  registry.register(new OpenAiGptImageSpec(OPENAI_GPT_IMAGE_2_5_SUNBURST_MODEL))
  registry.register(new OpenAiGptImageSpec(OPENAI_GPT_IMAGE_2_5_FLARE_MODEL))
  registry.register(new OpenAiGptImage26Spec(OPENAI_GPT_IMAGE_2_6_SUNBURST_MODEL))
  registry.register(new OpenAiGptImage26Spec(OPENAI_GPT_IMAGE_2_6_FLARE_MODEL))
  return registry
}
