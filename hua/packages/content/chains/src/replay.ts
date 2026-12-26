/** Immutable model inputs and their Session durability gate. */
import type { GenerateOptions, ImageBlock, LlmResolvedModelInfo, RequestMessage, TextBlock } from '@deepseek-ai/dsh-llm'
import type { Session, SessionStore } from '@deepseek-ai/dsh-session'
import { deepFreeze, snapshotJsonValue } from '@deepseek-ai/dsh-util-values'
import type { ChainContext } from './input.ts'
import { ChainError } from './errors.ts'
import type { ChainKey, ChainRunId } from './requests.ts'
import type { PromptLocale, PromptModuleState, PromptProtocols } from '@hua/prompt-packs'

/** Exact model route and inputs recorded for one chain attempt. */
export type ChainModelRequest = Required<Pick<GenerateOptions, 'sessionId' | 'system'>> & Pick<GenerateOptions,
  'provider' | 'model' | 'messages' | 'temperature' | 'maxTokens' | 'stop' | 'reasoningEffort'>

/** Frozen inputs supplied by the Host after resolving the chain's declared resources. */
export interface ChainInputSnapshot {
  readonly chain: ChainKey
  readonly runId: ChainRunId
  readonly attempt: number
  readonly locale: PromptLocale
  readonly packageVersion: string
  readonly prompt: {
    /** 早期会话只记录内置包摘要与实际模块。 */
    readonly source?: { readonly id: string; readonly name: string; readonly rev: number }
    readonly protocols: PromptProtocols
    readonly modules: readonly PromptModuleState[]
  }
  readonly context: ChainContext
  readonly model: LlmResolvedModelInfo
  readonly request: ChainModelRequest
}

/** Text or durable image-reference block resolved for one authorized upload. */
export type ChainAttachmentBlock = TextBlock | ImageBlock

/**
 * Build a user message with each resolved upload labeled immediately before it.
 * @param text - chain-framed user text, when present.
 * @param attachments - one ordered block group per upload returned by the authorized media reader.
 * @param locale - language used for stable attachment labels.
 * @returns Identity-free user input suitable for the exact one-shot model request.
 */
export function chainUserMessage(
  text: string,
  attachments: readonly (readonly ChainAttachmentBlock[])[],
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
    content.push(...attachment)
  }
  return { role: 'user', content }
}

/** Session extension for replayable chain requests. */
declare module '@deepseek-ai/dsh-session/types' {
  interface IgnorableSessionEventMap {
    'hua/chain-request': true
  }
  interface SessionEventMap {
    /** 记录一次链调用派发前冻结的提示词、上下文、模型路由和完整请求，供会话回放。 */
    'hua/chain-request': ChainInputSnapshot
  }
}

/**
 * @param input - 完整的调用输入，包括已解析的媒体引用。
 * @returns 与上游对象分离的只读快照，无法无损写入 JSON 时拒绝。
 */
export function freezeChainInput(input: ChainInputSnapshot): ChainInputSnapshot {
  const snapshot = snapshotJsonValue(input)
  if (!snapshot) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  return deepFreeze(snapshot)
}

/**
 * @param session - 工具或 UI 所属的会话。
 * @param sessions - 持久化该会话的 Host 服务。
 * @param input - 本次尝试的输入快照。
 * @param signal - 写入前和派发前检查的运行信号。
 * @param call - 仅在持久化成功后接收已记录请求的独立副本。
 * @returns 模型调用的结果。日志失败时拒绝派发。
 */
export async function callLoggedChainModel<T>(
  session: Session,
  sessions: SessionStore,
  input: ChainInputSnapshot,
  signal: AbortSignal,
  call: (request: ChainModelRequest, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted()
  if (input.request.sessionId !== session.id) throw new ChainError('HUA_CHAIN_FORBIDDEN')
  const frozen = freezeChainInput(input)
  let request: ChainModelRequest
  try {
    request = session.append('hua/chain-request', frozen, { ignorable: true }).data.request
    if (!await sessions.flush(session)) throw new Error('No Session persistence listener accepted the flush')
  } catch (cause) {
    throw new ChainError('HUA_CHAIN_SESSION_LOG_FAILED', { cause })
  }
  signal.throwIfAborted()
  return call(structuredClone(request), signal)
}

/**
 * @param session - 已打开的所属会话。
 * @returns 按事件顺序记录的尝试，无需重新读取上游资源或配置。
 */
export async function readChainInputSnapshots(session: Session): Promise<readonly ChainInputSnapshot[]> {
  return (await session.readEvents()).flatMap(event => event.type === 'hua/chain-request' ? [event.data] : [])
}
