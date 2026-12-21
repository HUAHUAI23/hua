import { z } from 'zod'
import { errors, gatewaySchemas, uuid, type ErrorCode } from './http.ts'

export const output = new URL('../../../openapi/gateway.json', import.meta.url)
type Schema = keyof typeof gatewaySchemas

function jsonSchema(schema: z.ZodType) {
  const result = z.toJSONSchema(schema, { io: 'input', target: 'draft-2020-12' })
  delete result.$schema
  return result
}

function ref(name: Schema) {
  return { $ref: '#/components/schemas/' + name }
}

function content(name: Schema) {
  return { 'application/json': { schema: ref(name) } }
}

function response(name: Schema) {
  return { description: name, content: content(name) }
}

function parameter(name: string, location = 'path') {
  return { name, in: location, required: true, schema: jsonSchema(uuid) }
}

const key = {
  ...parameter('Idempotency-Key', 'header'),
  description: 'Generate UUIDv7 before sending. First admission rejects future or stale keys. Recover accepted requests by the original key.',
}
const id = parameter('id')
const desktop = ['ClientPlatform', 'ClientVersion', 'ClientDeviceId'].map(name => ({
  $ref: '#/components/parameters/' + name,
}))
const retryAfter = { 'Retry-After': { description: 'Seconds to wait before retrying with the original key.', schema: { type: 'integer', minimum: 0 } } }

function operation(operationId: string, summary: string, parameters: ReturnType<typeof parameter>[],
  success: Record<number, object>, failures: ErrorCode[], body?: Schema) {
  const codes: ErrorCode[] = ['HUA_GW_INVALID_REQUEST', 'HUA_GW_AUTH_REQUIRED', ...failures]
  const responses = Object.fromEntries([...new Set(codes.map(code => errors[code]))].map(status => [
    status, {
      description: codes.filter(code => errors[code] === status).join(' | '),
      content: content('GatewayError'),
      ...((status === 429 || status === 503) && { headers: retryAfter }),
    },
  ]))
  return {
    operationId, summary, parameters: [...desktop, ...parameters],
    ...(body && { requestBody: { required: true, content: content(body) } }),
    responses: { ...responses, ...success },
  }
}

const admission: ErrorCode[] = [
  'HUA_GW_NOT_ENTITLED', 'HUA_GW_KEY_CONFLICT', 'HUA_GW_RATE_LIMITED', 'HUA_GW_ADMISSION_UNAVAILABLE',
]
const charged: ErrorCode[] = [
  ...admission, 'HUA_GW_INSUFFICIENT_CREDITS', 'HUA_GW_PRICE_UNAVAILABLE', 'HUA_GW_NO_CHANNEL',
  'HUA_GW_UPSTREAM_REJECTED', 'HUA_GW_OUTCOME_UNKNOWN',
]
const task = response('MediaTask')
const paths = {
  '/v1/chat/completions': {
    post: operation('streamChat', 'Stream once per account and key. Replay returns 409 with the original call status.', [key], {
      200: {
        description: 'Stream ChatChunk events. Success always ends with final usage followed by [DONE]. On a terminal error event or early EOF query by key, never resend.',
        headers: { 'X-Hua-Call-Id': { required: true, schema: jsonSchema(uuid) } },
        content: { 'text/event-stream': { schema: { type: 'string' }, 'x-event-schema': ref('ChatEvent') } },
      },
    }, [...charged, 'HUA_GW_STREAM_NOT_REPLAYABLE'], 'ChatRequest'),
  },
  '/v1/chat/calls/{key}': {
    get: operation('getChatCall', 'Read the original call and billing without replaying content.', [parameter('key')],
      { 200: response('ChatCall') }, ['HUA_GW_NOT_FOUND']),
  },
  '/v1/media/inputs': {
    post: operation('prepareMediaInput', 'Sign or renew an unchanged upload slot without reserving credits.', [],
      { 200: response('MediaInput') }, [...admission, 'HUA_GW_INPUT_TOO_LARGE'], 'MediaInputRequest'),
  },
  '/v1/media/tasks': {
    post: operation('submitMediaTask', 'Idempotency-Key must equal client_task_id. Identical retries return the latest snapshot.', [key],
      { 202: task }, [...charged, 'HUA_GW_EXPIRED', 'HUA_GW_INPUT_TOO_LARGE', 'HUA_GW_DELIVERY_FAILED'], 'MediaTaskRequest'),
  },
  '/v1/media/tasks/by-key/{client_task_id}': {
    get: operation('getMediaTaskByKey', 'Recover a lost 202 without reserving or submitting. Missing and other-account keys both return 404.',
      [parameter('client_task_id')], { 200: task }, ['HUA_GW_NOT_FOUND']),
  },
  '/v1/media/tasks/{id}': {
    get: operation('getMediaTask', 'Poll by recovered ID. Expired outputs retain metadata without download URLs.', [id],
      { 200: task }, ['HUA_GW_NOT_FOUND']),
  },
  '/v1/media/tasks/{id}/cancel': {
    post: operation('cancelMediaTask', 'Request cancellation once (202) or return the existing terminal snapshot (200).', [id],
      { 200: task, 202: task }, ['HUA_GW_NOT_FOUND']),
  },
}

/** Publish the gateway independently with the same desktop identity requirements as M0. */
export async function generateOpenApi() {
  const auth = z.object({
    components: z.object({ parameters: z.record(z.string(), z.unknown()), securitySchemes: z.object({ bearerAuth: z.unknown() }) }),
  }).parse(Bun.YAML.parse(await Bun.file(new URL('auth.yaml', output)).text()))
  return JSON.stringify({
    openapi: '3.1.0', info: { title: 'Hua AI gateway', version: '1.0.0' },
    security: [{ bearerAuth: [] }], paths,
    components: {
      ...auth.components,
      schemas: Object.fromEntries(Object.entries(gatewaySchemas).map(([name, schema]) => [name, jsonSchema(schema)])),
    },
  }, null, 2) + '\n'
}

if (import.meta.main) await Bun.write(output, await generateOpenApi())
