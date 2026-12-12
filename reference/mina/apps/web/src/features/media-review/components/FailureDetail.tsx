import type { ReactNode } from 'react'
import type { MediaReviewBinding } from '@mina/contracts/modules/media-review'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'

import { useI18n } from '../../../app/i18n-provider'
import { mediaReviewFailureDetailLines } from '../domain/media-review-copy'

/** The upstream's own answer behind an unusable binding, on hover of its reason. */
export function FailureDetail({ binding, children }: { binding: MediaReviewBinding; children: ReactNode }) {
  const { messages: m, locale } = useI18n()
  const lines = mediaReviewFailureDetailLines(binding.errorDetail, m, locale)
  if (!lines.length) return <>{children}</>
  return <HoverTooltip label={<span className="grid gap-0.5 break-all">{lines.map((line, index) => <span key={index}>{line}</span>)}</span>}>{children}</HoverTooltip>
}
