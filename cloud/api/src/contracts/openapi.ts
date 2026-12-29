import { z } from 'zod'
import { deviceIdSchema } from '../auth/contracts.ts'
import { accountSchemas, pagination } from './account.ts'
import { commerceSchemas, idempotencyKey, orderQuery } from './commerce.ts'
import { billingSchemas, transactionQuery } from './billing.ts'
import { catalogQuery, clientQuery, platformSchemas } from './platform.ts'

const schemas = { ...accountSchemas, ...commerceSchemas, ...billingSchemas, ...platformSchemas }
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

function desktop(operationId: string, summary: string, result: Name | null, parameters: ReturnType<typeof parameter>[] = []) {
  return {
    operationId, summary, parameters: [...client, ...parameters], security: [{ bearerAuth: [] }],
    responses: { ...errors, ...(result ? { 200: response(result) } : { 204: { description: 'Revoked' } }) },
  }
}

function html(description: string) {
  return { description, content: { 'text/html': { schema: { type: 'string' } } } }
}

function browserPost(operationId: string, summary: string, body: Name, result?: Name) {
  const type = result ? 'application/json' : 'application/x-www-form-urlencoded'
  const cookie = { 'Set-Cookie': { description: 'HttpOnly hua_browser_auth session', schema: { type: 'string' } } }
  const redirect = {
    description: body === 'LoginForm' ? 'Continue to device confirmation' : 'Return to hua://auth/callback',
    headers: { Location: { schema: { type: 'string' } }, ...(body === 'LoginForm' && cookie) },
  }
  return {
    operationId, summary,
    parameters: [parameter('Origin', 'header', z.url())],
    requestBody: { required: true, content: content(body, type) },
    responses: {
      ...(result ? { 200: { ...response(result), ...(result === 'BrowserIdentity' && { headers: cookie }) } } : { 303: redirect }),
      ...(!result && { 200: html('Polling device confirmation or result') }),
      400: errors[400],
      401: body === 'LoginForm' ? html('Login failed') : errors[401],
      403: response('ApiError'),
      410: response('ApiError'),
      ...(body === 'AuthorizeForm' && { 409: response('ApiError') }),
      429: { $ref: '#/components/responses/RateLimited' },
    },
  }
}

function latest(operationId: string, summary: string, result: Name, query: z.ZodObject, extra: object = {}) {
  return {
    operationId, summary, security: [],
    parameters: [...client, ...Object.entries(query.shape).map(([name, schema]) => ({
      ...parameter(name, 'query', schema), ...(name === 'kinds' && { style: 'form', explode: false }),
    }))],
    responses: { 200: response(result), 400: errors[400], 404: errors[404], ...extra },
  }
}

function admin(
  operationId: string, summary: string, result: Name, parameters: ReturnType<typeof parameter>[], body?: Name, extra: object = {},
) {
  return {
    operationId, summary, parameters, security: [{ adminAuth: [] }],
    ...(body && { requestBody: { required: true, content: content(body) } }),
    responses: { ...errors, 200: response(result), 403: response('ApiError'), 409: response('ApiError'), ...extra },
  }
}

