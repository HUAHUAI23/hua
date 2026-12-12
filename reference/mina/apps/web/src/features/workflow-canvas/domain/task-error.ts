import { contentRejectionCode, contentRejectionMessageKeys, realPersonRejectionCode } from '@mina/i18n'

interface TaskErrorLike {
  code?: string | undefined
  messageKey?: string | undefined
}

/**
 * True when the provider's content review refused the request or its result. Older rows only carry
 * the raw provider code, newer ones a classified message key; either one is enough.
 */
export const isContentRejectionError = (error: TaskErrorLike | null | undefined): boolean =>
  Boolean(
    (error?.messageKey && (contentRejectionMessageKeys as readonly string[]).includes(error.messageKey))
    || (error?.code && contentRejectionCode(error.code)),
  )

/**
 * True when the upstream refused a real person's face in the references. The fix is real-person
 * mode, not a different prompt, so it is told apart from other moderation.
 */
export const isRealPersonRejectionError = (error: TaskErrorLike | null | undefined): boolean =>
  Boolean(error?.messageKey === 'api_error_provider_real_person_rejected' || (error?.code && realPersonRejectionCode(error.code)))
