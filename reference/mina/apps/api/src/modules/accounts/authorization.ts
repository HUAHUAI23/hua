import { HttpError } from '../../lib/http/http-error'
import type { AuthActor } from './auth-context'

export const assertAdmin = (actor: AuthActor): void => {
  if (actor.role !== 'admin') {
    throw new HttpError(403, 'ADMIN_REQUIRED', {
      fallbackMessage: 'Administrator privileges are required.',
      messageKey: 'api_error_admin_required',
    })
  }
}

/** Whether the actor runs operations: growth, the creative market and content. Administrators do too. */
export const canOperate = (actor: Pick<AuthActor, 'role'> | undefined): boolean => actor?.role === 'admin' || actor?.role === 'operator'

/**
 * Operations work — growth, the creative market, content — open to operators and administrators.
 * Everything else administrative stays behind {@link assertAdmin}.
 */
export const assertOperator = (actor: AuthActor): void => {
  if (!canOperate(actor)) {
    throw new HttpError(403, 'OPERATOR_REQUIRED', {
      fallbackMessage: 'Operator or administrator privileges are required.',
      messageKey: 'api_error_operator_required',
    })
  }
}

/**
 * Refuses an operation that would change how the owner signs in. A support
 * session is allowed to read and operate the account, but changing the password
 * or the bound phone from inside one would lock the real owner out of their own
 * account with no password ever having been proven.
 */
export const assertNotImpersonated = (actor: AuthActor): void => {
  if (actor.impersonatedByUserId) {
    throw new HttpError(403, 'ADMIN_IMPERSONATION_ACTION_FORBIDDEN', {
      fallbackMessage: 'Sign-in credentials cannot be changed from a support session.',
      messageKey: 'api_error_admin_impersonation_action_forbidden',
    })
  }
}

export const assertAccountMember = (actor: AuthActor, accountId: string): void => {
  if (actor.accountId !== accountId) {
    throw new HttpError(403, 'ACCOUNT_ACCESS_DENIED', {
      fallbackMessage: 'Account access is denied.',
      messageKey: 'api_error_account_access_denied',
    })
  }
}

/** Platform images (style templates, community codes) are uploaded by the people who run that content. */
export const assertCanManagePublicResource = (actor: AuthActor): void => {
  assertOperator(actor)
}

export const assertCanRequestPublicShare = (_actor: AuthActor): never => {
  throw new HttpError(501, 'PUBLIC_SHARE_REQUEST_NOT_IMPLEMENTED', {
    fallbackMessage: 'Public share requests are not implemented yet.',
    messageKey: 'api_error_public_share_request_not_implemented',
  })
}
