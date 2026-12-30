import type { PromptSource } from '@mina/contracts/modules/market'
import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type { NodeFormSnapshot } from '@mina/contracts/modules/canvas/node-form-revise'
import type { ChainCallerContext, RunIntent } from '@mina/contracts/modules/chat'
import type { DocumentTarget } from '@mina/contracts/modules/series/story-document'
import type {
  ChatMessage,
  ChatMessagePart,
  ChatMessageStatus,
  ChatRunStepKind,
  ChatRunStepStatus,
  ChatThread,
} from '@mina/contracts/modules/chat'
import type { MinaLocale } from '@mina/i18n'
import type { CredentialSource } from '@mina/contracts/modules/ai-credentials'
import type { AssistantRunControl } from './run-control'
import type { AssembledConversation } from './conversation-context'
import type { AssetIntent } from '../agent/core/context/asset-intent'

/**
 * One run-step lifecycle signal from inside a responder. The chat
 * service stamps run id, message id, sequence and timestamps before
 * fanning it out as a `chat.run.step` event.
 */
export interface AssistantRunStepInput {
  data?: Record<string, string | number | boolean | null>
  kind: ChatRunStepKind
  preview?: string
  status: ChatRunStepStatus
  stepId: string
}

export interface GenerateAssistantMessageInput {
  /** Server-classified asset request; never accepted from a client payload. */
  assetIntent?: AssetIntent
  control?: AssistantRunControl
  accountId: string
  history: ChatMessage[]
  locale?: MinaLocale
  publishStep?: (step: AssistantRunStepInput) => void
  run?: {
    promptSource?: PromptSource
    assistantMessageId?: string
    attempt?: number
    chainKey?: ChainKey
    credentialSource?: CredentialSource
    credentialVersionId?: string
    /** Explicit chain run options (durable on the run row). */
    runIntent?: RunIntent
    /** Where a document-producing chain's result lands. */
    documentTarget?: DocumentTarget
    /** Current node-form truth, captured when the user sent this turn. */
    formTarget?: NodeFormSnapshot
    /** An agent's context for this run: the person's words and the brief (docs/design/agent-plaza/34). */
    budgetDelegation?: import('../../lib/ai/model-call-budget').ModelDelegation
    callerContext?: ChainCallerContext
    id: string
  }
  thread?: ChatThread
  /** Context a free chat conversation assembled for this run (docs/design/free-chat/03). */
  conversation?: AssembledConversation
  userId: string
}

export interface GenerateAssistantMessageResult {
  parts: ChatMessagePart[]
  status: ChatMessageStatus
  /** Output tokens of the final reply as the provider counted them. */
  outputTokens?: number
}

export interface StreamAssistantMessageDelta {
  delta: string
  text: string
}

/**
 * The contract the chat service drives durable assistant runs
 * against. The agent responder is the only implementation; every
 * chain — including plain conversation — executes behind it.
 */
export interface AssistantChatResponder {
  isEnabled(): boolean
  streamAssistantMessage(
    input: GenerateAssistantMessageInput,
    onDelta: (delta: StreamAssistantMessageDelta) => void | Promise<void>,
  ): Promise<GenerateAssistantMessageResult>
}
