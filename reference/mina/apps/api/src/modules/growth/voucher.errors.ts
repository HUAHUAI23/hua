import { HttpError } from '../../lib/http/http-error'
import type { ApiErrorMessageKey } from '@mina/i18n'

const error = (status: 400 | 404 | 409 | 503, code: string, key: ApiErrorMessageKey, message: string) =>
  new HttpError(status, code, { fallbackMessage: message, messageKey: key })

export const voucherErrors = {
  notFound: () => error(404, 'VOUCHER_NOT_FOUND', 'api_error_voucher_not_found', 'This voucher code was not found.'),
  batchNotFound: () => error(404, 'VOUCHER_BATCH_NOT_FOUND', 'api_error_voucher_batch_not_found', 'Voucher batch not found.'),
  conflict: () => error(409, 'VOUCHER_CONFLICT', 'api_error_voucher_conflict', 'This submission key belongs to a different voucher batch.'),
  codesUnavailable: () => error(503, 'VOUCHER_CODES_UNAVAILABLE', 'api_error_voucher_codes_unavailable', 'Secure code recovery is not configured on this server.'),
  codesExpired: () => error(409, 'VOUCHER_CODES_EXPIRED', 'api_error_voucher_codes_expired', 'The original codes are no longer recoverable. Create a new batch.'),
  expired: () => error(409, 'VOUCHER_EXPIRED', 'api_error_voucher_expired', 'This voucher has expired.'),
  revoked: () => error(409, 'VOUCHER_REVOKED', 'api_error_voucher_revoked', 'This voucher is no longer active.'),
  redeemed: () => error(409, 'VOUCHER_REDEEMED', 'api_error_voucher_redeemed', 'This voucher has already been redeemed.'),
  membershipPermanent: () => error(409, 'VOUCHER_MEMBERSHIP_PERMANENT', 'api_error_voucher_membership_permanent', 'A time-limited membership voucher cannot be applied to a permanent membership.'),
  tierUnavailable: () => error(409, 'VOUCHER_TIER_UNAVAILABLE', 'api_error_voucher_tier_unavailable', 'The membership tier for this voucher is no longer available.'),
  accountUnavailable: () => error(409, 'VOUCHER_ACCOUNT_UNAVAILABLE', 'api_error_voucher_account_unavailable', 'This account is not available for voucher redemption.'),
  creditBalanceLimit: () => error(409, 'VOUCHER_CREDIT_BALANCE_LIMIT', 'api_error_voucher_credit_balance_limit', 'The credit balance limit would be exceeded. The voucher has not been used.'),
}
