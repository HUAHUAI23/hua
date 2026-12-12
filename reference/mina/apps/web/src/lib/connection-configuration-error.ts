/** These failures can be resolved in My connections; transport failures need different guidance. */
const codes = new Set([
  'AI_SYSTEM_CREDENTIALS_DISABLED', 'AI_CREDENTIAL_NOT_FOUND', 'AI_CREDENTIAL_MISSING',
  'AI_CREDENTIAL_INVALID', 'AI_CREDENTIAL_RETIRED', 'AI_CREDENTIAL_REVOKED',
  'AI_CREDENTIAL_PROVIDER_MISMATCH', 'AI_CREDENTIAL_MODEL_MISMATCH', 'AI_CREDENTIAL_ENDPOINT_REJECTED',
  'AI_CONTEXT_TOO_LARGE', 'FREE_CHAT_CONTEXT_TOO_LARGE', 'AI_OUTPUT_LIMIT_REJECTED',
])

export const isConnectionConfigurationError = (code: string | undefined): boolean => Boolean(code && codes.has(code))
