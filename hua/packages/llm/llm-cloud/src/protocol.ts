/** 云端网关对话调用快照、SSE 解析器与可控的内存态网关 fake（CLD-CLIENT §3.4、§8、§10）。 */

import { createHash } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { AttachmentId, ImageAttachmentRef, RequestImageAttachment } from '@deepseek-ai/dsh-attachment/types'
import {
  LlmError,
  requestImageHandleText,
  type ContentBlock,
  type FinishReason,
  type ImageAttachmentAccessResolver,
  type ImageBlock,
  type ProviderRequestId,
  type RequestMessage,
  type StreamChunk,
  type TokenUsage,
  type ToolCallId,
} from '@deepseek-ai/dsh-llm'
import {
  CloudHttpError,
  type AccountBinding,
  type CloudAccess,
  type CloudChatMessagePayload,
  type CloudChatRequestBody,
  type CloudOperation,
} from '@hua/account'
import {
  CloudAmountSchema,
  CloudPositiveAmountSchema,
  GatewayBillingSnapshotSchema,
  GatewayCallStatusSchema,
  GatewayErrorCodeSchema,
  type GatewayBillingSnapshot,
  type GatewayCallStatus,
  type GatewayErrorCode,
} from '@hua/contracts'
import { UUID_V7_PATTERN, uuidv7 } from '@hua/ids'
import { z } from 'zod'

export { HUA_CLOUD_LLM_PROVIDER } from '@hua/connections'

/** 模型接受的图片上限，与网关对该模型的限制一致。 */
export interface CloudImageLimits {
  /** 单次请求的图片张数，重复引用逐次计数。 */
  readonly maxImages: number
  /** 图片长边像素。 */
  readonly maxEdge: number
  /** 单张图片编码后的字节数，不含 base64 膨胀。 */
  readonly maxBytes: number
}

/** 已验签目录向 `hua-cloud` 提供的公开对话模型条目。 */
export interface CloudLlmCatalogModel {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly contextWindow?: number
  readonly defaultMaxTokens?: number
  /** 仅看图模型提供。缺少时按纯文字模型处理。 */
  readonly images?: CloudImageLimits
}

/** `GET /v1/chat/calls/:key` 解码后的脱敏对话账务回执（不含提示词或回复正文）。 */
export interface CloudChatCallSnapshot {
  readonly id: string
  readonly status: GatewayCallStatus
  readonly billing: GatewayBillingSnapshot
  readonly errorCode?: GatewayErrorCode
}

const wireCallBillingSchema = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('held'),
    held_amount: CloudAmountSchema,
    price_version: CloudPositiveAmountSchema,
    charged_amount: z.null(),
    usage: z.null(),
  }),
  z.object({
    state: z.literal('settled'),
    held_amount: CloudAmountSchema,
    price_version: CloudPositiveAmountSchema,
    charged_amount: CloudAmountSchema,
    usage: z.object({
      input_tokens: CloudAmountSchema,
      cached_tokens: CloudAmountSchema,
      output_tokens: CloudAmountSchema,
    }),
  }),
  z.object({
    state: z.literal('released'),
    held_amount: CloudAmountSchema,
    price_version: CloudPositiveAmountSchema,
    charged_amount: z.literal('0'),
    usage: z.null(),
  }),
])

const wireChatCallSchema = z.object({
  id: z.string().regex(UUID_V7_PATTERN),
  status: GatewayCallStatusSchema,
  billing: wireCallBillingSchema,
  error_code: GatewayErrorCodeSchema.optional(),
})

/** 网关不约束工具增量的字段；部分上游在续片中以空串或 null 表示「本片未提供」。 */
const providedText = z.string().nullish().transform(value => value || undefined)

const wireChunkSchema = z.object({
  id: z.string().min(1),
  object: z.literal('chat.completion.chunk'),
  created: z.number().int().nonnegative(),
  model: z.string().min(1),
  choices: z.array(z.object({
    index: z.number().int().nonnegative(),
    finish_reason: z.string().nullable(),
    delta: z.object({
      role: z.literal('assistant').optional(),
      content: z.string().nullable().optional(),
      tool_calls: z.array(z.object({
        index: z.number().int().nonnegative().nullish(),
        id: providedText,
        function: z.object({
          name: providedText,
          arguments: z.string().nullish(),
        }).nullish(),
      })).optional(),
    }),
  })),
  usage: z.object({
    prompt_tokens: z.number().int().nonnegative(),
    completion_tokens: z.number().int().nonnegative(),
    total_tokens: z.number().int().nonnegative(),
    prompt_tokens_details: z.object({
      cached_tokens: z.number().int().nonnegative().optional(),
    }).optional(),
  }).nullable().optional(),
})

