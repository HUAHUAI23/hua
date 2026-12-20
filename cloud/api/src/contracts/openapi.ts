import { z } from 'zod'
import { deviceIdSchema } from '../auth/contracts.ts'
import { accountSchemas, pagination } from './account.ts'
import { commerceSchemas, idempotencyKey, orderQuery } from './commerce.ts'

const schemas = { ...accountSchemas, ...commerceSchemas }
type Name = keyof typeof schemas
const directory = new URL('../../../openapi/', import.meta.url)
export const output = new URL('cloud.json', directory)

function jsonSchema(schema: z.ZodType) {
  const result = z.toJSONSchema(schema, { io: 'input', target: 'draft-2020-12' })
  delete result.$schema
  return result
}

function content(name: Name, type = 'application/json') {
  return { [type]: { schema: { $ref: '#/components/schemas/' + name } } }
}

function response(name: Name) {
  return { description: name, content: content(name) }
}

function parameter(name: string, location: 'query' | 'header' | 'path', schema: z.ZodType, required = true) {
  return { name, in: location, required, schema: jsonSchema(schema) }
}

const pages = Object.entries(pagination.shape).map(([name, schema]) => parameter(name, 'query', schema, false))
const orderId = parameter('id', 'path', z.uuid())
const key = parameter('Idempotency-Key', 'header', idempotencyKey)
const client = ['ClientPlatform', 'ClientVersion', 'ClientDeviceId'].map(name => ({ $ref: '#/components/parameters/' + name }))
const errors = {
  400: { $ref: '#/components/responses/BadRequest' },
  401: { $ref: '#/components/responses/Unauthorized' },
  404: response('ApiError'),
}
const orderResponses = { 202: response('ProcessingOrder'), 409: response('ApiError') }

function desktop(operationId: string, result: Name | null, parameters: ReturnType<typeof parameter>[] = []) {
  return {
    operationId, parameters: [...client, ...parameters], security: [{ bearerAuth: [] }],
    responses: { ...errors, ...(result ? { 200: response(result) } : { 204: { description: 'Revoked' } }) },
  }
}

function html(description: string) {
  return { description, content: { 'text/html': { schema: { type: 'string' } } } }
}

function browserPost(operationId: string, body: Name, result?: Name) {
  const type = result ? 'application/json' : 'application/x-www-form-urlencoded'
  const cookie = { 'Set-Cookie': { description: 'HttpOnly hua_browser_auth session', schema: { type: 'string' } } }
  const redirect = {
    description: body === 'LoginForm' ? 'Continue to device confirmation' : 'Return to hua://auth/callback',
    headers: { Location: { schema: { type: 'string' } }, ...(body === 'LoginForm' && cookie) },
  }
  return {
    operationId,
    parameters: [parameter('Origin', 'header', z.url())],
    requestBody: { required: true, content: content(body, type) },
    responses: {
      ...(result ? { 200: { ...response(result), ...(result === 'BrowserIdentity' && { headers: cookie }) } } : { 303: redirect }),
      400: errors[400],
      401: body === 'LoginForm' ? html('Login failed') : errors[401],
      403: response('ApiError'),
      410: response('ApiError'),
      ...(body === 'AuthorizeForm' && { 409: response('ApiError') }),
      429: { $ref: '#/components/responses/RateLimited' },
    },
  }
}

const routes = {
  '/auth/login': { post: browserPost('login', 'LoginForm') },
  '/auth/authorize': {
    get: {
      operationId: 'authorizePage',
      parameters: [parameter('user_code', 'query', accountSchemas.AuthorizeForm.shape.user_code)],
      responses: { 200: html('Login or device confirmation page'), 410: html('Expired device') },
    },
    post: { ...browserPost('approveDevice', 'AuthorizeForm'), security: [{ browserSession: [] }] },
  },
  '/auth/sms/code': { post: browserPost('sendSmsCode', 'SendSmsCode', 'SmsChallenge') },
  '/auth/sms/verify': { post: browserPost('verifySms', 'VerifySms', 'BrowserIdentity') },
  '/v1/devices': { get: desktop('listDevices', 'Devices', pages) },
  '/v1/devices/{id}/revoke': { post: desktop('revokeDevice', null, [parameter('id', 'path', deviceIdSchema)]) },
  '/v1/membership': { get: desktop('getMembership', 'Membership') },
  '/v1/membership/plans': { get: desktop('listPlans', 'Plans', pages) },
  '/v1/orders': {
    get: desktop('listOrders', 'Orders', [...pages, parameter('status', 'query', orderQuery.shape.status, false)]),
    post: {
      ...desktop('createOrder', null, [key]),
      description: 'Retry with the same key and parameters. A stale product version requires reconfirmation.',
      requestBody: { required: true, content: content('CreateOrder') },
      responses: { ...errors, 201: response('Order'), ...orderResponses },
    },
  },
  '/v1/orders/{id}': { get: desktop('getOrder', 'Order', [orderId]) },
  '/v1/orders/{id}/cancel': {
    post: {
      ...desktop('cancelOrder', 'Order', [orderId, key]),
      description: 'Request closure of an unpaid order. Cancellation does not refund a payment.',
      responses: { ...errors, 200: response('Order'), ...orderResponses },
    },
  },
  '/v1/entitlements': { get: desktop('getEntitlements', 'Entitlements') },
}

/** Preserve the original operation IDs, status codes, headers and security for all M0 paths. */
export async function generateOpenApi() {
  const entries = z.record(z.string(), z.unknown())
  const auth = z.object({
    paths: entries,
    components: z.object({ parameters: entries, responses: entries, securitySchemes: entries }),
  }).parse(Bun.YAML.parse(await Bun.file(new URL('auth.yaml', directory)).text()))
  const document = {
    openapi: '3.1.0',
    info: { title: 'Hua Cloud API', version: '1.0.0' },
    paths: { ...auth.paths, ...routes },
    components: {
      ...auth.components,
      securitySchemes: {
        ...auth.components.securitySchemes,
        browserSession: { type: 'apiKey', in: 'cookie', name: 'hua_browser_auth' },
      },
      schemas: Object.fromEntries(Object.entries(schemas).map(([name, schema]) => [name, jsonSchema(schema)])),
    },
  }
  return JSON.stringify(document, null, 2) + '\n'
}

if (import.meta.main) await Bun.write(output, await generateOpenApi())
