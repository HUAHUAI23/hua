import type { MediaInput, TaskConfig } from '@mina/contracts/modules/tasks'

const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => [key, canonical(entry)])) : value

/** Provenance changes between runs; the actual prompt, parameters and ordered
 * media inputs must remain identical before a previous output can be reused. */
export function equivalentGenerationConfig(left: TaskConfig, right: TaskConfig): boolean {
  const media = (input: MediaInput | undefined) => input && ({ kind: input.kind, role: input.role,
    ...(input.mediaObjectId ? { mediaObjectId: input.mediaObjectId } : { url: input.url }), metadata: input.metadata })
  const normalize = (config: TaskConfig) => canonical({ ...config, media: {
    inputImages: config.media.inputImages.map(media), firstFrame: media(config.media.firstFrame), lastFrame: media(config.media.lastFrame),
    referenceImages: config.media.referenceImages.map(media), referenceAudios: config.media.referenceAudios.map(media),
    referenceVideos: config.media.referenceVideos.map(media),
  } })
  return JSON.stringify(normalize(left)) === JSON.stringify(normalize(right))
}