const wireErrorEventSchema = z.strictObject({
  code: GatewayErrorCodeSchema,
  retryable: z.boolean(),
  call_id: z.string().regex(UUID_V7_PATTERN),
})

/**
 * 将 `GET /v1/chat/calls/:key` JSON 响应解析为脱敏的 {@link CloudChatCallSnapshot}。
 * @param payload - 网关返回的原始 JSON。
 * @returns 经过校验的调用账务状态快照。
 */
export function parseCloudChatCallFromWire(payload: unknown): CloudChatCallSnapshot {
  const parsed = wireChatCallSchema.parse(payload)
  const billing: GatewayBillingSnapshot = parsed.billing.state === 'settled'
    ? GatewayBillingSnapshotSchema.parse({
        state: 'settled',
        heldAmount: parsed.billing.held_amount,
        priceVersion: parsed.billing.price_version,
        chargedAmount: parsed.billing.charged_amount,
        usage: {
          inputTokens: parsed.billing.usage.input_tokens,
          cachedTokens: parsed.billing.usage.cached_tokens,
          outputTokens: parsed.billing.usage.output_tokens,
        },
      })
    : GatewayBillingSnapshotSchema.parse({
        state: parsed.billing.state,
        heldAmount: parsed.billing.held_amount,
        priceVersion: parsed.billing.price_version,
        chargedAmount: parsed.billing.charged_amount,
        usage: null,
      })
  return {
    id: parsed.id,
    status: parsed.status,
    billing,
    ...(parsed.error_code === undefined ? {} : { errorCode: parsed.error_code }),
  }
}

/** 序列化图片所需的请求版本与路径解析。 */
export interface CloudChatImages {
  /** 每个附件按模型上限生成的请求图片。 */
  readonly versions: ReadonlyMap<AttachmentId, RequestImageAttachment>
  /** 查询模型工具可读取的原图路径。 */
  readonly resolveAccess: ImageAttachmentAccessResolver
}

type WirePart = Readonly<Record<string, unknown>>

/**
 * 提取一条消息可发送的文字。推理、工具调用与工具变更块不属于正文，由各自字段或 `tools` 表达；
 * 其他无法发送的内容必须在付费请求发出前报错，不能丢弃。
 */
function textParts(content: readonly ContentBlock[], role: string): string[] {
  const parts: string[] = []
  for (const block of content) {
    switch (block.type) {
      case 'text':
        parts.push(block.text)
        break
      case 'reasoning':
      case 'tool-call':
      case 'tool-addition':
      case 'tool-removal':
        break
      default:
        throw new LlmError(`Hua Cloud chat cannot send ${block.type} content in a ${role} message`, 'UNSUPPORTED_CONTENT')
    }
  }
  return parts
}

/** 读取一张图片的请求版本，并生成让模型辨认它的说明文字。 */
function imageHandle(ref: ImageAttachmentRef, images: CloudChatImages): { readonly text: string; readonly version: RequestImageAttachment } {
  const version = images.versions.get(ref.attachmentId)
  if (!version) throw new LlmError('Hua Cloud chat image was not prepared', 'UNSUPPORTED_CONTENT')
  return { text: requestImageHandleText(ref, version, images.resolveAccess(ref)), version }
}

/** 一张图片的说明文字与内联数据。 */
function imageParts(block: ImageBlock, images: CloudChatImages): WirePart[] {
  const { text, version } = imageHandle(block.attachment, images)
  const data = Buffer.from(version.data).toString('base64')
  return [
    { type: 'text', text },
    { type: 'image_url', image_url: { url: `data:${version.mediaType};base64,${data}` } },
  ]
}

/** 保持图文顺序。没有图片的消息仍发送字符串。 */
function userContent(content: readonly ContentBlock[], images: CloudChatImages | undefined): string | WirePart[] {
  if (!images || !content.some(block => block.type === 'image')) return textParts(content, 'user').join('\n')
  return content.flatMap(block => block.type === 'image'
    ? imageParts(block, images)
    : textParts([block], 'user').map(text => ({ type: 'text', text })))
}

