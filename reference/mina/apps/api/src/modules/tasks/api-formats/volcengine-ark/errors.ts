export interface VolcengineProviderError extends Error {
  code?: number | string
  statusCode?: number
  /** The id the upstream gave its answer, from its response headers. */
  requestId?: string
}

export const createVolcengineProviderError = (
  message: string,
  options: { code?: number | string; statusCode?: number; requestId?: string } = {},
): VolcengineProviderError => {
  const error = new Error(message) as VolcengineProviderError
  if (options.code !== undefined) {
    error.code = options.code
  }
  if (options.statusCode !== undefined) {
    error.statusCode = options.statusCode
  }
  if (options.requestId !== undefined) {
    error.requestId = options.requestId
  }
  return error
}
