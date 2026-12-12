import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

import { Scalar } from '@scalar/hono-api-reference'
import { Hono } from 'hono'
import { compress } from 'hono/compress'

const authUserSchema = {
  additionalProperties: false,
  properties: {
    createdAt: { format: 'date-time', type: 'string' },
    displayName: { type: 'string' },
    email: { format: 'email', type: 'string' },
    phone: { pattern: '^\\+861[3-9][0-9]{9}$', type: 'string' },
    avatarUpdatedAt: { format: 'date-time', type: 'string' },
    preferredLocale: { enum: ['en', 'zh-Hans'], type: 'string' },
    preferredTheme: { enum: ['light', 'dark', 'system'], type: 'string' },
    id: { type: 'string' },
    role: { enum: ['user', 'admin'], type: 'string' },
    updatedAt: { format: 'date-time', type: 'string' },
    username: { type: 'string' },
  },
  required: ['createdAt', 'id', 'role', 'updatedAt'],
  type: 'object',
} as const

const authResponseSchema = {
  additionalProperties: false,
  properties: {
    session: {
      additionalProperties: false,
      properties: {
        expiresAt: { format: 'date-time', type: 'string' },
        id: { type: 'string' },
        token: { type: 'string' },
        userId: { type: 'string' },
      },
      required: ['expiresAt', 'id', 'token', 'userId'],
      type: 'object',
    },
    user: authUserSchema,
  },
  required: ['session', 'user'],
  type: 'object',
} as const

const apiErrorSchema = {
  additionalProperties: false,
  properties: {
    error: {
      additionalProperties: false,
      properties: {
        code: { type: 'string' },
        issues: {
          items: {
            additionalProperties: false,
            properties: {
              code: { type: 'string' },
              message: {
                description: 'Optional localized validation issue message.',
                type: 'string',
              },
              params: {
                additionalProperties: {
                  oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }],
                },
                type: 'object',
              },
              path: {
                items: {
                  oneOf: [{ type: 'string' }, { type: 'number' }],
                },
                type: 'array',
              },
            },
            required: ['path', 'code'],
            type: 'object',
          },
          type: 'array',
        },
        locale: {
          enum: ['en', 'zh-Hans'],
          type: 'string',
        },
        message: {
          description: 'Localized human-readable fallback. Clients must use error.code and structured fields for behavior.',
          type: 'string',
        },
        params: {
          additionalProperties: {
            oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }],
          },
          type: 'object',
        },
      },
      required: ['code', 'message'],
      type: 'object',
    },
  },
  required: ['error'],
  type: 'object',
} as const

const jsonContent = (schema: unknown) => ({
  'application/json': {
    schema,
  },
})

const phoneInputSchema = { type: 'string', pattern: '^(?:\\+?86)?1[3-9][0-9]{9}$', maxLength: 16 }
const smsProofProperties = {
  phone: phoneInputSchema,
  challengeId: { type: 'string', format: 'uuid' },
  code: { type: 'string', pattern: '^[0-9]{6}$' },
}
const smsCodeResponseSchema = {
  type: 'object', required: ['challengeId', 'expiresInSeconds', 'retryAfterSeconds'], properties: {
    challengeId: { type: 'string', format: 'uuid' },
    expiresInSeconds: { type: 'integer', minimum: 1 }, retryAfterSeconds: { type: 'integer', minimum: 1 },
  },
}
const authConfigResponseSchema = {
  type: 'object', required: ['registrationEnabled', 'passwordLoginEnabled', 'passwordRegistrationEnabled', 'smsLoginEnabled', 'smsRegistrationEnabled'],
  properties: {
    registrationEnabled: { type: 'boolean' }, passwordLoginEnabled: { type: 'boolean' },
    passwordRegistrationEnabled: { type: 'boolean' }, smsLoginEnabled: { type: 'boolean' }, smsRegistrationEnabled: { type: 'boolean' },
    smsCaptcha: { type: 'object', required: ['provider', 'sceneId', 'prefix', 'region'], properties: {
      provider: { const: 'aliyun' }, sceneId: { type: 'string' }, prefix: { type: 'string' }, region: { enum: ['cn', 'sgp'] },
    } },
  },
}
const smsOperation = (summary: string, properties: object, required: string[], response: object, status = 200) => ({
  summary, tags: ['Auth'],
  requestBody: { required: true, content: jsonContent({ type: 'object', properties, required }) },
  responses: {
    [status]: { description: 'Success.', content: jsonContent(response) },
    400: { description: 'Invalid request or CAPTCHA.', content: jsonContent(apiErrorSchema) },
    401: { description: 'Invalid or expired code, or authentication required.', content: jsonContent(apiErrorSchema) },
    403: { description: 'Method disabled, registration closed, or account blocked.', content: jsonContent(apiErrorSchema) },
    409: { description: 'Phone number already registered or bound.', content: jsonContent(apiErrorSchema) },
    429: { description: 'Rate limited.', headers: { 'Retry-After': { schema: { type: 'integer' }, description: 'Seconds until retry.' } }, content: jsonContent(apiErrorSchema) },
    503: { description: 'SMS unavailable or send failed.', content: jsonContent(apiErrorSchema) },
  },
})

