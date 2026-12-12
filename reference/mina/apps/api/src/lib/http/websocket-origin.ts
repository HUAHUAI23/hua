import type { Context } from 'hono'

import { apiEnv } from '../../config/env'
import { HttpError } from './http-error'

export const isAllowedWebSocketOrigin = (
  origin: string | undefined,
  allowedOrigins: readonly string[] = apiEnv.allowedOrigins,
): boolean => {
  if (!origin) {
    return true
  }

  return allowedOrigins.includes(origin)
}

export const requireAllowedWebSocketOrigin = (c: Context): void => {
  if (isAllowedWebSocketOrigin(c.req.header('Origin'), c.get('browserAllowedOrigins') ?? apiEnv.allowedOrigins)) {
    return
  }

  throw new HttpError(403, 'WEBSOCKET_ORIGIN_FORBIDDEN', {
    fallbackMessage: 'WebSocket origin is not allowed.',
  })
}
