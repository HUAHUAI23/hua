import { errors, type ChatCall, type ErrorCode, type MediaTask } from '../contracts/http.ts'

/** Sanitized metadata permitted inside public GatewayError payloads. */
export type GatewayErrorDetails = {
  readonly id?: string
  readonly status?: ChatCall['status'] | MediaTask['status']
}

/** Options controlling retry semantics and sanitized details for a gateway failure. */
export type GatewayErrorOptions = {
  readonly retryable?: boolean
  readonly retryAfterSeconds?: number
  readonly details?: GatewayErrorDetails
}

/** Structured HTTP failure serialized as `GatewayError` without exposing internal state. */
export class GatewayHttpError extends Error {
  override readonly name = 'GatewayHttpError'
  readonly code: ErrorCode
  readonly status: (typeof errors)[ErrorCode]
  readonly retryable: boolean
  readonly retryAfterSeconds?: number
  readonly details?: GatewayErrorDetails

  constructor(code: ErrorCode, message: string, options: GatewayErrorOptions = {}) {
    super(message)
    if (options.retryAfterSeconds !== undefined) {
      if (!Number.isSafeInteger(options.retryAfterSeconds) || options.retryAfterSeconds < 0) {
        throw new RangeError('retryAfterSeconds must be a non-negative safe integer')
      }
      this.retryAfterSeconds = options.retryAfterSeconds
    }
    this.code = code
    this.status = errors[code]
    this.retryable = options.retryable ?? false
    if (options.details !== undefined) {
      this.details = options.details
    }
  }

  /**
   * Serialize this error as an OpenAPI-compliant JSON response.
   * @returns HTTP JSON response carrying `Retry-After` when configured.
   */
  toResponse(): Response {
    const headers = new Headers()
    if (this.retryAfterSeconds !== undefined) {
      headers.set('Retry-After', String(this.retryAfterSeconds))
    }
    return Response.json({
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      ...(this.details !== undefined && { details: this.details }),
    }, { status: this.status, headers })
  }
}

/** Signal raised when the client aborts its request while waiting for or holding admission. */
export class GatewayClientDisconnectedError extends Error {
  override readonly name = 'GatewayClientDisconnectedError'

  constructor() {
    super('Client disconnected before gateway admission completed')
  }
}