const configId = parameter('id', 'path', z.string().min(1))
const routes = {
  '/v1/auth/device/token': {
    post: {
      operationId: 'pollDevice', summary: 'Exchange an approved polling device code once',
      parameters: client,
      requestBody: { required: true, content: content('PollDeviceRequest') },
      responses: {
        200: response('TokenSet'), 202: response('PollPending'), 400: errors[400], 401: errors[401],
        403: response('ApiError'), 410: response('ApiError'), 429: { $ref: '#/components/responses/RateLimited' },
      },
    },
  },
  '/auth/device': {
    get: { operationId: 'enterDevice', summary: 'Enter the short code shown in Hua Web', responses: { 200: html('Device code form') } },
    post: {
      operationId: 'bindDevice', summary: 'Bind the short code to an HttpOnly hua_poll cookie',
      parameters: [parameter('Origin', 'header', z.url())],
      requestBody: { required: true, content: content('EnterDeviceForm', 'application/x-www-form-urlencoded') },
      responses: { 200: html('Login or confirmation'), 403: response('ApiError'), 410: html('Invalid code'), 429: html('Too many attempts') },
    },
  },
  '/auth/deny': {
    post: {
      ...browserPost('denyDevice', 'Decline device access', 'AuthorizeForm'), security: [{ browserSession: [] }],
      responses: { 200: html('Access declined'), 400: errors[400], 401: errors[401], 403: response('ApiError'), 410: response('ApiError') },
    },
  },
  '/auth/login': { post: browserPost('login', 'Sign in with a password', 'LoginForm') },
  '/auth/authorize': {
    get: {
      operationId: 'authorizePage', summary: 'Show the login or device confirmation page',
      parameters: [parameter('user_code', 'query', accountSchemas.AuthorizeForm.shape.user_code)],
      responses: { 200: html('Login or device confirmation page'), 410: html('Expired device') },
    },
    post: { ...browserPost('approveDevice', 'Approve desktop or web device access', 'AuthorizeForm'), security: [{ browserSession: [] }] },
  },
  '/auth/sms/code': { post: browserPost('sendSmsCode', 'Request an SMS code', 'SendSmsCode', 'SmsChallenge') },
  '/auth/sms/verify': { post: browserPost('verifySms', 'Verify an SMS code and establish a browser session', 'VerifySms', 'BrowserIdentity') },
  '/v1/devices': { get: desktop('listDevices', 'List devices for the current account', 'Devices', pages) },
  '/v1/devices/{id}/revoke': { post: desktop('revokeDevice', 'Revoke sessions for a device', null, [parameter('id', 'path', deviceIdSchema)]) },
  '/v1/membership': { get: desktop('getMembership', 'Get current membership and add-ons', 'Membership') },
  '/v1/membership/plans': {
    get: {
      operationId: 'listPlans', summary: 'List public products and prices', security: [],
      description: 'A valid bearer token adds the current tier and renewal options. Missing or invalid tokens are ignored. Limited by IP.',
      parameters: [...client, ...pages],
      responses: {
        200: response('Plans'), 400: errors[400], 429: { $ref: '#/components/responses/RateLimited' }, 503: response('ApiError'),
      },
    },
  },
  '/v1/orders': {
    get: desktop('listOrders', 'List orders for the current account', 'Orders', [...pages, parameter('status', 'query', orderQuery.shape.status, false)]),
    post: {
      ...desktop('createOrder', 'Create an order at the confirmed product version', null, [key]),
      description: 'Retry with the same key and parameters. A stale product version requires reconfirmation.',
      requestBody: { required: true, content: content('CreateOrder') },
      responses: {
        ...errors, 201: response('Order'), ...orderResponses,
        429: { $ref: '#/components/responses/RateLimited' }, 503: response('ApiError'),
      },
    },
  },
  '/v1/orders/{id}': { get: desktop('getOrder', 'Get an order and its payment and grant status', 'Order', [orderId]) },
  '/v1/orders/{id}/cancel': {
    post: {
      ...desktop('cancelOrder', 'Request cancellation of an unpaid order', 'Order', [orderId, key]),
      description: 'Request closure of an unpaid order and return its current state. The order is `cancelled` once the provider confirms, '
        + 'or `paid` if a payment arrived first. A paid or closed order is returned unchanged. Cancellation does not refund a payment.',
      responses: {
        ...errors, 200: response('Order'), 409: response('ApiError'), 429: { $ref: '#/components/responses/RateLimited' },
      },
    },
  },
  '/v1/entitlements': {
    get: {
      ...desktop('getEntitlements', 'Get signed account entitlements', 'Entitlements'),
      responses: {
        ...errors, 200: response('Entitlements'), 429: { $ref: '#/components/responses/RateLimited' }, 503: response('ApiError'),
      },
    },
  },
  '/v1/billing/overview': { get: desktop('billingOverview', 'Get balances and monthly usage', 'BillingOverview') },
  '/v1/billing/transactions': {
    get: desktop('billingTransactions', 'List account transactions', 'BillingTransactions',
      Object.entries(transactionQuery.shape).map(([name, schema]) => parameter(name, 'query', schema, false))),
  },
  '/v1/pricing/estimate': {
    post: {
      ...desktop('estimate', 'Estimate usage without reserving credits', 'Estimate'),
      requestBody: { required: true, content: content('EstimateRequest') },
      responses: { ...errors, 200: response('Estimate'), 409: response('ApiError'), 422: response('ApiError') },
    },
  },
  '/v1/catalog/latest': {
    get: latest('latestCatalog', 'Get latest signed manifests newer than since', 'Catalog', catalogQuery, {
      429: { $ref: '#/components/responses/RateLimited' }, 503: response('ApiError'),
    }),
  },
  '/v1/client/latest': {
    get: latest('latestClient', 'Get the last published release for this exact platform, architecture and channel', 'ClientRelease', clientQuery, {
      429: { $ref: '#/components/responses/RateLimited' }, 503: response('ApiError'),
    }),
  },
  '/v1/admin/products/{id}': {
    put: admin('putProduct', 'Update a product at the expected version', 'ConfigurationVersion', [configId], 'PutProduct'),
  },
  '/v1/admin/pricing-rules/{id}': {
    put: admin('putPricingRule', 'Update a pricing rule at the expected version', 'ConfigurationVersion', [configId], 'PutPricingRule'),
  },
  '/v1/admin/payment-methods/{id}': {
    put: admin('putPaymentMethod', 'Update payment configuration by key reference', 'PaymentMethodStatus', [configId], 'PutPaymentMethod',
      { 503: response('ApiError') }),
  },
  '/v1/admin/payments/{id}/sync': {
    post: admin('syncPayment', 'Recheck a payment without initiating a charge', 'PaymentSync', [parameter('id', 'path', z.uuid()), key]),
  },
  '/v1/admin/catalog/releases': {
    post: admin('publishCatalog', 'Publish a signed public artifact', 'CatalogManifest', [key], 'PublishCatalog',
      { 503: response('ApiError') }),
  },
  '/v1/admin/client/releases': {
    post: admin('publishClient', 'Publish a client version', 'ClientRelease', [key], 'PublishClient', { 503: response('ApiError') }),
  },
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
        adminAuth: { type: 'http', scheme: 'bearer', description: 'Internal network only. Requires an authorized operator role.' },
        browserSession: { type: 'apiKey', in: 'cookie', name: 'hua_browser_auth' },
      },
      schemas: Object.fromEntries(Object.entries(schemas).map(([name, schema]) => [name, jsonSchema(schema)])),
    },
  }
  return JSON.stringify(document, null, 2) + '\n'
}

if (import.meta.main) await Bun.write(output, await generateOpenApi())
