import { createHash } from 'node:crypto'
import type { ModelMessage } from 'ai'
import type { ModelRequestLimits } from '@mina/contracts/schemas/model-call'
import { estimateTokens, limitModelRequest } from './request-budget'

export type NativeToolSpec = { name: string; description: string; inputSchema: Record<string, unknown> }
type ModelInput = {
  system: string
  messages: ModelMessage[]
  tools?: readonly NativeToolSpec[]
  toolChoice?: 'auto' | 'required'
}

/** Where a request's size comes from, in characters; media parts are counted. */
export const requestComposition = (system: string, messages: readonly ModelMessage[], tools?: readonly unknown[]) => {
  const total = { system: system.length, messages: 0, toolCalls: 0, toolResults: 0, tools: tools?.length ? JSON.stringify(tools).length : 0, media: 0 }
  for (const message of messages) {
    if (typeof message.content === 'string') { total.messages += message.content.length; continue }
    for (const part of message.content as ReadonlyArray<Record<string, unknown>>) {
      if (part.type === 'text') total.messages += String(part.text ?? '').length
      else if (part.type === 'tool-call') total.toolCalls += JSON.stringify(part.input ?? part.args ?? null).length
      else if (part.type === 'tool-result') total.toolResults += JSON.stringify(part.output ?? null).length
      else if (part.type === 'image' || part.type === 'file') total.media += 1
      else if (part.type === 'reasoning') total.messages += String(part.text ?? '').length
    }
  }
  return total
}


/** Media cost depends on model, format, duration and detail. This is a planning allowance only.
 * Never stringify a buffer, data URI or signed media URL as if it were ordinary text. */
const MEDIA_ALLOWANCE = 1024

export function measureModelInput({ system, messages, tools, toolChoice }: ModelInput) {
  const composition = requestComposition(system, messages, tools)
  // A fixed token allowance must not make distinct footage interchangeable. Digest each
  // part separately in order. Binary inputs never pass through JSON or the text counter.
  const mediaDigests: string[] = []
  const text = system + JSON.stringify(messages.map(message => typeof message.content === 'string' ? message : ({
    role: message.role, content: message.content.map(part => {
      if (part.type !== 'image' && part.type !== 'file') return part
      const data = part.type === 'image' ? part.image : part.data
      const bytes = data instanceof URL ? data.href : data instanceof ArrayBuffer ? new Uint8Array(data) : data
      mediaDigests.push(createHash('sha256').update(bytes).digest('hex'))
      return { type: part.type, mediaType: part.mediaType, ...(part.type === 'file' && part.filename ? { filename: part.filename } : {}) }
    }),
  }))) + (tools?.length ? JSON.stringify({ tools, toolChoice: toolChoice ?? 'auto' }) : '')
  const hash = createHash('sha256').update(text)
  if (mediaDigests.length) hash.update(JSON.stringify(mediaDigests))
  return { requestCharacters: text.length, estimatedInputTokens: estimateTokens(text) + 512 + composition.media * MEDIA_ALLOWANCE,
    composition, fingerprint: hash.digest('hex') }
}

/** A single provider-bound request. Receipts store measurements and digests only.
 * Validation stays inside the attempt so a rejected preflight is recorded as not sent. */
export function prepareModelRequest(input: ModelInput & {
  provider: string
  model: string
  limits?: ModelRequestLimits
  maxOutputTokens?: number
}) {
  const { limits, maxOutputTokens, ...request } = input
  const measurement = measureModelInput(request)
  return { ...request, ...measurement, budget: () => limitModelRequest(measurement, limits, maxOutputTokens) }
}

export type PreparedModelRequest = ReturnType<typeof prepareModelRequest>
