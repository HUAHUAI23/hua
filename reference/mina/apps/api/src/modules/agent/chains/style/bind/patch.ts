import type { StylePromptProfile } from '@mina/contracts/modules/agent/style-profile'

import type { StyleField } from '../../../compiler/compile-text'
import type { StyleBindPatch } from './schema'

/** The mutable content of a style profile: everything a bind run writes. */
export interface StyleProfileFields {
  image: StylePromptProfile
  referenceNotes: string[]
  summary: string
  video: StylePromptProfile
}

export interface AppliedStylePatch {
  /** Fields this run overwrote, in style card order. */
  changed: StyleField[]
  profile: StyleProfileFields
}

const sameNotes = (left: string[], right: string[]): boolean =>
  left.length === right.length && left.every((note, index) => note === right[index])

const mediumProfile = (
  prompt: string,
  negativePrompt: string | undefined,
): StylePromptProfile => ({
  prompt,
  ...(negativePrompt ? { negativePrompt } : {}),
})

const applyMedium = (
  current: StylePromptProfile,
  patch: StyleBindPatch['image'],
  medium: 'image' | 'video',
  changed: StyleField[],
): StylePromptProfile => {
  if (!patch) {
    return current
  }
  const prompt = patch.prompt ?? current.prompt
  if (prompt !== current.prompt) {
    changed.push(`${medium}.prompt`)
  }
  // An absent key is "not mentioned"; an explicit null is "clear it".
  const negativePrompt = patch.negativePrompt === undefined
    ? current.negativePrompt
    : patch.negativePrompt ?? undefined
  if (negativePrompt !== current.negativePrompt) {
    changed.push(`${medium}.negativePrompt`)
  }
  return mediumProfile(prompt, negativePrompt)
}

/** Every field a first bind wrote, so the card and the report agree. */
const firstBind = (patch: StyleBindPatch): AppliedStylePatch | undefined => {
  const imagePrompt = patch.image?.prompt
  const videoPrompt = patch.video?.prompt
  if (!patch.summary || !imagePrompt || !videoPrompt) {
    return undefined
  }
  const imageNegative = patch.image?.negativePrompt ?? undefined
  const videoNegative = patch.video?.negativePrompt ?? undefined
  const notes = patch.referenceNotes ?? []
  return {
    changed: [
      'summary',
      'image.prompt',
      ...(imageNegative ? ['image.negativePrompt' as const] : []),
      'video.prompt',
      ...(videoNegative ? ['video.negativePrompt' as const] : []),
      ...(notes.length > 0 ? ['referenceNotes' as const] : []),
    ],
    profile: {
      image: mediumProfile(imagePrompt, imageNegative),
      referenceNotes: notes,
      summary: patch.summary,
      video: mediumProfile(videoPrompt, videoNegative),
    },
  }
}

/**
 * Field-level overwrite: a run rewrites exactly the fields its patch
 * names and leaves the rest of the bound profile byte-for-byte, so
 * conversation context can steer a revision without a forgetful turn
 * eroding fields nobody asked to change. `undefined` means the patch
 * did not amount to a whole profile and there was none to revise.
 */
export const applyStyleBindPatch = (
  current: StyleProfileFields | undefined,
  patch: StyleBindPatch,
): AppliedStylePatch | undefined => {
  if (!current) {
    return firstBind(patch)
  }
  const changed: StyleField[] = []
  const summary = patch.summary ?? current.summary
  if (summary !== current.summary) {
    changed.push('summary')
  }
  const image = applyMedium(current.image, patch.image, 'image', changed)
  const video = applyMedium(current.video, patch.video, 'video', changed)
  // Notes are a list, not a field per note: a patch that mentions them
  // replaces the list, and omitting them keeps it.
  const referenceNotes = patch.referenceNotes ?? current.referenceNotes
  if (!sameNotes(referenceNotes, current.referenceNotes)) {
    changed.push('referenceNotes')
  }
  return { changed, profile: { image, referenceNotes, summary, video } }
}
