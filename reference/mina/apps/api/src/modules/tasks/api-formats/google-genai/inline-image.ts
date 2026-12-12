import type { MediaInput } from '@mina/contracts/modules/tasks'

/** GenAI takes images inline; the media resolver has already turned stored images into data URLs. */
export const inlineImageData = (media: MediaInput, model: 'Gemini' | 'Veo'): { data: string; mimeType: string } => {
  if (!media.url.startsWith('data:')) {
    throw new Error(`Google ${model} image inputs must use data URLs in this implementation.`)
  }
  const match = /^data:([^;,]+);base64,(.+)$/.exec(media.url)
  if (!match?.[1] || !match[2]) {
    throw new Error(`Google ${model} image input data URL is invalid.`)
  }
  return { mimeType: match[1], data: match[2] }
}
