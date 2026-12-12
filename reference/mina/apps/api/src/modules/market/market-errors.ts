import { HttpError } from '../../lib/http/http-error'

/** User-facing market failures; each code has a catalog message in packages/i18n. */
export const marketErrors = {
  disabled: () => new HttpError(404, 'MARKET_DISABLED', { fallbackMessage: 'The creative market is not open right now.', messageKey: 'api_error_market_disabled' }),
  listingNotFound: () => new HttpError(404, 'MARKET_LISTING_NOT_FOUND', { fallbackMessage: 'This package is not available.', messageKey: 'api_error_market_listing_not_found' }),
  listingUnavailable: () => new HttpError(409, 'MARKET_LISTING_UNAVAILABLE', { fallbackMessage: 'This package is not on sale right now.', messageKey: 'api_error_market_listing_unavailable' }),
  priceChanged: (price: number) => new HttpError(409, 'MARKET_PRICE_CHANGED', { fallbackMessage: 'The price changed. Check the new price and try again.', messageKey: 'api_error_market_price_changed', params: { price } }),
  selfPurchase: () => new HttpError(409, 'MARKET_SELF_PURCHASE', { fallbackMessage: 'You cannot buy your own package.', messageKey: 'api_error_market_self_purchase' }),
  insufficientCredits: () => new HttpError(402, 'CREDITS_INSUFFICIENT', { fallbackMessage: 'Not enough credits. Top up and try again.', messageKey: 'api_error_credits_insufficient' }),
  notEligible: () => new HttpError(403, 'MARKET_NOT_ELIGIBLE', { fallbackMessage: 'Only members can list packages.', messageKey: 'api_error_market_not_eligible' }),
  priceOutOfRange: () => new HttpError(422, 'MARKET_PRICE_OUT_OF_RANGE', { fallbackMessage: 'Choose a price within the allowed range.', messageKey: 'api_error_market_price_out_of_range' }),
  versionPending: () => new HttpError(409, 'MARKET_VERSION_PENDING', { fallbackMessage: 'A version is already under review.', messageKey: 'api_error_market_version_pending' }),
  draftIncomplete: (field: string) => new HttpError(422, 'MARKET_DRAFT_INCOMPLETE', { fallbackMessage: 'Complete the listing before submitting.', messageKey: 'api_error_market_draft_incomplete', params: { field } }),
  sourceInvalid: () => new HttpError(422, 'MARKET_SOURCE_INVALID', { fallbackMessage: 'Choose one of your own packages with prompts to list.', messageKey: 'api_error_market_source_invalid' }),
  coverInvalid: () => new HttpError(422, 'MARKET_COVER_INVALID', { fallbackMessage: 'Choose a cover image for the package.', messageKey: 'api_error_market_cover_invalid' }),
  contentHidden: () => new HttpError(403, 'MARKET_CONTENT_HIDDEN', { fallbackMessage: 'The seller keeps these prompts private.', messageKey: 'api_error_market_content_hidden' }),
  trialExhausted: () => new HttpError(429, 'MARKET_TRIAL_EXHAUSTED', { fallbackMessage: 'You have used all trial turns for this package.', messageKey: 'api_error_market_trial_exhausted' }),
  trialOutOfScope: () => new HttpError(403, 'MARKET_TRIAL_OUT_OF_SCOPE', { fallbackMessage: 'This step is outside the package trial.', messageKey: 'api_error_market_trial_out_of_scope' }),
  trialUnavailable: () => new HttpError(409, 'MARKET_TRIAL_UNAVAILABLE', { fallbackMessage: 'This package cannot be tried right now.', messageKey: 'api_error_market_trial_unavailable' }),
  reviewNotAllowed: () => new HttpError(403, 'MARKET_REVIEW_NOT_ALLOWED', { fallbackMessage: 'Only buyers can review this package.', messageKey: 'api_error_market_review_not_allowed' }),
  reportLimited: () => new HttpError(429, 'MARKET_REPORT_LIMITED', { fallbackMessage: 'You have sent many reports today. Try again tomorrow.', messageKey: 'api_error_market_report_limited' }),
  reportDuplicate: () => new HttpError(409, 'MARKET_REPORT_DUPLICATE', { fallbackMessage: 'You already reported this.', messageKey: 'api_error_market_report_duplicate' }),
  stateConflict: () => new HttpError(409, 'MARKET_STATE_CONFLICT', { fallbackMessage: 'This package changed meanwhile. Reload and try again.', messageKey: 'api_error_market_state_conflict' }),
  notFound: (what: 'tag' | 'purchase' | 'report' | 'review' | 'version') => new HttpError(404, 'MARKET_NOT_FOUND', { fallbackMessage: `Market ${what} not found.`, messageKey: 'api_error_market_not_found' }),
  rangeTooLong: () => new HttpError(422, 'MARKET_RANGE_TOO_LONG', { fallbackMessage: 'Choose a range of 90 days or less.', messageKey: 'api_error_market_range_too_long' }),
  shellReadOnly: () => new HttpError(403, 'MARKET_SHELL_READ_ONLY', { fallbackMessage: 'Purchased packages cannot be edited. Copy it to your own package to change it.', messageKey: 'api_error_market_shell_read_only' }),
}
