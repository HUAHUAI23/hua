import type { GptImage26Params } from '@mina/contracts/modules/tasks/image-model-params'

import { buildOpenAiImageGenerationRequest } from './gpt-image.mapper'

export interface OpenAiGptImage26RequestInput {
  model: string
  params: GptImage26Params
  prompt: string
}

/** Raster parameters share the existing Images API contract; only complexity is new. */
export const buildOpenAiGptImage26GenerationRequest = (input: OpenAiGptImage26RequestInput) => ({
  ...buildOpenAiImageGenerationRequest(input),
  complexity: input.params.complexity,
})

export const buildOpenAiGptImage26EditFields = (
  input: OpenAiGptImage26RequestInput,
): Record<string, string> & { model: string; n: string } => {
  const fields = buildOpenAiGptImage26GenerationRequest(input)
  return {
    ...Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, String(value)])),
    model: fields.model,
    n: String(fields.n),
  }
}