/**
 * 将 harness 会话消息序列转换为网关 `ChatRequest.messages` JSON 载荷。
 * 工具消息只能携带文字，其中的图片在这组工具结果之后以一条 user 消息发送。
 * 文件应已由 `ctx.llm` 投影为文字；仍含文件，或含图片却未提供 `images` 时抛出 `UNSUPPORTED_CONTENT`。
 * @param system - 可选的顶层 system 提示词。
 * @param messages - 会话消息与单轮用户输入列表，已移出的图片须先换成说明文字。
 * @param images - 已生成的请求图片，纯文字请求省略。
 * @returns 可直接序列化发送给 `/v1/chat/completions` 的消息数组。
 */
export function serializeCloudChatMessages(
  system: string | undefined,
  messages: readonly RequestMessage[],
  images?: CloudChatImages,
): readonly CloudChatMessagePayload[] {
  const out: CloudChatMessagePayload[] = []
  let toolImages: WirePart[] = []
  const flushToolImages = (): void => {
    if (toolImages.length === 0) return
    out.push({ role: 'user', content: [{ type: 'text', text: 'Images from the tool results above:' }, ...toolImages] })
    toolImages = []
  }
  if (system !== undefined && system.length > 0) {
    out.push({ role: 'system', content: system })
  }
  for (const message of messages) {
    if (message.role !== 'tool') flushToolImages()
    switch (message.role) {
      case 'system':
      case 'developer':
        out.push({ role: message.role, content: textParts(message.content, message.role).join('\n') })
        break
      case 'user':
        out.push({ role: 'user', content: userContent(message.content, images) })
        break
      case 'assistant': {
        const parts = textParts(message.content, message.role)
        const toolCalls = message.content
          .filter(block => block.type === 'tool-call')
          .map(block => ({
            id: String(block.id),
            type: 'function',
            function: { name: block.name, arguments: block.arguments },
          }))
        out.push({
          role: 'assistant',
          content: parts.length > 0 ? parts.join('') : null,
          ...(toolCalls.length === 0 ? {} : { tool_calls: toolCalls }),
        })
        break
      }
      case 'tool': {
        const parts = message.content.flatMap((block) => {
          if (block.type !== 'image' || !images) return textParts([block], 'tool')
          toolImages.push(...imageParts(block, images))
          return [imageHandle(block.attachment, images).text]
        })
        out.push({ role: 'tool', tool_call_id: String(message.toolCallId), content: parts.join('\n') })
        break
      }
    }
  }
  flushToolImages()
  return out
}

function mapFinishReason(raw: string | null, sawToolCall: boolean): FinishReason {
  if (raw === 'tool_calls' || (raw === 'stop' && sawToolCall)) return { kind: 'tool-calls' }
  if (raw === 'length' || raw === 'max_tokens') return { kind: 'max-tokens' }
  return { kind: 'stop' }
}

function raiseGatewayFailure(code: string, callId: string | undefined, status?: number): never {
  throw LlmError.fromFailure({
    code,
    message: code,
    ...(status === undefined ? {} : { status }),
    ...(callId === undefined ? {} : { requestId: brandString<ProviderRequestId>(callId) }),
  })
}

interface ActiveToolSlot {
  readonly blockIndex: number
  id: ToolCallId
  name: string
  argumentsText: string
}

/**
 * 解析网关 `/v1/chat/completions` 的 `text/event-stream` 字节流为有序 {@link StreamChunk}。
 * 只有同时收到结束帧和 `data: [DONE]` 才正常完成；提前断流、缺帧或错误帧都会抛出结构化 `LlmError`。
 * @param body - 响应字节流。
 * @param callId - 响应头 `X-Hua-Call-Id`（若存在）。
 * @param signal - 调用取消信号。
 * @returns 符合 `LlmAdapter.stream` 契约的块流。
 */
