/**
 * What the help assistant needs from the rest of Mina, and nothing more. The
 * composition (app/product-help-composition.ts) fills these from the same
 * credential resolution, routing, admission, pricing and billing every other
 * AI feature uses; this module never imports those modules itself.
 */
import type { LanguageModel } from 'ai'
import type { HelpUnavailable } from '@mina/contracts/modules/product-help'

import type { ProbeToolSpec } from '../../lib/ai/tool-calling'

/** A language model bound for one turn, from the platform or the account's own keys. */
export interface HelpAnswerModel {
  credentialSource: 'system' | 'user'
  /** The name prices and traces use; also what the conversation shows. */
  modelId: string | undefined
  providerName: string
  create(): LanguageModel
  /** Whether native tool calls reach this model; otherwise the text envelope is used. */
  toolCalling(): boolean
  /** Starts learning, in the background, whether routes take these tools natively. */
  learnToolCalling(tools: readonly ProbeToolSpec[]): void
  /** The provider refused native tools: use the envelope for a while. */
  rejectToolCalling(): void
  readsImages: boolean
  contextWindowTokens: number | undefined
  maxOutputTokens: number | undefined
  /** Holds a provider admission slot for one call, as every other model call does. */
  admit<T>(signal: AbortSignal, run: (signal: AbortSignal) => Promise<T>): Promise<T>
}

/** Why no model can answer: the same refusal, with the same recovery, as other AI features. */
export class HelpModelUnavailableError extends Error {
  constructor(readonly unavailable: HelpUnavailable) {
    super(unavailable.message ?? unavailable.code)
    this.name = 'HelpModelUnavailableError'
  }
}

export interface HelpModelAccess {
  /**
   * The model this account answers with now: platform or own keys exactly as other chats pick
   * them, the conversation's model when it has one. Throws {@link HelpModelUnavailableError}.
   */
  resolve(input: { accountId: string; userId: string; model?: string | undefined; recommendedModel?: string | undefined }): Promise<HelpAnswerModel>
  /** Settles one finished call: credits on platform AI, the membership token quota on own keys. */
  settle(input: { accountId: string; callId: string; model: HelpAnswerModel; inputTokens: number; outputTokens: number }): Promise<{ chargedCredits?: number }>
  /** Models the platform offers people to pick, for the recommended answer model. */
  platformModels(): Promise<string[]>
  /** A failure during a call, said the way other AI features say it. */
  describe(error: unknown, model?: HelpAnswerModel): HelpUnavailable
}

export type HelpEmbeddingRefusal = 'platform_off' | 'not_configured' | 'insufficient_credits' | 'pricing_missing' | 'embedding_failed'

export class HelpEmbeddingRefusedError extends Error {
  constructor(readonly reason: HelpEmbeddingRefusal, cause?: unknown) {
    super(`Help embedding refused: ${reason}`, { cause })
    this.name = 'HelpEmbeddingRefusedError'
  }
}

/** The platform's embedding model over its language channels; never an account's own keys. */
export interface HelpEmbedding {
  platformEnabled(): Promise<boolean>
  /** Embedding models the platform channels can serve, for the settings page. */
  models(): Promise<string[]>
  /** Whether some enabled platform language channel serves this model (a channel listing no models serves any). */
  serves(model: string): Promise<boolean>
  /**
   * One call for several texts. A query names the account that pays in credits; an index build
   * is the platform's own cost. Throws {@link HelpEmbeddingRefusedError} instead of calling when
   * it must not call.
   */
  embed(input: { texts: readonly string[]; model: string; dimensions: number; signal: AbortSignal; payer?: { accountId: string; callId: string } }): Promise<{ vectors: number[][]; inputTokens: number | undefined; chargedCredits?: number }>
}

export interface HelpMedia {
  /** An image the person attached, checked to be theirs. */
  readImage(accountId: string, mediaObjectId: string): Promise<{ bytes: Uint8Array; mimeType: string }>
}

export interface HelpAccessGuard {
  /** Account risk and, on platform AI, a positive credit balance: the same checks a chat send makes. */
  assertAllowed(accountId: string, credentialSource: 'system' | 'user'): Promise<void>
}
