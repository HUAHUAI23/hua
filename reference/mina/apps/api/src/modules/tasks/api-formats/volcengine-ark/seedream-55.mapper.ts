/** Seedream 5.5 request and response mapping, including 100-image layer output and OCR metadata. */
import { z } from 'zod'
import type { NodeExecutionOutput } from '@mina/contracts/modules/tasks'
import type { VolcengineSeedream55Params } from '@mina/contracts/modules/tasks/image-model-params'
import { volcengineGeneratedImageUrl, volcengineSeedreamOutputFromImages } from './seedream.mapper'

export const buildVolcengineSeedream55Request = (
  model: string,
  prompt: string,
  params: VolcengineSeedream55Params,
  images: string[],
): Record<string, unknown> => ({
  model,
  ...(prompt.trim() ? { prompt } : {}),
  ...(images.length ? { image: images.length === 1 ? images[0] : images } : {}),
  size: params.size,
  output_format: params.background === 'transparent' ? 'png' : params.outputFormat,
  response_format: 'url',
  watermark: params.watermark,
  ...(params.layerDecomposition ? {
    layer_decomposition: true,
    layer_decomposition_options: {
      max_images: params.maxImages,
      text_recognition: params.textRecognition,
    },
  } : {
    background: params.background,
    optimize_prompt_options: { mode: params.optimizePromptMode },
  }),
})

const box = z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()])
const boundingBoxSchema = z.object({ absolute: box, normalized: box })
const textStyleSchema = z.object({
  bold: z.boolean(),
  italic: z.boolean(),
  underline: z.boolean(),
  strikethrough: z.boolean(),
  shadow: z.boolean(),
  translucent: z.boolean(),
}).and(z.union([
  z.object({ similarFontFamily: z.string(), foregroundColor: z.string() }),
  z.object({ similar_font_family: z.string(), foreground_color: z.string() }).transform((style) => ({
    similarFontFamily: style.similar_font_family,
    foregroundColor: style.foreground_color,
  })),
]))
const textRecognitionSchema = z.object({
  text: z.string(),
  lines: z.array(z.object({
    bounding_box: boundingBoxSchema,
    runs: z.array(z.object({ text: z.string(), style: textStyleSchema })),
  })),
})
const imageSchema = z.object({
  url: z.string().trim().optional(),
  b64_json: z.string().trim().optional(),
  error: z.unknown().optional(),
  size: z.string().optional(),
  output_format: z.enum(['png', 'jpeg']).optional(),
  z_index: z.number().int().min(0).max(99).optional(),
  bounding_box: boundingBoxSchema.optional(),
  name: z.string().optional(),
  description: z.string().optional(),
  revised_prompt: z.string().optional(),
  text_recognition: z.unknown().optional(),
}).refine((image) => image.error == null && Boolean(volcengineGeneratedImageUrl(image)), 'Image response is missing its content or contains an error.')

export const validateSeedream55Output = (data: unknown, layers: boolean) => {
  const images = z.array(imageSchema).min(1).max(layers ? 100 : 1).parse(data)
  if (layers) {
    const indices = images.map((image) => image.z_index)
    if (!indices.includes(0) || indices.some((index) => index === undefined) || new Set(indices).size !== images.length
      || images.some((image) => image.z_index !== 0 && !image.bounding_box)) {
      throw new Error('Seedream 5.5 layer output requires a base image, unique z_index values, and layer bounding boxes.')
    }
    images.sort((left, right) => (left.z_index ?? 0) - (right.z_index ?? 0))
  }
  return images
}

const validTextRecognition = (value: unknown) => {
  const parsed = textRecognitionSchema.safeParse(value)
  if (!parsed.success) return undefined
  return {
    text: parsed.data.text,
    lines: parsed.data.lines.map((line) => ({
      boundingBox: line.bounding_box,
      runs: line.runs,
    })),
  }
}

export const volcengineSeedream55OutputFromImages = (
  taskId: string,
  images: ReturnType<typeof validateSeedream55Output>,
  params: VolcengineSeedream55Params,
): NodeExecutionOutput => {
  const output = volcengineSeedreamOutputFromImages(taskId, images.map(({ error: _error, ...image }) => ({
    ...image,
    output_format: params.layerDecomposition && image.z_index !== 0 ? 'png' : (image.output_format ?? params.outputFormat),
  })))
  output.resources = output.resources.map((resource) => {
    const textRecognition = validTextRecognition(images[resource.index]?.text_recognition)
    return textRecognition ? { ...resource, metadata: { ...resource.metadata, textRecognition } } : resource
  })
  return output
}
