import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { logger } from 'hono/logger'
import { prettyJSON } from 'hono/pretty-json'
import { requestId } from 'hono/request-id'
import { secureHeaders } from 'hono/secure-headers'
import { getRequestLocale, resolveHonoRequestLocale } from '@mina/i18n/server'

import { apiEnv } from '../config/env'
import { HttpError, createErrorPayload } from '../lib/http/http-error'
import { jsonCompression } from '../lib/http/json-compression'
import { appLogger } from '../lib/logger/logger'
import { redactRequestLogMessage } from '../lib/logger/request-log'
import { attachmentRequestFailureLog } from '../lib/logger/attachment-request-log'
import { createApiRouter } from './api-router'
import { createAppDependencies, type AppDependencies } from './dependencies'
import './hono-context'
import { createOpenApiRouter } from './openapi'

export const createApp = (dependencies: AppDependencies = createAppDependencies()) => {
  const app = new Hono()
  const apiRouter = createApiRouter(dependencies)

  app.use('*', requestId())
  // Outermost after the request id: it sees the final body, including error payloads.
  app.use('/api/*', jsonCompression())
  app.use('*', prettyJSON())
  app.use('*', secureHeaders())
  app.use('/api/*', async (c, next) => {
    // One snapshot per browser request, shared by CORS and WebSocket admission.
    // No process cache: a committed admin update applies across all replicas.
    const origins = c.req.header('Origin')
      ? await dependencies.systemSettingsService?.resolveBrowserOrigins() ?? apiEnv.allowedOrigins
      : []
    c.set('browserAllowedOrigins', origins)
    return cors({ credentials: true, origin: origins })(c, next)
  })

  if (apiEnv.nodeEnv !== 'test') {
    app.use('*', logger((message) => console.log(redactRequestLogMessage(message))))
  }

  app.use('/api/*', async (c, next) => {
    c.set('locale', resolveHonoRequestLocale(c))
    c.set('trustProxyHeaders', dependencies.trustProxyHeaders)
    c.set('trustedProxyHops', dependencies.trustedProxyHops)
    await next()
  })

  app.get('/', (c) =>
    c.json({
      name: 'mina-api',
      status: 'ok' as const,
    }),
  )

  app.route('/', apiRouter)
  app.route('/', createOpenApiRouter())

  app.notFound((c) =>
    c.json(
      createErrorPayload({
        code: 'NOT_FOUND',
        fallbackMessage: 'Route not found.',
        locale: getRequestLocale(c),
        messageKey: 'api_error_not_found',
      }),
      404,
    ),
  )

  app.onError((error, c) => {
    if (error instanceof HttpError) {
      const attachmentFailure = attachmentRequestFailureLog({ method: c.req.method, path: c.req.path, requestId: c.get('requestId') }, error)
      if (attachmentFailure) try { appLogger.warn(attachmentFailure, 'Attachment request failed.') }
      catch { /* Logging must not replace the original localized error response. */ }
      if (error.status === 429 && typeof error.params?.retryAfterSeconds === 'number') {
        c.header('Retry-After', String(error.params.retryAfterSeconds))
      }
      const input = {
        code: error.code,
        fallbackMessage: error.fallbackMessage,
        locale: getRequestLocale(c),
        ...(error.issues ? { issues: error.issues } : {}),
        ...(error.messageKey ? { messageKey: error.messageKey } : {}),
        ...(error.params ? { params: error.params } : {}),
      }

      return c.json(
        createErrorPayload(input),
        error.status,
      )
    }

    appLogger.error({ err: error, method: c.req.method, path: c.req.path }, 'Unhandled API error.')
    return c.json(
      createErrorPayload({
        code: 'INTERNAL_SERVER_ERROR',
        fallbackMessage: 'Unexpected server error.',
        locale: getRequestLocale(c),
        messageKey: 'api_error_internal_server_error',
      }),
      500,
    )
  })

  return app
}
