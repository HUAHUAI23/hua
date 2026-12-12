import { z } from 'zod'
import { StylePromptProfileSchema } from '@mina/contracts/modules/agent/style-profile'

import { jsonProtocolParser } from '../../../core/runtime/json-protocol'

const referenceNotes = z.array(z.string().trim().min(1).max(500)).max(12)
const summary = z.string().trim().min(1).max(2_000)

/** The style.bind output protocol for a first bind: one style profile, both mediums. */
export const StyleBindResultSchema = z.object({
  summary,
  image: StylePromptProfileSchema,
  video: StylePromptProfileSchema,
  referenceNotes: referenceNotes.default([]),
})

/**
 * One medium in a revision. Each field is independently omitted to keep
 * the bound value or set to overwrite it; `null` clears a negative
 * prompt, which omission can never mean. An empty medium object is
 * rejected so a misspelled field is repaired instead of read as
 * "change nothing here".
 */
const StylePromptProfilePatchSchema = z.object({
  prompt: StylePromptProfileSchema.shape.prompt.optional(),
  negativePrompt: z.string().trim().min(1).max(2_000).nullable().optional(),
}).refine(
  (medium) => medium.prompt !== undefined || medium.negativePrompt !== undefined,
  { message: 'Set prompt or negativePrompt, or omit the medium entirely.' },
)

/**
 * The style.bind output protocol for a revision: only the fields this
 * run overwrites. Everything omitted survives untouched, so a model
 * that forgets a field cannot erase it and a long conversation cannot
 * erode the parts nobody asked to change.
 */
export const StyleBindPatchSchema = z.object({
  summary: summary.optional(),
  image: StylePromptProfilePatchSchema.optional(),
  video: StylePromptProfilePatchSchema.optional(),
  referenceNotes: referenceNotes.optional(),
})

export type StyleBindPatch = z.infer<typeof StyleBindPatchSchema>
export type StyleBindResult = z.infer<typeof StyleBindResultSchema>

export const parseStyleBindResult = jsonProtocolParser(StyleBindResultSchema)
export const parseStyleBindPatch = jsonProtocolParser(StyleBindPatchSchema)
