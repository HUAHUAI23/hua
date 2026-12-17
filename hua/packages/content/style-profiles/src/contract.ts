/** Host service for scoped creative style profiles. */
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { uuidv7, type CanvasId, type ProjectId } from '@hua/ids'
import { z } from 'zod'

/** Stable identity of a persisted style profile. */
export type StyleProfileId = Branded<'HuaStyleProfileId'>

/** Project or standalone canvas owning a style profile. */
export type StyleProfileScope =
  | { readonly kind: 'project'; readonly id: ProjectId }
  | { readonly kind: 'canvas'; readonly id: CanvasId }

/** Prompt fragments used for one generation medium. */
export interface StylePromptProfile {
  readonly prompt: string
  readonly negativePrompt?: string
}

/** Fields accepted when creating or updating a profile. */
export interface StyleProfileInput {
  readonly summary: string
  readonly image: StylePromptProfile
  readonly video: StylePromptProfile
  readonly referenceNotes?: readonly string[]
  readonly sourceText?: string
}

/** Persisted profile with its local optimistic-concurrency revision. */
export interface StyleProfile extends StyleProfileInput {
  readonly id: StyleProfileId
  readonly scope: StyleProfileScope
  readonly rev: number
  readonly createdAt: number
  readonly updatedAt: number
}

/** Zod parser used at the durable JSON boundary. */
export const StyleProfileInputSchema = z.object({
  summary: z.string().trim().min(1).max(2_000),
  image: z.object({
    prompt: z.string().trim().min(1).max(4_000),
    negativePrompt: z.string().trim().min(1).max(2_000).optional(),
  }),
  video: z.object({
    prompt: z.string().trim().min(1).max(4_000),
    negativePrompt: z.string().trim().min(1).max(2_000).optional(),
  }),
  referenceNotes: z.array(z.string().trim().min(1).max(500)).max(12).default([]),
  sourceText: z.string().max(20_000).optional(),
})

/** Parse durable or caller input while omitting undefined optional fields. */
export function parseStyleProfileInput(value: unknown): StyleProfileInput {
  const parsed = StyleProfileInputSchema.parse(value)
  return {
    summary: parsed.summary,
    image: {
      prompt: parsed.image.prompt,
      ...(parsed.image.negativePrompt === undefined ? {} : { negativePrompt: parsed.image.negativePrompt }),
    },
    video: {
      prompt: parsed.video.prompt,
      ...(parsed.video.negativePrompt === undefined ? {} : { negativePrompt: parsed.video.negativePrompt }),
    },
    referenceNotes: parsed.referenceNotes,
    ...(parsed.sourceText === undefined ? {} : { sourceText: parsed.sourceText }),
  }
}

/** Stable failures raised by the style profile service. */
export const HUA_STYLE_PROFILE_ERROR_CODES = [
  'HUA_STYLE_PROFILE_INVALID_INPUT',
  'HUA_STYLE_PROFILE_REV_CONFLICT',
  'HUA_STYLE_PROFILE_STORAGE_FAILED',
] as const

/** Error discriminator used by callers to handle validation and conflicts. */
export type StyleProfileErrorCode = typeof HUA_STYLE_PROFILE_ERROR_CODES[number]

/** Error raised by style profile reads and writes. */
export class StyleProfileError extends HarnessError {
  override readonly code: StyleProfileErrorCode

  constructor(code: StyleProfileErrorCode, readonly currentRev?: number | null, options?: ErrorOptions) {
    super(code, code, options)
    this.name = 'StyleProfileError'
    this.code = code
  }
}

/** Host service shared by UI, chains and tests. */
export interface StyleProfiles {
  /**
   * @param scope - Project or standalone canvas scope.
   * @returns The active profile, or `undefined` when the scope has no profile.
   */
  read(scope: StyleProfileScope): StyleProfile | undefined
  /**
   * @param scope - Project or standalone canvas scope.
   * @param input - Validated profile fields to persist.
   * @param expectedRev - `null` for first creation, otherwise the current revision.
   * @returns The committed profile snapshot.
   */
  save(scope: StyleProfileScope, input: StyleProfileInput, expectedRev: number | null): StyleProfile
}

/** @returns A new UUIDv7 profile identity. */
export function newStyleProfileId(): StyleProfileId {
  return brandString<StyleProfileId>(uuidv7())
}
