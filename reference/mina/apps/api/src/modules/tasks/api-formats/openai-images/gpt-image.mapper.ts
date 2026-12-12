import type { NodeExecutionOutput, NodeOutputResource } from '@mina/contracts/modules/tasks'
import type { OpenAiImageParams } from '@mina/contracts/modules/tasks/image-model-params'

import type { OpenAiGeneratedImage, OpenAiImagesResponse } from './client'

export interface OpenAiImageRequestInput {
  /** The upstream model id, after alias resolution. */
  model: string
  params: OpenAiImageParams
  prompt: string
}

/**
 * The fields both endpoints share, in OpenAI's names. Every option is sent explicitly so a relay
 * with different defaults still produces what the user picked, and `response_format` is never
 * sent: GPT Image always answers in base64 and rejects the legacy field.
 */
const sharedFields = ({ model, params, prompt }: OpenAiImageRequestInput) => ({
  model,
  prompt,
  n: params.count,
  size: params.size,
  quality: params.quality,
  background: params.background,
  output_format: params.outputFormat,
  moderation: params.moderation,
  ...(params.outputCompression !== undefined && params.outputFormat !== 'png'
    ? { output_compression: params.outputCompression }
    : {}),
})

export const buildOpenAiImageGenerationRequest = (input: OpenAiImageRequestInput) => sharedFields(input)

/** The same options as multipart text fields; the images are attached by the client. */
export const buildOpenAiImageEditFields = (input: OpenAiImageRequestInput): Record<string, string> & { model: string; n: string } => {
  const fields = sharedFields(input)
  return {
    ...Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, String(value)])),
    model: fields.model,
    n: String(fields.n),
  }
}

const outputMimeType = (format: string | undefined): string =>
  format === 'jpeg' ? 'image/jpeg' : format === 'webp' ? 'image/webp' : 'image/png'

/** An entry carries base64 from OpenAI itself, or a hosted URL from some relays. */
export const openAiGeneratedImageUrl = (image: OpenAiGeneratedImage, mimeType: string): string | undefined => {
  if (image.b64_json?.trim()) return `data:${mimeType};base64,${image.b64_json}`
  return image.url?.trim() ? image.url : undefined
}

export const openAiImageOutputFromResponse = (
  taskId: string,
  response: OpenAiImagesResponse,
  requestedFormat: OpenAiImageParams['outputFormat'],
): NodeExecutionOutput => {
  const outputFormat = response.output_format ?? requestedFormat
  const mimeType = outputMimeType(outputFormat)
  // Entries without content are dropped before numbering, so ids and indexes stay contiguous.
  const images = (response.data ?? []).flatMap((image) => {
    const url = openAiGeneratedImageUrl(image, mimeType)
    return url ? [{ image, url }] : []
  })
  const resources: NodeOutputResource[] = images.map(({ image, url }, index) => ({
    id: `${taskId}:image:${index}`,
    kind: 'image',
    role: 'generated_image',
    index,
    url,
    metadata: {
      mimeType,
      outputFormat,
      ...(response.size ? { size: response.size } : {}),
      ...(response.quality ? { quality: response.quality } : {}),
      ...(response.background ? { background: response.background } : {}),
      ...(image.revised_prompt ? { revisedPrompt: image.revised_prompt } : {}),
    },
  }))

  if (resources.length === 0) {
    throw new Error('OpenAI image generation returned no image output.')
  }

  return {
    resources,
    variables: {
      imageUrls: resources.map((resource) => resource.url),
    },
  }
}
