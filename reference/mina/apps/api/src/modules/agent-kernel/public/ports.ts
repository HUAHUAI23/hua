import type { CreateChatMessagePartSchema } from '@mina/contracts/modules/chat'
import type { MinaLocale } from '@mina/i18n'
import type { z } from 'zod'

/**
 * What the kernel needs from outside, and how the outside drives it (docs/design/agent-plaza/08
 * §3). The kernel imports no business module: the conversation runtime is behind `TurnRunner`
 * and `Transcript`, and the composition root adapts them.
 */
export interface SessionAddress {
  linkedRoom?: boolean
  sessionId: string
  accountId: string
  userId: string
  threadId: string
}

/** A card a conversation shows; the kernel's own namespace is implied by the adapter. */
export interface TranscriptCard {
  kind: 'gate' | 'job' | 'artifact' | 'notice'
  id: string
  version?: number
  label?: string
}

export type MessagePartInput = z.infer<typeof CreateChatMessagePartSchema>

/** The durable chat attempt backing one kernel reasoning segment. */
export interface TurnRunSnapshot {
  runId: string
  messageId: string
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  errorCode?: string
  /** Machine-readable application failure parameters (for example a guard reason). */
  errorParams?: Record<string, string | number | boolean>
}

/** Schedules and stops reasoning segments. Implemented over durable chat runs. */
export interface TurnRunner {
  createConversation(input: { accountId: string; userId: string; model?: string }): Promise<{ threadId: string }>
  /** The person wrote: store their message and queue a segment answering it. */
  userTurn(session: SessionAddress, input: { parts: MessagePartInput[]; clientMessageId?: string; model?: string; locale: MinaLocale }): Promise<{ messageId: string }>
  /** Something happened without the person: show `cards` as one event message and queue a segment. Idempotent per `clientMessageId`. */
  noticeTurn(session: SessionAddress, input: { cards: TranscriptCard[]; clientMessageId: string; model?: string; locale: MinaLocale }): Promise<TurnRunSnapshot>
  /** Reads the authoritative chat attempt after a process restart. */
  inspectRun(session: SessionAddress, input: { runId?: string; clientMessageId?: string }): Promise<TurnRunSnapshot | undefined>
  rename(session: SessionAddress, title: string): Promise<void>
  /** The person chose the model that answers from now on; `null` follows their account's default again. Rejects a model they cannot use. */
  chooseModel(session: SessionAddress, model: string | null): Promise<void>
  /** Stop the segment running now, if any. */
  cancel(session: SessionAddress, messageId: string): Promise<void>
  /** Remove conversations for good. */
  purge(threadIds: readonly string[]): Promise<void>
  /** Remove records of how replies older than `before` were worked out; what was said and made stays. Returns how many went. */
  pruneProcess?(before: string, limit: number): Promise<number>
}

/** Shows things to the person without asking the model. */
export interface Transcript {
  /** One event message carrying `cards`. Idempotent per `clientMessageId`. */
  post(session: SessionAddress, input: { cards: TranscriptCard[]; clientMessageId: string }): Promise<void>
  /** Tells open pages that session state changed; carries no content. */
  signal(session: SessionAddress, kind: 'session' | 'gate' | 'job'): void
}

/** The files the person attached to the conversation. */
export interface MaterialReader {
  read(session: SessionAddress, input: { handle: string; offset: number; limit: number }): Promise<{ text: string; totalCharacters: number } | undefined>
  /** What an attachment is, and the platform's reference to it. */
  describe?(session: SessionAddress, handle: string): Promise<{ kind: 'image' | 'video' | 'file'; name: string; ref: string } | undefined>
}

/** The message that started a segment, as the conversation runtime holds it. */
export interface TurnTrigger {
  messageId: string
  clientMessageId?: string
  role: 'user' | 'system'
  text: string
  attachments: Array<{ handle: string; name: string; kind: 'image' | 'video' | 'file'; byteSize?: number }>
}

export interface TurnOpening {
  threadId: string
  runId: string
  assistantMessageId: string
  locale?: MinaLocale
  trigger?: TurnTrigger
}

/** One tool as the model is told about it. */
export interface TurnToolSpec { name: string; description: string; inputSchema: Record<string, unknown> }

export type TurnEntry =
  | { role: 'user'; text: string }
  | { role: 'assistant'; text: string; calls: Array<{ id: string; name: string; args: unknown }> }
  | { role: 'tool'; results: Array<{ id: string; name: string; output: unknown }> }
  | { role: 'context'; text: string }

export interface TurnAdvance {
  continue: boolean
  /** Revoke the unaccepted step, including any streamed draft. */
  superseded?: boolean
  /** A model-authored delivery or blocking summary accepted by the task control tool. */
  finalText?: string
  cards?: Array<{ namespace: string; kind: string; id: string; version?: number; label?: string }>
  calls?: Array<{ id: string; name: string; status: string; summary: string }>
  /** The next step answers a reminder: show its text only if it calls a tool. */
  holdText?: boolean
}

/** One model step as the chain read it. */
export interface TurnStep {
  stepId?: string
  text: string
  calls: Array<{ id?: string; name: string; args: unknown }>
  /** Some or all requested calls could not be read; the readable ones are in `calls`. */
  problem?: string
  /** The calls were read after repairing a mechanical slip in the envelope. */
  repaired?: boolean
  /** The calls came as native tool calls. */
  native?: boolean
  /** The reply's opening passage arrived twice in a row and was kept once. */
  repeatCollapsed?: boolean
  /**
   * The reply came without a call and the model was asked for one in the same step
   * (see {@link KernelTurn.expectsActions}): `completed` when its answer carried calls, which are
   * these `calls`; `declined` when it answered that nothing should run now.
   */
  completion?: 'completed' | 'declined'
}

/** A reasoning segment as the model-facing layer drives it. */
export interface KernelTurn {
  system: string
  tools: TurnToolSpec[]
  /** False yields to a newer user message or control before issuing another model request. */
  beforeStep?(stepId?: string): Promise<boolean>
  /** Only new, long task requests need an auxiliary goal summary before the first action. */
  sourceScope?: string
  goalSummary?: { seq: number; text: string; save(goal: string): Promise<boolean> }
  prepareStep?(): Promise<{ stepId: string; system: string; tools: TurnToolSpec[] } | undefined>
  compaction?(options?: { budget?: number }): Promise<{
    throughSeq: number
    previousSummary?: string
    source: string
    /** Persists only while this run still owns the current scope. */
    save(summary: string): Promise<boolean>
  } | undefined>
  entries(options?: { budget?: number }): Promise<TurnEntry[]>
  advance(step: TurnStep): Promise<TurnAdvance>
  /**
   * Asked when a reply called nothing, before it is recorded: whether the work as it stands expects
   * it to act. The answer is the request that asks the model, in the same step, for the call
   * alone, and whether a call is a must (a task: its next step is always some tool); undefined when
   * a reply without a call is a fine place to stop.
   */
  expectsActions?(protocol: 'native' | 'envelope'): Promise<{ request: string; mustAct: boolean } | undefined>
  maxSteps: number
  report: Record<string, string | number | boolean>
}

/** The composition root supplies the platform model accounting boundary. */
export type { ModelCallBudgetPort as ObjectiveModelBudgetPort } from '../../../lib/ai/model-call-budget'
