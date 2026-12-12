/** 构造 Pro 专属参数，并验证图层响应的可还原信息。 */
import { z } from 'zod'
import type { VolcengineSeedreamProParams } from '@mina/contracts/modules/tasks/image-model-params'
import type { VolcengineGeneratedImage } from './seedream.mapper'

export const buildVolcengineSeedreamProRequest = (
  model: string,
  prompt: string,
  params: VolcengineSeedreamProParams,
  images: string[],
): Record<string, unknown> => ({
  model,
  ...(prompt.trim() ? { prompt } : {}),
  ...(images.length ? { image: images.length === 1 ? images[0] : images } : {}),
  size: params.size,
  response_format: 'url',
  optimize_prompt_options: { mode: params.optimizePromptMode },
  ...(params.layerDecomposition ? { layer_decomposition: true } : {}),
  ...(params.background === 'transparent' ? { background: 'transparent', output_format: 'png' } : {}),
  ...(params.outputFormat ? { output_format: params.outputFormat } : {}),
  watermark: params.watermark ?? false,
})

const box = z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()])
const imageSchema = z.object({
  url: z.string().min(1).optional(),
  b64_json: z.string().min(1).optional(),
  size: z.string().optional(),
  output_format: z.enum(['png', 'jpeg']).optional(),
  z_index: z.number().int().min(0).max(16).optional(),
  bounding_box: z.object({ absolute: box, normalized: box }).optional(),
  name: z.string().optional(),
  description: z.string().optional(),
  revised_prompt: z.string().optional(),
}).refine((image) => Boolean(image.url || image.b64_json), 'Image response is missing its content.')

export const validateSeedreamProOutput = (data: unknown, layers: boolean): VolcengineGeneratedImage[] => {
  const images = z.array(imageSchema).min(1).max(layers ? 17 : 1).parse(data)
  if (layers) {
    const indices = images.map((image) => image.z_index)
    if (!indices.includes(0) || indices.some((index) => index === undefined) || new Set(indices).size !== images.length
      || images.some((image) => image.z_index !== 0 && !image.bounding_box)) {
      throw new Error('Seedream Pro layer output requires a base image, unique z_index values, and layer bounding boxes.')
    }
    images.sort((left, right) => left.z_index! - right.z_index!)
  }
  return images
}
