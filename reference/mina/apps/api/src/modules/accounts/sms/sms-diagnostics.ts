export interface SmsDiagnosticLogger {
  error(fields: Record<string, unknown>, message: string): void
}

const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}

/** Allow only diagnostic identifiers; SDK messages/data may contain signed requests and OTPs. */
export const smsErrorDetails = (error: unknown) => {
  const value = object(error)
  const data = object(value.data)
  const cause = object(value.cause)
  const code = value.code ?? data.Code ?? cause.code
  const requestId = value.requestId ?? data.RequestId
  const status = value.statusCode ?? data.statusCode
  const validCode = typeof code === 'string' && (/^[A-Za-z][A-Za-z0-9_.-]{0,127}$/.test(code) || /^[0-9A-Z]{5}$/.test(code))
  return {
    errorCode: validCode ? code : 'UNKNOWN',
    ...(typeof value.name === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value.name) ? { errorType: value.name } : {}),
    ...(typeof requestId === 'string' && /^[a-fA-F0-9]{8}-[a-fA-F0-9-]{27}$/.test(requestId) ? { providerRequestId: requestId } : {}),
    ...(typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599 ? { providerHttpStatus: status } : {}),
  }
}

export class SmsProviderError extends Error {
  constructor(readonly details: ReturnType<typeof smsErrorDetails> & { providerStage: 'response' | 'request' }) {
    super('SMS provider could not accept the request.')
    this.name = 'SmsProviderError'
  }
}
