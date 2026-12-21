import { z } from 'zod'
import { UUID_V7_PATTERN } from '../../../api/src/auth/contracts.ts'
import { amount, positive } from '../../../api/src/contracts/commerce.ts'

export const uuid = z.string().regex(UUID_V7_PATTERN)
const text = z.string().min(1)
const kind = z.enum(['image', 'video'])
const media = { client_task_id: uuid, kind, model: text }
const file = {
  mime: text, bytes: positive, sha256: z.string().regex(/^[0-9a-f]{64}$/),
}
const expiry = z.iso.datetime()
const url = z.url({ protocol: /^https$/ })
const upload = z.strictObject({ ...media, slot: text, ...file })
const submit = z.strictObject({
  ...media,
  params: z.record(z.string(), z.unknown()).describe('Model-specific generation parameters. No external input URLs.'),
  inputs: z.array(uuid).describe('Ordered, verified input IDs for this account and client_task_id.'),
})

const message = z.strictObject({
  role: z.enum(['system', 'developer', 'user', 'assistant', 'tool']),
  content: z.union([z.string(), z.array(z.record(z.string(), z.unknown())), z.null()]),
  tool_call_id: text.optional(),
  tool_calls: z.array(z.record(z.string(), z.unknown())).optional(),
})
const chat = z.strictObject({
  model: text, messages: z.array(message).min(1), stream: z.literal(true), max_tokens: z.int().positive(),
  temperature: z.number().optional(), top_p: z.number().optional(),
  tools: z.array(z.record(z.string(), z.unknown())).optional(),
  tool_choice: z.union([text, z.record(z.string(), z.unknown())]).optional(),
  stream_options: z.strictObject({ include_usage: z.boolean() }).optional(),
})

const chunk = z.object({
  id: text, object: z.literal('chat.completion.chunk'), created: z.int().nonnegative(), model: text,
  choices: z.array(z.object({
    index: z.int().nonnegative(), finish_reason: text.nullable(),
    delta: z.object({
      role: z.literal('assistant').optional(), content: z.string().nullable().optional(),
      tool_calls: z.array(z.record(z.string(), z.unknown())).optional(),
    }),
  })),
  usage: z.object({
    prompt_tokens: z.int().nonnegative(), completion_tokens: z.int().nonnegative(), total_tokens: z.int().nonnegative(),
  }).nullable().optional(),
})

export const errors = {
  HUA_GW_INVALID_REQUEST: 400, HUA_GW_AUTH_REQUIRED: 401, HUA_GW_INSUFFICIENT_CREDITS: 402,
  HUA_GW_NOT_ENTITLED: 403, HUA_GW_NOT_FOUND: 404, HUA_GW_KEY_CONFLICT: 409,
  HUA_GW_STREAM_NOT_REPLAYABLE: 409, HUA_GW_EXPIRED: 410, HUA_GW_INPUT_TOO_LARGE: 413,
  HUA_GW_RATE_LIMITED: 429, HUA_GW_UPSTREAM_REJECTED: 502, HUA_GW_DELIVERY_FAILED: 502,
  HUA_GW_ADMISSION_UNAVAILABLE: 503, HUA_GW_PRICE_UNAVAILABLE: 503, HUA_GW_NO_CHANNEL: 503,
  HUA_GW_OUTCOME_UNKNOWN: 503,
} as const
export type ErrorCode = keyof typeof errors
const code = z.enum(Object.keys(errors) as ErrorCode[])
const active = ['held', 'submitting', 'reconciling', 'succeeded', 'failed'] as const
const callStatus = z.enum([...active, 'streaming', 'interrupted'])
const taskStatus = z.enum([...active, 'running', 'transferring', 'cancelled'])
const usage = z.union([
  z.object({ input_tokens: amount, cached_tokens: amount, output_tokens: amount }),
  z.object({ images: amount }), z.object({ milliseconds: amount }),
])
const reservation = { held_amount: amount, price_version: positive }
const billing = z.discriminatedUnion('state', [
  z.object({ ...reservation, state: z.literal('held'), charged_amount: z.null(), usage: z.null() }),
  z.object({ ...reservation, state: z.literal('settled'), charged_amount: amount, usage }),
  z.object({ ...reservation, state: z.literal('released'), charged_amount: z.literal('0'), usage: z.null() }),
])
const record = { id: uuid, billing, error_code: code.optional() }

export const gatewaySchemas = {
  ChatRequest: chat,
  ChatChunk: chunk,
  ChatEvent: z.union([chunk, z.strictObject({ code, retryable: z.boolean(), call_id: uuid })]),
  ChatCall: z.object({ ...record, status: callStatus }),
  MediaInputRequest: upload,
  MediaInput: z.object({ input_id: uuid, put_url: url, expires_at: expiry }),
  MediaTaskRequest: submit,
  MediaTask: z.object({
    ...record, ...media, status: taskStatus,
    outputs: z.array(z.object({ ...file, expires_at: expiry, download_url: url.optional() })),
  }),
  GatewayError: z.object({
    code, message: text, retryable: z.boolean(),
    details: z.object({ id: uuid.optional(), status: z.union([callStatus, taskStatus]).optional() }).optional(),
  }),
}
export type MediaTask = z.infer<typeof gatewaySchemas.MediaTask>
export type ChatCall = z.infer<typeof gatewaySchemas.ChatCall>
