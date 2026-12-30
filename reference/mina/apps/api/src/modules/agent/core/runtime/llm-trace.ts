import type { PromptSource } from '@mina/contracts/modules/market'
import type { ModelMessage } from 'ai'
import type { ModelCallDiagnostics } from '@mina/contracts/schemas/model-call'
import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type { LlmCallPurpose, LlmTraceMessage, LlmTraceMessagePart } from '@mina/contracts/modules/agent/llm-trace'
import type { CredentialSource } from '@mina/contracts/modules/ai-credentials'

/**
 * Everything worth keeping about one model call: the full request
 * (system + serialized messages), the response text, token usage and
 * timing. One row per call, including failed ones.
 */
export interface LlmCallTraceRecord {
  visibility?: 'user' | 'platform_restricted'
  knowledgeContextSnapshotId?: string
  callId?: string
  /** Accounting-only. Must not be copied into the retained provider payload or a client response. */
  origin?: import('../../../../lib/ai/model-call-budget').ModelCallOrigin
  promptSource?: PromptSource
  accountId: string
  attempt: number
  chainKey?: ChainKey
  credentialSource?: CredentialSource
  credentialVersionId?: string
  durationMs: number
  errorCode?: string
  errorMessage?: string
  /** The failure's text is Mina's own (a quota, a classification), not an upstream's, so it is kept as written. */
  errorOrigin?: 'application'
  finishReason?: string
  diagnostics?: ModelCallDiagnostics
  finishedAt: Date
  inputTokens?: number
  messageId: string
  modelId?: string
  outputTokens?: number
  providerName: string
  purpose: LlmCallPurpose
  requestMessages: LlmTraceMessage[]
  requestSystem: string
  responseText: string
  runId: string
  startedAt: Date
  stepId: string
  threadId: string
  totalTokens?: number
}

/**
 * Durable reservations and completed results are required before proceeding.
 * Failed-call diagnostics may be best effort; billing failures still propagate.
 */
export interface LlmCallTraceRecorder {
  canUseKnowledgeModels?(accountId: string): Promise<boolean>
  findCompleted?(input: { accountId: string; runId: string; threadId?: string; requestHash: string }): Promise<string | undefined>
  begin?(record: LlmCallTraceRecord): Promise<void>
  record(record: LlmCallTraceRecord): Promise<void>
}

const binarySize = (value: unknown): number | undefined => {
  if (value instanceof Uint8Array) {
    return value.byteLength
  }
  if (value instanceof ArrayBuffer) {
    return value.byteLength
  }
  if (typeof value === 'string') {
    return value.length
  }
  return undefined
}

/** A tool result kept in the trace up to this many characters; its full length is noted. */
const TRACE_TOOL_RESULT_CHARS = 4_000

const serializeContentPart = (part: Record<string, unknown>): LlmTraceMessagePart => {
  const type = typeof part.type === 'string' ? part.type : 'unknown'
  if (type === 'text' && typeof part.text === 'string') {
    return { type, text: part.text }
  }
  // Tool calls and results are text the model read; the trace keeps them so a request can be read back.
  if (type === 'tool-call') {
    return { type, text: JSON.stringify({ tool: part.toolName, id: part.toolCallId, input: part.input ?? part.args }) }
  }
  if (type === 'tool-result') {
    const output = part.output as { type?: string; value?: unknown } | undefined
    const text = typeof output?.value === 'string' ? output.value : JSON.stringify(output?.value ?? output ?? null)
    return { type, text: `${String(part.toolName ?? '')} ${String(part.toolCallId ?? '')}\n${text.slice(0, TRACE_TOOL_RESULT_CHARS)}`,
      ...(text.length > TRACE_TOOL_RESULT_CHARS ? { note: `tool result of ${text.length} characters; the first ${TRACE_TOOL_RESULT_CHARS} are kept` } : {}) }
  }
  const payload = type === 'image' ? part.image : type === 'file' ? part.data : undefined
  const size = binarySize(payload)
  const mediaType = typeof part.mediaType === 'string' ? part.mediaType : undefined
  return {
    type,
    ...(mediaType ? { mediaType } : {}),
    note: payload instanceof URL
      ? 'binary content by URL (omitted)'
      : `binary content omitted${size !== undefined ? ` (${size} bytes)` : ''}`,
  }
}

/**
 * Model messages reduced to a storable trace shape: text verbatim,
 * binary attachment parts replaced by a size note so traces never
 * embed image bytes or presigned URLs.
 */
export const serializeModelMessages = (messages: ModelMessage[]): LlmTraceMessage[] =>
  messages.map((message) => ({
    role: message.role,
    parts: typeof message.content === 'string'
      ? [{ type: 'text', text: message.content }]
      : message.content.map((part) => serializeContentPart(part as Record<string, unknown>)),
  }))
