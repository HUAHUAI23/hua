/** 持久化媒体输入共用的可选字段处理。 */

import type { GenerationTaskDraftSchema, MediaInput } from '@hua/generation'
import type { z } from 'zod'

/**
 * Normalize one validated media input by omitting empty optional properties.
 * @param input - Parsed media input entry.
 * @returns Clean {@link MediaInput} copy safe for persistence and caller replay.
 */
export function normalizeMediaInput(input: z.output<typeof GenerationTaskDraftSchema>['media'][number]): MediaInput {
  const { role, metadata, ...base } = input
  const cleanMetadata = metadata === undefined ? undefined : {
    ...(metadata.mimeType === undefined ? {} : { mimeType: metadata.mimeType }),
    ...(metadata.hasAlpha === undefined ? {} : { hasAlpha: metadata.hasAlpha }),
    ...(metadata.durationSeconds === undefined ? {} : { durationSeconds: metadata.durationSeconds }),
  }
  return {
    ...base,
    ...(role === undefined ? {} : { role }),
    ...(cleanMetadata === undefined || Object.keys(cleanMetadata).length === 0 ? {} : { metadata: cleanMetadata }),
  }
}
