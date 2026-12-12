export interface OpenAiProviderError extends Error {
  code?: string
  statusCode?: number
}

export const createOpenAiProviderError = (
  message: string,
  options: { code?: string; statusCode?: number } = {},
): OpenAiProviderError => {
  const error = new Error(message) as OpenAiProviderError
  if (options.code !== undefined) {
    error.code = options.code
  }
  if (options.statusCode !== undefined) {
    error.statusCode = options.statusCode
  }
  return error
}

/**
 * OpenAI reports a refused prompt or image as `moderation_blocked` and says in
 * `moderation_details.moderation_stage` which side was refused. The task layer recognizes the
 * platform's own rejection codes, so the stage is folded in here instead of teaching every
 * consumer OpenAI's envelope.
 */
export const openAiErrorCode = (error: { code?: unknown; type?: unknown; moderation_details?: { moderation_stage?: unknown } } | undefined): string | undefined => {
  const code = typeof error?.code === 'string' && error.code.trim() ? error.code.trim() : undefined
  if (code !== 'moderation_blocked') return code
  const stage = error?.moderation_details?.moderation_stage
  return stage === 'input' ? 'PROVIDER_INPUT_REJECTED' : stage === 'output' ? 'PROVIDER_OUTPUT_REJECTED' : 'PROVIDER_CONTENT_REJECTED'
}
