/**
 * The callers of every API format. A relay that copies a vendor's format needs nothing here: its
 * upstream entry points at that format. A relay that deviates registers callers of its own format,
 * reusing the vendor's for the models it sends the same way.
 */
import {
  OPENAI_GPT_IMAGE_2_5_FLARE_MODEL,
  OPENAI_GPT_IMAGE_2_5_SUNBURST_MODEL,
  OPENAI_GPT_IMAGE_2_6_FLARE_MODEL,
  OPENAI_GPT_IMAGE_2_6_SUNBURST_MODEL,
} from '@mina/contracts/modules/tasks/image-model-params'
import {
  VOLCENGINE_SEEDANCE_2_0_MINI_MODEL,
  VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL,
  VOLCENGINE_SEEDANCE_2_5_MODEL,
} from '@mina/contracts/modules/tasks/video-model-params'

import type { CallerRegistry } from './caller-registry'
import { DevImageCaller } from './dev/image.caller'
import { DevVideoCaller } from './dev/video.caller'
import { GenAiGeminiImageCaller } from './google-genai/gemini.caller'
import { GenAiVeoCaller } from './google-genai/veo.caller'
import { MoguGptImageCaller } from './mogu-openai/gpt-image.caller'
import { MoguGptImage26Caller } from './mogu-openai/gpt-image-26.caller'
import { MoguSeedanceCaller } from './mogu-volcengine/seedance.caller'
import { OpenAiGptImageCaller } from './openai-images/gpt-image.caller'
import { OpenAiGptImage26Caller } from './openai-images/gpt-image-26.caller'
import { ArkSeedanceCaller } from './volcengine-ark/seedance.caller'
import { ArkSeedance25Caller } from './volcengine-ark/seedance-25.caller'
import { ArkSeedreamProCaller } from './volcengine-ark/seedream-pro.caller'
import { ArkSeedream55Caller } from './volcengine-ark/seedream-55.caller'

export const registerModelCallers = (registry: CallerRegistry): CallerRegistry => {
  registry.register(new DevImageCaller())
  registry.register(new DevVideoCaller())
  // google-genai
  registry.register(new GenAiGeminiImageCaller('gemini-3.1-flash-image-preview'))
  registry.register(new GenAiGeminiImageCaller('gemini-3-pro-image-preview'))
  registry.register(new GenAiVeoCaller('veo-3.1-generate-preview'))
  registry.register(new GenAiVeoCaller('veo-3.1-fast-generate-preview'))
  // volcengine-ark
  registry.register(new ArkSeedreamProCaller())
  registry.register(new ArkSeedream55Caller())
  registry.register(new ArkSeedanceCaller('doubao-seedance-2-0-260128'))
  registry.register(new ArkSeedanceCaller('doubao-seedance-2-0-fast-260128'))
  registry.register(new ArkSeedanceCaller('doubao-seedance-1-5-pro-251215'))
  registry.register(new ArkSeedance25Caller())
  registry.register(new ArkSeedanceCaller(VOLCENGINE_SEEDANCE_2_0_MINI_MODEL))
  registry.register(new ArkSeedance25Caller(VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL))
  // openai-images
  registry.register(new OpenAiGptImageCaller(OPENAI_GPT_IMAGE_2_5_SUNBURST_MODEL))
  registry.register(new OpenAiGptImageCaller(OPENAI_GPT_IMAGE_2_5_FLARE_MODEL))
  registry.register(new OpenAiGptImage26Caller(OPENAI_GPT_IMAGE_2_6_SUNBURST_MODEL))
  registry.register(new OpenAiGptImage26Caller(OPENAI_GPT_IMAGE_2_6_FLARE_MODEL))
  // mogu-openai: 蘑菇云's GPT Image
  registry.register(new MoguGptImageCaller(OPENAI_GPT_IMAGE_2_5_FLARE_MODEL))
  registry.register(new MoguGptImageCaller(OPENAI_GPT_IMAGE_2_5_SUNBURST_MODEL))
  registry.register(new MoguGptImage26Caller(OPENAI_GPT_IMAGE_2_6_FLARE_MODEL))
  registry.register(new MoguGptImage26Caller(OPENAI_GPT_IMAGE_2_6_SUNBURST_MODEL))
  // mogu-volcengine: Seedream as Ark sends it, Seedance through 蘑菇云's own video task API
  registry.register(new ArkSeedreamProCaller(), 'mogu-volcengine')
  registry.register(new MoguSeedanceCaller('doubao-seedance-2-0-260128'))
  registry.register(new MoguSeedanceCaller('doubao-seedance-2-0-fast-260128'))
  registry.register(new MoguSeedanceCaller(VOLCENGINE_SEEDANCE_2_5_MODEL))
  registry.register(new MoguSeedanceCaller(VOLCENGINE_SEEDANCE_2_0_MINI_MODEL))
  registry.register(new MoguSeedanceCaller(VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL))
  return registry
}
