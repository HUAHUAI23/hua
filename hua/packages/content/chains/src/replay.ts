/** Immutable model inputs and their Session durability gate. */
import type { GenerateOptions, ImageBlock, RequestMessage, TextBlock } from '@deepseek-ai/dsh-llm'
import type { Session, SessionEvent, SessionStore } from '@deepseek-ai/dsh-session'
import { deepFreeze, snapshotJsonValue } from '@deepseek-ai/dsh-util-values'
import { ChainError } from './errors.ts'
import type { ChainKey, ChainRunId } from './requests.ts'
import type { PromptLocale, PromptModuleState, PromptProtocols } from '@hua/prompt-packs'

/** Exact model route and inputs recorded for one chain attempt. */
export type ChainModelRequest = Pick<GenerateOptions,
  'provider' | 'model' | 'system' | 'messages' | 'temperature' | 'maxTokens' | 'stop' | 'reasoningEffort' | 'sessionId'>

/** Frozen inputs supplied by the Host after resolving the chain's declared resources. */
export interface ChainInputSnapshot {
  readonly chain: ChainKey
  readonly runId: ChainRunId
  readonly attempt: number
  readonly locale: PromptLocale
  readonly packageVersion: string
  readonly prompt: {
    readonly protocols: PromptProtocols
    readonly modules: readonly PromptModuleState[]
  }
  readonly context: Readonly<Record<string, unknown>>
  readonly model: Readonly<Record<string, unknown>>
  readonly request: ChainModelRequest
}

/** Text or durable image-reference block resolved for one authorized upload. */
export type ChainAttachmentBlock = TextBlock | ImageBlock

/**
 * Build a user message with each resolved upload labeled immediately before it.
 * @param text - chain-framed user text, when present.
 * @param attachments - ordered blocks returned by the authorized media reader.
 * @param locale - language used for stable attachment labels.
 * @returns Identity-free user input suitable for the exact one-shot model request.
 */
export function chainUserMessage(
  text: string,
  attachments: readonly ChainAttachmentBlock[],
  locale: PromptLocale,
): Extract<RequestMessage, { role: 'user' }> {
  const content: (TextBlock | ImageBlock)[] = []
  if (text.trim()) content.push({ type: 'text', text })
  for (const [index, attachment] of attachments.entries()) {
    content.push({
      type: 'text',
      text: locale === 'zh-Hans'
        ? `[附件 ${index + 1}｜upload_${index + 1}]`
        : `[Attachment ${index + 1} | upload_${index + 1}]`,
    })
    content.push(attachment)
  }
  return { role: 'user', content }
}

/** Session extension for replayable chain requests. */
declare module '@deepseek-ai/dsh-session/types' {
  interface IgnorableSessionEventMap {
    'hua/chain-request': true
  }
  interface SessionEventMap {
    'hua/chain-request': ChainInputSnapshot
  }
}

/** Create an immutable JSON snapshot before asynchronous persistence begins. */
export function freezeChainInput(input: ChainInputSnapshot): ChainInputSnapshot {
  const snapshot = snapshotJsonValue(input)
  if (!snapshot) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  return deepFreeze(snapshot)
}

/** Log and durably flush the exact request before allowing its model call. */
export async function callLoggedChainModel<T>(
  session: Session,
  sessions: SessionStore,
  input: ChainInputSnapshot,
  signal: AbortSignal,
  call: (request: ChainModelRequest, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted()
  if (input.request.sessionId !== undefined && input.request.sessionId !== session.id) throw new ChainError('HUA_CHAIN_FORBIDDEN')
  const frozen = freezeChainInput(input)
  let event: SessionEvent
  try {
    event = session.append('hua/chain-request', frozen, { ignorable: true })
    if (!await sessions.flush(session)) throw new Error('No Session persistence listener accepted the flush')
  } catch (cause) {
    throw new ChainError('HUA_CHAIN_SESSION_LOG_FAILED', { cause })
  }
  signal.throwIfAborted()
  const request = snapshotJsonValue(event.data.request)
  if (!request) throw new ChainError('HUA_CHAIN_SESSION_LOG_FAILED')
  return call(request, signal)
}

/** Read logged attempts without consulting current resources or configuration. */
export async function readChainInputSnapshots(session: Session): Promise<readonly ChainInputSnapshot[]> {
  return (await session.readEvents()).flatMap(event => event.type === 'hua/chain-request' ? [event.data] : [])
}
