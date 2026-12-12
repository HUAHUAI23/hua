import type { StyleDocumentLabels } from '../../domain/style-document'
import type { useMessages } from '../../../../app/i18n-provider'

export const styleFieldLabels = (m: ReturnType<typeof useMessages>): StyleDocumentLabels => ({
  summary: m.series_studio_style_output_title(),
  imagePrompt: m.studio_style_image_heading(),
  imageNegative: m.studio_style_image_exclusions(),
  videoPrompt: m.studio_style_video_heading(),
  videoNegative: m.studio_style_motion_exclusions(),
  referenceNotes: m.series_studio_style_reference_notes(),
})
