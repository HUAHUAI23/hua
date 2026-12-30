import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type { ChatMessage, ChatRefPart, ChatThread, ChatThreadPurpose, CompactionDetail } from '@mina/contracts/modules/chat'
import type { PromptSource } from '@mina/contracts/modules/market'

import type { MinaDbTransaction } from '../../db/client'
import type { ChatAssistantRun } from './chat.repository'

/**
 * Ports through which a conversation domain that owns its own context (free chat) plugs into the
 * durable chat runtime without the runtime importing it (docs/design/free-chat/03).
 */

/** What a reply sees, decided by the conversation's lane. */
export interface AssembledConversationReply {
  kind: 'reply'
  /** Whose prompts these are; a purchased hidden preset keeps them out of traces. */
  promptSource?: PromptSource
  /** The lane's system prompt; empty when the lane runs without a preset. */
  system: string
  /** Frozen reference blocks (other presets' transcripts, AI summaries), oldest first. */
  references: string[]
  /** The lane's rolling compaction summary in force. */
  summary?: string
  /** Turns carried and kept verbatim, ending with the user message being answered. */
  history: ChatMessage[]
  /** Flat facts about the assembled context, shown in the run timeline and trace. */
  report: Record<string, string | number | boolean>
  /** Set when this reply should first fold older turns into a new rolling summary. */
  compaction?: PendingCompaction
}

export interface PendingCompaction {
  previousSummary?: string
  /** The turns to fold, rendered as transcript chunks that each fit one call. */
  chunks: string[]
  foldedTurns: number
  detail: CompactionDetail
  model?: string
  /** What to send if compaction fails: verbatim history trimmed to the budget. */
  fallbackHistory: ChatMessage[]
  fallbackOmittedTurns: number
  save(summary: string, meta: { runId: string; model?: string }): Promise<void>
}

/** A compression run: summarize the transcript, never answer it. */
export interface AssembledConversationCompact {
  kind: 'compact'
  promptSource?: PromptSource
  purpose: 'lane_summary' | 'manual'
  previousSummary?: string
  /** Rendered source chunks, each small enough for one model call, oldest first. */
  chunks: string[]
  turns: number
  detail: CompactionDetail
  focus?: string
  report: Record<string, string | number | boolean>
}

/** One tool a tool-loop conversation offers the model. */
export interface ToolLoopToolSpec {
  name: string
  description: string
  /** JSON Schema of the arguments. */
  inputSchema: Record<string, unknown>
}

export interface ToolLoopCall { id: string; name: string; args: unknown }

/** The transcript a tool loop shows the model, neutral to how a provider encodes tool calls. */
export type ToolLoopEntry =
  | { role: 'user'; text: string }
  | { role: 'assistant'; text: string; calls: ToolLoopCall[] }
  | { role: 'tool'; results: Array<{ id: string; name: string; output: unknown }> }
  /** Facts the conversation's owner states (notices, a summary, the current state). */
  | { role: 'context'; text: string }

/** What one recorded model step led to. */
export interface ToolLoopAdvance {
  superseded?: boolean
  /** The model should speak again with the results; otherwise this run ends here. */
  continue: boolean
  /** Accepted delivery text, so a terminal control tool needs no extra model request. */
  finalText?: string
  /** References to show with the reply (cards the owner renders). */
  cards?: Array<Omit<ChatRefPart, 'type'>>
  /** One row per call for the work log. */
  calls?: Array<{ id: string; name: string; status: string; summary: string }>
  /** The next step answers a reminder from the owner: its text is shown only if it also calls a tool. */
  holdText?: boolean
}

/**
 * A reply that is a loop of model steps and tool calls. The owner of the conversation supplies
 * the transcript and executes the calls; the chain runtime only speaks to the model.
 */
