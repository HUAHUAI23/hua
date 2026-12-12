import { HttpError } from '../../lib/http/http-error'

export const importNotFound = () => new HttpError(404, 'MEMBERSHIP_IMPORT_NOT_FOUND', { fallbackMessage: 'Membership grant batch was not found.', messageKey: 'api_error_membership_import_not_found' })
export const importTierNotFound = () => new HttpError(404, 'MEMBERSHIP_TIER_NOT_FOUND', { fallbackMessage: 'Membership tier was not found.', messageKey: 'api_error_membership_tier_not_found' })