/*
 * Scalar's Hono helper defaults to pulling its browser bundle from
 * cdn.jsdelivr.net. That was the only asset the product loaded from a third
 * party, so /docs rendered blank wherever that CDN is slow or blocked. The
 * bundle is vendored under apps/api/vendor and served from this process instead;
 * see that directory's README for why it is committed rather than installed.
 */
const scalarBundleRoute = '/docs/standalone.js'

const scalarBundlePath = process.env.MINA_SCALAR_BUNDLE_PATH ?? (Bun.isStandaloneExecutable
  ? join(import.meta.dir, 'mina-assets/scalar/standalone.js')
  : fileURLToPath(new URL('../../vendor/scalar/standalone.js', import.meta.url)))

export const createOpenApiRouter = (): Hono => {
  const docs = new Hono()

  docs.get('/openapi.json', (c) =>
    c.json({
      openapi: '3.1.0',
      components: {
        parameters: {
          MinaLocaleHeader: {
            description: 'Optional locale for localized response messages. Supported values are en and zh-Hans.',
            in: 'header',
            name: 'X-Mina-Locale',
            required: false,
            schema: {
              enum: ['en', 'zh-Hans'],
              type: 'string',
            },
          },
        },
      },
      info: {
        description:
          'Mina API for authentication, typed task execution, workflow orchestration, media resources, and operational health.',
        title: 'Mina API',
        version: '0.1.0',
      },
      paths: {
        '/api/auth/config': { get: { summary: 'Public authentication policy', tags: ['Auth'], responses: {
          200: { description: 'Public flags only; no cloud credentials.', content: jsonContent(authConfigResponseSchema) },
        } } },
        '/api/auth/sms/code': { post: smsOperation('Request SMS verification code', {
          phone: phoneInputSchema, purpose: { enum: ['login', 'register'] }, captchaVerifyParam: { type: 'string', maxLength: 16384 },
        }, ['phone', 'purpose'], smsCodeResponseSchema) },
        '/api/auth/sms/login': { post: smsOperation('Log in with a verified phone; never auto-register', smsProofProperties, ['phone', 'challengeId', 'code'], authResponseSchema) },
        '/api/auth/sms/register': { post: smsOperation('Register with a verified phone', {
          ...smsProofProperties, displayName: { type: 'string', maxLength: 120 },
        }, ['phone', 'challengeId', 'code'], authResponseSchema, 201) },
        '/api/auth/methods': { get: { summary: 'Read current account credential availability; bearer token required', tags: ['Auth'], responses: {
          200: { description: 'Current account methods.', content: jsonContent({ type: 'object', properties: { hasPassword: { type: 'boolean' } }, required: ['hasPassword'] }) },
          401: { description: 'Authentication required.', content: jsonContent(apiErrorSchema) },
        } } },
        '/api/auth/phone/code': { post: smsOperation('Request first phone binding code; bearer token required', {
          phone: phoneInputSchema, currentPassword: { type: 'string', minLength: 8, maxLength: 256 }, captchaVerifyParam: { type: 'string', maxLength: 16384 },
        }, ['phone', 'currentPassword'], smsCodeResponseSchema) },
        '/api/auth/password/code': { post: smsOperation('Send a first-password code to the authenticated account phone', {
          captchaVerifyParam: { type: 'string', maxLength: 16384 },
        }, [], smsCodeResponseSchema) },
        '/api/auth/password/setup': { post: smsOperation('Set the first password using an account-bound SMS code; bearer token required', {
          challengeId: smsProofProperties.challengeId, code: smsProofProperties.code, newPassword: { type: 'string', minLength: 8, maxLength: 256 },
        }, ['challengeId', 'code', 'newPassword'], { type: 'object', properties: { success: { const: true } }, required: ['success'] }) },
        '/api/auth/phone/bind': { post: smsOperation('Bind first phone to the current account; bearer token required', {
          ...smsProofProperties, currentPassword: { type: 'string', minLength: 8, maxLength: 256 },
        }, ['phone', 'currentPassword', 'challengeId', 'code'], { type: 'object', properties: { user: authUserSchema }, required: ['user'] }) },
        '/api/auth/login': {
          post: {
            parameters: [{ $ref: '#/components/parameters/MinaLocaleHeader' }],
            requestBody: {
              content: jsonContent({
                additionalProperties: false,
                properties: {
                  identifier: { type: 'string' },
                  password: { minLength: 8, type: 'string' },
                },
                required: ['identifier', 'password'],
                type: 'object',
              }),
              required: true,
            },
            responses: {
              200: {
                content: jsonContent(authResponseSchema),
                description: 'Authenticated session.',
              },
              401: {
                content: jsonContent(apiErrorSchema),
                description: 'Invalid credentials.',
              },
            },
            summary: 'Login with username or email and password',
            tags: ['Auth'],
          },
        },
        '/api/auth/register': {
          post: {
            parameters: [{ $ref: '#/components/parameters/MinaLocaleHeader' }],
            requestBody: {
              content: jsonContent({
                additionalProperties: false,
                properties: {
                  displayName: { type: 'string' },
                  email: { format: 'email', type: 'string' },
                  password: { minLength: 8, type: 'string' },
                  username: { maxLength: 64, minLength: 3, pattern: '^[a-zA-Z0-9_.-]+$', type: 'string' },
                },
                required: ['email', 'password', 'username'],
                type: 'object',
              }),
              required: true,
            },
            responses: {
              201: {
                content: jsonContent(authResponseSchema),
                description: 'Registered user and session.',
              },
              409: {
                content: jsonContent(apiErrorSchema),
                description: 'Username or email already exists.',
              },
            },
            summary: 'Register with username, email, and password',
            tags: ['Auth'],
          },
        },
        '/api/health': {
          get: {
            responses: {
              200: {
                content: jsonContent({
                  additionalProperties: false,
                  properties: {
                    service: { type: 'string' },
                    status: { const: 'ok', type: 'string' },
                    timestamp: { format: 'date-time', type: 'string' },
                  },
                  required: ['service', 'status', 'timestamp'],
                  type: 'object',
                }),
                description: 'Operational status.',
              },
            },
            summary: 'Health check',
            tags: ['System'],
          },
        },
        '/api/tasks': {
          get: {
            responses: {
              200: {
                description: 'Task list.',
              },
            },
            summary: 'List tasks',
            tags: ['Tasks'],
          },
          post: {
            responses: {
              201: {
                description: 'Queued task.',
              },
            },
            summary: 'Create task',
            tags: ['Tasks'],
          },
        },
        '/api/workflows': {
          get: {
            responses: {
              200: {
                description: 'Workflow list.',
              },
            },
            summary: 'List workflows',
            tags: ['Workflows'],
          },
          post: {
            responses: {
              201: {
                description: 'Created workflow.',
              },
            },
            summary: 'Create workflow',
            tags: ['Workflows'],
          },
        },
      },
      servers: [
        {
          description: 'Local API',
          url: 'http://localhost:3001',
        },
      ],
      tags: [
        { name: 'Auth' },
        { name: 'System' },
        { name: 'Tasks' },
        { name: 'Workflows' },
      ],
    }),
  )

  // The reference bundle is a few megabytes of JavaScript, so it is encoded on
  // the way out rather than sent raw over whatever link the reader is on.
  docs.get(scalarBundleRoute, compress(), async (c) => {
    const bundle = Bun.file(scalarBundlePath)

    if (!(await bundle.exists())) {
      return c.text('API reference bundle is missing.', 503)
    }

    return c.body(bundle.stream(), 200, {
      'Cache-Control': 'public, max-age=604800, immutable',
      'Content-Type': 'text/javascript; charset=utf-8',
    })
  })

  docs.get(
    '/docs',
    Scalar({
      cdn: scalarBundleRoute,
      pageTitle: 'Mina API Reference',
      // Scalar otherwise pulls its webfonts from fonts.scalar.com and routes
      // "try it" calls through api.scalar.com. Neither is reachable on a
      // restricted network, and neither is needed for a same-origin API.
      proxyUrl: '',
      url: '/openapi.json',
      withDefaultFonts: false,
    }),
  )

  return docs
}
