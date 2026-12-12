import type { NodeExecutionOutput, NodeOutputResource } from '@mina/contracts/modules/tasks'

export interface VolcengineGeneratedImage {
  bounding_box?: { absolute: number[]; normalized: number[] } | undefined
  description?: string | undefined
  error?: { code?: string | undefined; message?: string | undefined } | undefined
  name?: string | undefined
  size?: string | undefined
  z_index?: number | undefined
  b64_json?: string | undefined
  index?: number | undefined
  output_format?: 'png' | 'jpeg' | undefined
  revised_prompt?: string | undefined
  url?: string | undefined
}

/**
 * A `data` entry carries either content or its own error: partial failures inside one response are
 * reported per image. Without this an errored entry became an empty base64 data URL, which the
 * output finalizer happily stored as a zero-byte image.
 */
export const volcengineGeneratedImageUrl = (image: Pick<VolcengineGeneratedImage, 'url' | 'b64_json' | 'output_format'>): string | undefined => {
  if (image.url?.trim()) return image.url
  return image.b64_json?.trim() ? `data:image/${image.output_format ?? 'png'};base64,${image.b64_json}` : undefined
}

export const volcengineGeneratedImageError = (images: readonly VolcengineGeneratedImage[]): string | undefined =>
  images.find((image) => image.error?.message?.trim())?.error?.message?.trim()

/**
 * Seedream reviews each image on its own and answers 200 with the refusal in its place
 * (`OutputImageSensitiveContentDetected`), so the code is the reason a request made nothing. Only
 * an identifier is kept: it is safe to store even for a personal key.
 */
export const volcengineGeneratedImageCode = (images: unknown): string | undefined => {
  if (!Array.isArray(images)) return undefined
  for (const image of images) {
    const code: unknown = image?.error?.code
    if (typeof code === 'string' && /^[A-Za-z][\w.-]{0,79}$/.test(code.trim())) return code.trim()
  }
}

export const volcengineSeedreamOutputFromImages = (
  taskId: string,
  images: VolcengineGeneratedImage[],
): NodeExecutionOutput => {
  const resources: NodeOutputResource[] = images.flatMap((image, index) => {
    const url = volcengineGeneratedImageUrl(image)
    if (!url) {
      return []
    }
    return [{
      id: `${taskId}:image:${index}`,
      kind: 'image' as const,
      role: 'generated_image' as const,
      index,
      url,
      metadata: {
        ...(image.z_index !== undefined ? { zIndex: image.z_index } : {}),
        ...(image.bounding_box ? { boundingBox: image.bounding_box } : {}),
        ...(image.name ? { name: image.name } : {}),
        ...(image.description ? { description: image.description } : {}),
        ...(image.size ? { size: image.size } : {}),
        ...(image.output_format ? { outputFormat: image.output_format } : {}),
        ...(image.revised_prompt ? { revisedPrompt: image.revised_prompt } : {}),
      },
    }]
  })

  if (resources.length === 0) {
    throw new Error('Volcengine Seedream returned no image output.')
  }

  return {
    resources,
    variables: {
      imageUrls: resources.map((resource) => resource.url),
    },
  }
}