export interface ToolLoopSession {
  system: string
  tools: ToolLoopToolSpec[]
  beforeStep?(stepId?: string): Promise<boolean>
  /** Only new, long task requests need an auxiliary goal summary before the first action. */
  sourceScope?: string
  goalSummary?: { seq: number; text: string; save(goal: string): Promise<boolean> }
  prepareStep?(): Promise<{ stepId: string; system: string; tools: ToolLoopToolSpec[] } | undefined>
  /** Optional rolling handoff owned by the domain; the chain accounts for the model call. */
  compaction?(options?: { budget?: number }): Promise<{
    throughSeq: number
    previousSummary?: string
    source: string
    save(summary: string): Promise<boolean>
  } | undefined>
  /** The transcript as of now; read again after every `advance`. */
  entries(options?: { budget?: number }): Promise<ToolLoopEntry[]>
  /** Records one model step durably, then runs its calls. */
  advance(step: {
    stepId?: string
    text: string
    calls: Array<{ id?: string; name: string; args: unknown }>
    /** Some or all of the tools the reply asked for could not be read; the readable calls still run and the model is told. */
    problem?: string
    /** The calls were read after repairing a mechanical slip in how they were written. */
    repaired?: boolean
    /** The calls came as native tool calls rather than in the text envelope. */
    native?: boolean
    /** The reply's opening passage arrived twice in a row and was kept once. */
    repeatCollapsed?: boolean
    /** The reply called nothing and the model was asked for the call in the same step: it gave calls, or declined. */
    completion?: 'completed' | 'declined'
  }): Promise<ToolLoopAdvance>
  /**
   * Asked when a reply called nothing, before it is recorded: whether the work as it stands expects
   * it to act. The answer is the request that asks the model, in the same step, for the call
   * alone, and whether a call is a must (a task: its next step is always some tool); undefined when
   * a reply without a call is a fine place to stop.
   */
  expectsActions?(protocol: 'native' | 'envelope'): Promise<{ request: string; mustAct: boolean } | undefined>
  /** Model steps this run may take. */
  maxSteps: number
}

export interface AssembledConversationToolLoop {
  kind: 'tool_loop'
  promptSource?: PromptSource
  session: ToolLoopSession
  report: Record<string, string | number | boolean>
}

export type AssembledConversation = AssembledConversationReply | AssembledConversationCompact | AssembledConversationToolLoop

export interface ConversationContextSource {
  assemble(run: ChatAssistantRun, thread: ChatThread): Promise<AssembledConversation>
}

/** A run of such a conversation reached its end; `tx` is the completing transaction on success. */
export type ChatRunSettledHook = (event: {
  run: ChatAssistantRun
  thread: ChatThread
  message: ChatMessage
  status: 'succeeded' | 'failed' | 'cancelled'
  tx?: MinaDbTransaction
}) => Promise<void>

/** Run start/finish and title changes of a conversation, for live lists. */
export interface ChatThreadActivity {
  accountId: string
  threadId: string
  running: boolean
}

/**
 * A kind of conversation that owns its context, keyed by thread purpose. Chat asks the domain
 * for a run's context, tells it how the run ended, and applies its per-account allowance; chat
 * never learns what the domain is.
 */
export interface ConversationDomain {
  /** The chains only this domain's conversations run; nobody can request them on another thread. */
  chainKeys: readonly ChainKey[]
  context?: ConversationContextSource
  /** A user's accepted message enters the owning domain before its queued run can execute. */
  messageSubmitted?: (event: { thread: ChatThread; message: ChatMessage; run: ChatAssistantRun; tx: MinaDbTransaction }) => Promise<void>
  /** Called after the message transaction commits; domains may now cancel superseded work. */
  messageCommitted?: (event: { thread: ChatThread; message: ChatMessage; run: ChatAssistantRun }) => Promise<void>
  runSettled?: ChatRunSettledHook
  threadActivity?: (activity: ChatThreadActivity) => void
  /** Runs of this domain one account may execute at once; the rest wait queued. */
  runsPerAccount?: () => number
}

export type ConversationDomains = Partial<Record<ChatThreadPurpose, ConversationDomain>>

/** Any assistant run reached its end. Called after the commit, best effort; never awaited by the run. */
export type ChatRunObserver = (event: { run: ChatAssistantRun; status: 'succeeded' | 'failed' | 'cancelled' }) => void
