import type { StyleField, StyleSnapshot } from '@mina/contracts/modules/agent/style-profile'

export type StyleDraft = Record<StyleField, string>
export type StyleDocumentLabels = Record<StyleField, string>
export type StyleDocumentView = 'formatted' | 'combined'

/** The same fixed structure drives both editing views, copying and every version diff. */
export const styleDocumentFields: readonly StyleField[] = [
  'summary', 'imagePrompt', 'imageNegative', 'videoPrompt', 'videoNegative', 'referenceNotes',
]

export const draftFrom = (profile: StyleSnapshot): StyleDraft => ({
  summary: profile.summary,
  imagePrompt: profile.image.prompt,
  imageNegative: profile.image.negativePrompt ?? '',
  videoPrompt: profile.video.prompt,
  videoNegative: profile.video.negativePrompt ?? '',
  referenceNotes: profile.referenceNotes.join('\n'),
})

export const styleDocumentText = (draft: StyleDraft, labels: StyleDocumentLabels): string =>
  styleDocumentFields.map(field => `## ${labels[field]}\n\n${draft[field]}`).join('\n\n')
