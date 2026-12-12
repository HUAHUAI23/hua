import { reviewUsesConnectionKey, type MediaReviewAvailability, type MediaReviewBindingStatus, type MediaReviewErrorCode, type MediaReviewFailureDetail } from '@mina/contracts/modules/media-review'
import type { AiUpstream } from '@mina/contracts/schemas/ai-upstreams'

import { upstreamTitle } from '../../../components/settings/ai-upstreams'
import type { WebMessages } from '../../../lib/i18n-messages'

/**
 * What went wrong with a connection's review, in words that say what to fix. A review made with the
 * connection's own key (蘑菇云) is about that key and that service, never Volcengine's Access Keys.
 */
export const mediaReviewErrorText = (code: MediaReviewErrorCode | undefined, m: WebMessages, upstream?: AiUpstream): string => {
  if (reviewUsesConnectionKey(upstream)) {
    const name = upstreamTitle(upstream!, m)
    switch (code) {
      case 'auth_failed': return m.media_review_error_keyed_auth_failed({ name })
      case 'permission_denied': return m.media_review_error_keyed_permission_denied({ name })
      case 'space_unavailable': return m.media_review_error_keyed_space_unavailable({ name })
      case 'rejected': return m.media_review_error_keyed_rejected({ name })
      case 'source_unreachable': return m.media_review_error_keyed_source_unreachable({ name })
      default: return m.media_review_error_keyed_transient({ name })
    }
  }
  switch (code) {
    case 'auth_failed': return m.media_review_error_auth_failed()
    case 'permission_denied': return m.media_review_error_permission_denied()
    case 'space_unavailable': return m.media_review_error_space_unavailable()
    case 'rejected': return m.media_review_error_rejected()
    case 'source_unreachable': return m.media_review_error_source_unreachable()
    default: return m.media_review_error_transient()
  }
}

/** The upstream's own answer behind an unusable binding, one fact per line, for a tooltip. */
export const mediaReviewFailureDetailLines = (detail: MediaReviewFailureDetail | undefined, m: WebMessages, locale: string): string[] => {
  if (!detail) return []
  const answer = [detail.httpStatus !== undefined ? String(detail.httpStatus) : undefined, detail.upstreamCode].filter(Boolean).join(' ')
  return [
    ...(detail.action ? [m.media_review_detail_action({ action: detail.action })] : []),
    ...(answer ? [m.media_review_detail_answer({ answer })] : []),
    ...(detail.message ? [detail.message] : []),
    ...(detail.requestId ? [m.media_review_detail_request_id({ id: detail.requestId })] : []),
    m.media_review_detail_at({ at: new Date(detail.at).toLocaleString(locale) }),
  ]
}

export const mediaReviewStatusText = (status: MediaReviewBindingStatus | undefined, m: WebMessages): string => {
  switch (status) {
    case 'ready': return m.media_review_status_ready()
    case 'checking': return m.media_review_status_checking()
    case 'unavailable': return m.media_review_status_unavailable()
    default: return m.media_review_status_off()
  }
}

/** Why real-person mode cannot be turned on, or that it can and where. */
export const realPersonAvailabilityText = (availability: MediaReviewAvailability, m: WebMessages): string => {
  if (availability.available) return availability.source === 'platform' ? m.real_person_ready_platform() : m.real_person_ready_account()
  if (availability.reason === 'unsupported') return m.real_person_unavailable_unsupported()
  if (availability.reason === 'unavailable') return m.real_person_unavailable_broken({ reason: mediaReviewErrorText(availability.errorCode, m, availability.errorUpstream) })
  return m.real_person_unavailable_not_configured()
}
