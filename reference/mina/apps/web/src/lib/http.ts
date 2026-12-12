import { ApiErrorSchema, type ApiValidationIssue } from '@mina/contracts'

type Parser<T> = {
  parse(input: unknown): T
}

export class ApiClientError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly locale: string | undefined,
    message: string,
    public readonly retryAfterSeconds?: number,
    public readonly issues?: ApiValidationIssue[],
    public readonly params?: Record<string, string | number | boolean>,
  ) {
    super(message)
    this.name = 'ApiClientError'
  }
}

export const getErrorMessage = (error: unknown, fallback = 'Something went wrong.'): string =>
  error instanceof Error ? error.message : fallback

export const readJson = async <T>(response: Response, schema: Parser<T>): Promise<T> => {
  const payload = await response.json().catch(() => null)

  if (!response.ok) {
    const parsedError = ApiErrorSchema.safeParse(payload)

    if (parsedError.success) {
      throw new ApiClientError(
        response.status,
        parsedError.data.error.code,
        parsedError.data.error.locale,
        parsedError.data.error.message,
        typeof parsedError.data.error.params?.retryAfterSeconds === 'number'
          ? parsedError.data.error.params.retryAfterSeconds : undefined,
        parsedError.data.error.issues,
        parsedError.data.error.params,
      )
    }

    throw new ApiClientError(response.status, 'HTTP_ERROR', undefined, `Request failed with status ${response.status}.`)
  }

  return schema.parse(payload)
}

export const readBlob = async (response: Response): Promise<Blob> => {
  if (!response.ok) {
    await readJson(response, { parse: () => undefined })
    throw new ApiClientError(response.status, 'HTTP_ERROR', undefined, `Request failed with status ${response.status}.`)
  }
  return response.blob()
}