export async function* parseCloudChatSse(
  body: ReadableStream<Uint8Array>,
  callId: string | undefined,
  signal?: AbortSignal,
): AsyncIterable<StreamChunk> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let nextBlockIndex = 0
  let textBlockIndex: number | null = null
  let accumulatedText = ''
  const toolSlots = new Map<number, ActiveToolSlot>()
  let finishReason: FinishReason | null = null
  let finalUsage: TokenUsage | null = null

  const abortListener = (): void => {
    void reader.cancel(signal?.reason).catch((_cancelFailed: unknown) => {
      // Aborted stream cleanup cannot alter the cancellation reason.
    })
  }
  signal?.addEventListener('abort', abortListener, { once: true })

  const closeOpenBlocks = function* (): Generator<StreamChunk> {
    if (textBlockIndex !== null) {
      yield { type: 'block-end', index: textBlockIndex, block: { type: 'text', text: accumulatedText } }
      textBlockIndex = null
    }
    for (const slot of toolSlots.values()) {
      yield {
        type: 'block-end',
        index: slot.blockIndex,
        block: {
          type: 'tool-call',
          id: slot.id,
          name: slot.name || 'tool',
          arguments: slot.argumentsText,
        },
      }
    }
    toolSlots.clear()
  }

  /** 处理一帧数据；收到 `[DONE]` 时返回 true。 */
  const processEventData = function* (data: string): Generator<StreamChunk, boolean> {
    if (data === '[DONE]') return true
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(data)
    } catch {
      raiseGatewayFailure('HUA_GW_OUTCOME_UNKNOWN', callId)
    }
    const errEvent = wireErrorEventSchema.safeParse(parsedJson)
    if (errEvent.success) {
      raiseGatewayFailure(errEvent.data.code, errEvent.data.call_id)
    }
    const chunkResult = wireChunkSchema.safeParse(parsedJson)
    if (!chunkResult.success) {
      raiseGatewayFailure('HUA_GW_OUTCOME_UNKNOWN', callId)
    }
    const chunk = chunkResult.data
    for (const choice of chunk.choices) {
      const contentDelta = choice.delta.content
      if (typeof contentDelta === 'string' && contentDelta.length > 0) {
        if (textBlockIndex === null) {
          textBlockIndex = nextBlockIndex++
          accumulatedText = ''
          yield { type: 'block-start', index: textBlockIndex, blockType: 'text' }
        }
        accumulatedText += contentDelta
        yield { type: 'text-delta', index: textBlockIndex, text: contentDelta }
      }
      if (choice.delta.tool_calls) {
        if (textBlockIndex !== null) {
          yield { type: 'block-end', index: textBlockIndex, block: { type: 'text', text: accumulatedText } }
          textBlockIndex = null
        }
        for (const [offset, tc] of choice.delta.tool_calls.entries()) {
          const slotKey = tc.index ?? offset
          let slot = toolSlots.get(slotKey)
          const argsDelta = tc.function?.arguments ?? ''
          const nameDelta = tc.function?.name
          if (!slot) {
            const id = brandString<ToolCallId>(tc.id ?? `call_${slotKey}`)
            slot = {
              blockIndex: nextBlockIndex++,
              id,
              name: nameDelta ?? '',
              argumentsText: argsDelta,
            }
            toolSlots.set(slotKey, slot)
            yield { type: 'block-start', index: slot.blockIndex, blockType: 'tool-call' }
            yield {
              type: 'tool-call-delta',
              index: slot.blockIndex,
              id: slot.id,
              ...(nameDelta === undefined ? {} : { name: nameDelta }),
              argumentsDelta: argsDelta,
            }
          } else {
            if (tc.id !== undefined) slot.id = brandString<ToolCallId>(tc.id)
            if (nameDelta !== undefined) slot.name = nameDelta
            slot.argumentsText += argsDelta
            yield {
              type: 'tool-call-delta',
              index: slot.blockIndex,
              id: slot.id,
              ...(nameDelta === undefined ? {} : { name: nameDelta }),
              argumentsDelta: argsDelta,
            }
          }
        }
      }
      if (choice.finish_reason !== null) {
        finishReason = mapFinishReason(choice.finish_reason, toolSlots.size > 0)
      }
    }
    if (chunk.usage) {
      const cached = chunk.usage.prompt_tokens_details?.cached_tokens ?? 0
      const uncachedInput = Math.max(0, chunk.usage.prompt_tokens - cached)
      finalUsage = {
        inputTokens: uncachedInput,
        outputTokens: chunk.usage.completion_tokens,
        totalTokens: chunk.usage.total_tokens,
        ...(cached > 0 ? { cacheReadTokens: cached } : {}),
      }
    }
    return false
  }

  const completeStream = function* (): Generator<StreamChunk> {
    if (finishReason === null) raiseGatewayFailure('HUA_GW_OUTCOME_UNKNOWN', callId)
    yield* closeOpenBlocks()
    if (finalUsage !== null) yield { type: 'usage', usage: finalUsage }
    yield { type: 'finish', reason: finishReason }
  }

  try {
    let sawDone = false
    while (!sawDone) {
      signal?.throwIfAborted()
      const { value, done } = await reader.read()
      signal?.throwIfAborted()
      if (done) {
        buffer += decoder.decode()
        break
      }
      buffer += decoder.decode(value, { stream: true })
      let boundary = buffer.indexOf('\n\n')
      while (boundary !== -1) {
        const rawEvent = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        const dataLines: string[] = []
        for (const line of rawEvent.split(/\r?\n/)) {
          if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart())
          }
        }
        if (dataLines.length > 0) {
          sawDone = yield* processEventData(dataLines.join('\n'))
          if (sawDone) break
        }
        boundary = buffer.indexOf('\n\n')
      }
    }
    if (!sawDone && buffer.trim().length > 0) {
      const dataLines = buffer
        .split(/\r?\n/)
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).trimStart())
      if (dataLines.length > 0) sawDone = yield* processEventData(dataLines.join('\n'))
    }
    if (!sawDone) raiseGatewayFailure('HUA_GW_OUTCOME_UNKNOWN', callId)
    yield* completeStream()
  } finally {
    signal?.removeEventListener('abort', abortListener)
    reader.releaseLock()
  }
}

