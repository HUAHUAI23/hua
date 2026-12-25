import type { ChatRequest, MediaTaskRequest } from '../app.ts'
import { GatewayHttpError } from '../admission/errors.ts'
import type { PriceSpec, Usage } from '../contracts/cloud-api.ts'
import { checkImage, type ImageLimits } from '../llm/images.ts'

/** Operator settings for pricing one logical LLM. */
export type LlmBilling = {
  /** Provider name in the CLD-API price rules. It does not depend on the channel chosen after the freeze. */
  readonly provider: string
  /** Context window. No provider can bill more input than this. */
  readonly contextTokens: number
  /** Tokens the provider adds on its own, such as the tool-use preamble. */
  readonly overheadTokens: number
  /** Omit for a model that cannot read images. Requests with images are then rejected. */
  readonly images?: ImageLimits
}

/** Operator settings for pricing one logical image or video model. */
export type MediaBilling = {
  readonly provider: string
  /** Name of the request parameter holding the image count, or the duration in whole seconds. */
  readonly param: string
  /** Largest accepted value. It is also the limit when the provider chooses the value. */
  readonly max: number
  /**
   * Accepted values of every parameter that affects the unit price, written as strings: `{ resolution: ['720p', '1080p'] }`.
   * Include each parameter used by the CLD-API price rules of the model. Empty when all specifications cost the same.
   */
  readonly spec: Readonly<Record<string, readonly string[]>>
}

/** The provider picks the duration. Matches the smart duration value in the model catalog. */
const AUTOMATIC = -1

function invalid(message: string): never {
  throw new GatewayHttpError('HUA_GW_INVALID_REQUEST', message)
}

/**
 * Whether a chat request carries content other than text.
 * @param request - Validated chat request.
 * @returns True when the channel must accept images.
 */
export function hasImages({ messages }: Pick<ChatRequest, 'messages'>): boolean {
  return messages.some(({ content }) => Array.isArray(content) && content.some(part => part.type !== 'text'))
}

/** Check every image and return their number and the bytes their data takes in the request. */
function measureImages(messages: ChatRequest['messages'], limits: ImageLimits | undefined) {
  let count = 0
  let bytes = 0
  for (const { role, content } of messages) {
    if (!Array.isArray(content)) continue
    for (const part of content) {
      if (part.type === 'text' && typeof part.text === 'string') continue
      if (part.type !== 'image_url') invalid('Unsupported content part')
      if (!limits) invalid('The model does not accept images')
      if (role !== 'user') invalid('Images are only accepted in user messages')
      if (++count > limits.maxImages) {
        throw new GatewayHttpError('HUA_GW_INPUT_TOO_LARGE', `The model accepts at most ${limits.maxImages} images`)
      }
      bytes += checkImage(part, limits)
    }
  }
  return { bytes, tokens: count * (limits?.tokensPerImage ?? 0) }
}

/**
 * Bound the billable tokens of a chat request without a tokenizer.
 * A token covers at least one byte, and the JSON syntax around each message exceeds its framing tokens.
 * An image counts as the configured token limit instead of the bytes of its data.
 * @param request - Validated chat request.
 * @param billing - Settings for the requested model.
 * @returns Input and output token limits. CLD-API applies the higher of the cached and uncached rates.
 */
export function chatLimits(request: ChatRequest, billing: LlmBilling): Usage {
  const { messages, tools, tool_choice, max_tokens } = request
  if (max_tokens > billing.contextTokens) invalid('max_tokens exceeds the context window of the model')
  const images = measureImages(messages, billing.images)
  const text = Buffer.byteLength(JSON.stringify({ messages, tools, tool_choice })) - images.bytes
  return {
    input_tokens: BigInt(Math.min(text + images.tokens + billing.overheadTokens, billing.contextTokens)),
    output_tokens: BigInt(max_tokens),
  }
}

/**
 * Bound the images or milliseconds a media task can deliver.
 * @param request - Validated media task request.
 * @param billing - Settings for the requested model.
 * @returns The requested quantity, or the model maximum when the provider chooses it.
 */
export function mediaLimits(request: MediaTaskRequest, billing: MediaBilling): Usage {
  const requested = Object.hasOwn(request.params, billing.param) ? request.params[billing.param] : undefined
  let quantity = billing.max
  if (requested !== undefined && !(request.kind === 'video' && requested === AUTOMATIC)) {
    if (typeof requested !== 'number' || !Number.isInteger(requested) || requested < 1 || requested > billing.max) {
      invalid(`${billing.param} must be a whole number between 1 and ${billing.max}`)
    }
    quantity = requested
  }
  return request.kind === 'image' ? { images: BigInt(quantity) } : { milliseconds: BigInt(quantity) * 1000n }
}

/**
 * Read the parameters that decide the unit price from a media request.
 * An omitted value is rejected, because the provider's own default would be charged at an unknown price.
 * @param request - Validated media task request.
 * @param billing - Settings for the requested model.
 * @returns The specification to price, or undefined when all specifications cost the same.
 */
export function mediaSpec({ params }: Pick<MediaTaskRequest, 'params'>, { spec }: Pick<MediaBilling, 'spec'>): PriceSpec | undefined {
  const entries = Object.entries(spec).map(([param, values]) => {
    const requested = Object.hasOwn(params, param) ? params[param] : undefined
    const value = values.find(accepted => typeof requested !== 'object' && accepted === String(requested))
    if (requested === undefined || value === undefined) invalid(`${param} must be one of ${values.join(', ')}`)
    return [param, value] as const
  })
  return entries.length ? Object.fromEntries(entries) : undefined
}