/** `FakeCloudChatGateway` 模拟的单轮流式场景配置。 */
export type FakeChatStreamScenario =
  | {
    readonly kind: 'succeeded'
    readonly textPackets?: readonly string[]
    readonly toolCall?: {
      readonly id: string
      readonly name: string
      readonly argumentPackets: readonly string[]
    }
    readonly inputTokens?: number
    readonly cachedTokens?: number
    readonly outputTokens?: number
    readonly splitEveryBytes?: number
  }
  | { readonly kind: 'drop_before_first_frame'; readonly statusOnLookup?: 'reconciling' | 'interrupted' }
  | { readonly kind: 'drop_mid_stream'; readonly partialText: string; readonly statusOnLookup?: 'interrupted' | 'reconciling' }
  | { readonly kind: 'error_frame'; readonly code: GatewayErrorCode; readonly retryable?: boolean }
  | { readonly kind: 'http_error'; readonly code: GatewayErrorCode; readonly status: number; readonly retryable?: boolean }

interface StoredFakeChatCall {
  readonly accountId: string
  readonly fingerprint: string
  snapshot: CloudChatCallSnapshot
}

function digestChatRequest(body: CloudChatRequestBody): string {
  return createHash('sha256').update(JSON.stringify(body)).digest('hex')
}

function toWireCall(snapshot: CloudChatCallSnapshot): Record<string, unknown> {
  const billing = snapshot.billing.state === 'settled'
    ? {
        state: 'settled',
        held_amount: snapshot.billing.heldAmount,
        price_version: snapshot.billing.priceVersion,
        charged_amount: snapshot.billing.chargedAmount,
        usage: 'inputTokens' in snapshot.billing.usage
          ? {
              input_tokens: snapshot.billing.usage.inputTokens,
              cached_tokens: snapshot.billing.usage.cachedTokens,
              output_tokens: snapshot.billing.usage.outputTokens,
            }
          : { input_tokens: '0', cached_tokens: '0', output_tokens: '0' },
      }
    : {
        state: snapshot.billing.state,
        held_amount: snapshot.billing.heldAmount,
        price_version: snapshot.billing.priceVersion,
        charged_amount: snapshot.billing.chargedAmount,
        usage: null,
      }
  return {
    id: snapshot.id,
    status: snapshot.status,
    billing,
    ...(snapshot.errorCode === undefined ? {} : { error_code: snapshot.errorCode }),
  }
}

/**
 * 内存态云端 AI 对话网关 fake：对齐 `cloud/openapi/gateway.json` 的幂等防重放、跨包 SSE、
 * `X-Hua-Call-Id`、断流不重放与 `GET /v1/chat/calls/:key` 按键查账语义。
 */
export class FakeCloudChatGateway {
  scenario: FakeChatStreamScenario = {
    kind: 'succeeded',
    textPackets: ['你好，', '我是 Hua 云端助手。'],
    inputTokens: 12,
    cachedTokens: 2,
    outputTokens: 6,
  }
  readonly receivedHeaders: Readonly<Record<string, string>>[] = []
  readonly submissions: { readonly accountId: string; readonly idempotencyKey: string; readonly callId: string }[] = []
  private readonly calls = new Map<string, StoredFakeChatCall>()

  constructor(private readonly now: () => number = Date.now) {}

  /** 读取网关内部已受理的冻结/结算记录数量。 */
  get reservationCount(): number {
    return this.submissions.length
  }

  /** 作为 `createFakeCloudAccess` 的响应器处理 `streamChat` 与 `getChatCall` 操作。 */
  respond(binding: Pick<AccountBinding, 'accountId'>, operation: CloudOperation, signal: AbortSignal): Promise<Response> {
    return new Promise(resolve => { resolve(this.handle(binding, operation, signal)) })
  }

  private handle(binding: Pick<AccountBinding, 'accountId'>, operation: CloudOperation, signal: AbortSignal): Response {
    signal.throwIfAborted()
    const accountId = String(binding.accountId)
    if (operation.name === 'getChatCall') {
      const record = this.calls.get(`${accountId}/${operation.idempotencyKey}`)
      if (!record) {
        return Response.json(
          { code: 'HUA_GW_NOT_FOUND', message: 'HUA_GW_NOT_FOUND', retryable: false },
          { status: 404 },
        )
      }
      return Response.json(toWireCall(record.snapshot))
    }
    if (operation.name !== 'streamChat') {
      throw new CloudHttpError('HUA_GW_INVALID_REQUEST', 400)
    }

    const index = `${accountId}/${operation.idempotencyKey}`
    const fingerprint = digestChatRequest(operation.body)
    const prior = this.calls.get(index)
    if (prior) {
      if (prior.fingerprint !== fingerprint) {
        return Response.json(
          { code: 'HUA_GW_KEY_CONFLICT', message: 'HUA_GW_KEY_CONFLICT', retryable: false },
          { status: 409 },
        )
      }
      return Response.json(
        {
          code: 'HUA_GW_STREAM_NOT_REPLAYABLE',
          message: 'HUA_GW_STREAM_NOT_REPLAYABLE',
          retryable: false,
          details: { id: prior.snapshot.id, status: prior.snapshot.status },
        },
        { status: 409 },
      )
    }

    const current = this.scenario
    if (current.kind === 'http_error') {
      return Response.json(
        { code: current.code, message: current.code, retryable: current.retryable ?? false },
        { status: current.status },
      )
    }

    const callId = uuidv7(this.now())
    this.receivedHeaders.push({ ...(operation.attributionHeaders ?? {}), 'Idempotency-Key': operation.idempotencyKey })
    this.submissions.push({ accountId, idempotencyKey: operation.idempotencyKey, callId })

    const heldBilling: GatewayBillingSnapshot = {
      state: 'held',
      heldAmount: '500',
      priceVersion: '1',
      chargedAmount: null,
      usage: null,
    }

    if (current.kind === 'drop_before_first_frame') {
      const lookupStatus = current.statusOnLookup ?? 'reconciling'
      this.calls.set(index, {
        accountId,
        fingerprint,
        snapshot: {
          id: callId,
          status: lookupStatus,
          billing: heldBilling,
          errorCode: 'HUA_GW_OUTCOME_UNKNOWN',
        },
      })
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.close()
        },
      }), {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream', 'X-Hua-Call-Id': callId },
      })
    }

    const created = Math.floor(this.now() / 1000)
    const base = { id: callId, object: 'chat.completion.chunk', created, model: operation.body.model }
    const ssePayloads: string[] = []

    if (current.kind === 'drop_mid_stream') {
      const lookupStatus = current.statusOnLookup ?? 'interrupted'
      this.calls.set(index, {
        accountId,
        fingerprint,
        snapshot: {
          id: callId,
          status: lookupStatus,
          billing: lookupStatus === 'interrupted'
            ? {
                state: 'settled',
                heldAmount: '500',
                priceVersion: '1',
                chargedAmount: '120',
                usage: { inputTokens: '10', cachedTokens: '0', outputTokens: '2' },
              }
            : heldBilling,
        },
      })
      ssePayloads.push(`data: ${JSON.stringify({
        ...base,
        choices: [{ index: 0, delta: { role: 'assistant', content: current.partialText }, finish_reason: null }],
      })}\n\n`)
    } else if (current.kind === 'error_frame') {
      this.calls.set(index, {
        accountId,
        fingerprint,
        snapshot: {
          id: callId,
          status: 'reconciling',
          billing: heldBilling,
          errorCode: current.code,
        },
      })
      ssePayloads.push(`data: ${JSON.stringify({
        code: current.code,
        retryable: current.retryable ?? false,
        call_id: callId,
      })}\n\n`)
    } else {
      const inputTokens = current.inputTokens ?? 10
      const cachedTokens = current.cachedTokens ?? 0
      const outputTokens = current.outputTokens ?? 5
      this.calls.set(index, {
        accountId,
        fingerprint,
        snapshot: {
          id: callId,
          status: 'succeeded',
          billing: {
            state: 'settled',
            heldAmount: '500',
            priceVersion: '1',
            chargedAmount: String((inputTokens + outputTokens) * 10),
            usage: {
              inputTokens: String(inputTokens),
              cachedTokens: String(cachedTokens),
              outputTokens: String(outputTokens),
            },
          },
        },
      })
      for (const piece of current.textPackets ?? []) {
        ssePayloads.push(`data: ${JSON.stringify({
          ...base,
          choices: [{ index: 0, delta: { content: piece }, finish_reason: null }],
        })}\n\n`)
      }
      if (current.toolCall) {
        for (const [idx, argPiece] of current.toolCall.argumentPackets.entries()) {
          ssePayloads.push(`data: ${JSON.stringify({
            ...base,
            choices: [{
              index: 0,
              delta: {
                tool_calls: [{
                  index: 0,
                  ...(idx === 0 ? { id: current.toolCall.id } : {}),
                  function: {
                    ...(idx === 0 ? { name: current.toolCall.name } : {}),
                    arguments: argPiece,
                  },
                }],
              },
              finish_reason: null,
            }],
          })}\n\n`)
        }
      }
      ssePayloads.push(`data: ${JSON.stringify({
        ...base,
        choices: [{ index: 0, delta: {}, finish_reason: current.toolCall ? 'tool_calls' : 'stop' }],
      })}\n\n`)
      ssePayloads.push(`data: ${JSON.stringify({
        ...base,
        choices: [],
        usage: {
          prompt_tokens: inputTokens,
          completion_tokens: outputTokens,
          total_tokens: inputTokens + outputTokens,
          ...(cachedTokens > 0 ? { prompt_tokens_details: { cached_tokens: cachedTokens } } : {}),
        },
      })}\n\n`)
      ssePayloads.push('data: [DONE]\n\n')
    }

    const encoded = new TextEncoder().encode(ssePayloads.join(''))
    const step = current.kind === 'succeeded' && current.splitEveryBytes !== undefined && current.splitEveryBytes > 0
      ? current.splitEveryBytes
      : encoded.byteLength || 1

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let offset = 0; offset < encoded.byteLength; offset += step) {
          if (signal.aborted) {
            controller.error(signal.reason)
            return
          }
          controller.enqueue(encoded.subarray(offset, Math.min(encoded.byteLength, offset + step)))
        }
        controller.close()
      },
    })

    return new Response(stream, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream', 'X-Hua-Call-Id': callId },
    })
  }
}

/** 构造一套自包含的内存态 `CloudAccess` + `FakeCloudChatGateway` 辅助桩。 */
export interface FakeCloudChatTransportBundle {
  readonly gateway: FakeCloudChatGateway
  readonly respondFor: (account: CloudAccess) => (operation: CloudOperation, signal: AbortSignal) => Promise<Response>
}

/**
 * 创建与 `createFakeCloudAccess` 配合的内存态对话网关绑定函数。
 * @param now - 可选时钟。
 * @returns 内存网关实例与响应委托构造器。
 */
export function createFakeCloudChatBundle(now: () => number = Date.now): FakeCloudChatTransportBundle {
  const gateway = new FakeCloudChatGateway(now)
  return {
    gateway,
    respondFor: account => (operation, signal) => {
      const binding = account.current()
      if (!binding) throw new CloudHttpError('HUA_GW_AUTH_REQUIRED', 401)
      return gateway.respond(binding, operation, signal)
    },
  }
}
