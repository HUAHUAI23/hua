import type { ZodType } from 'zod'
import type { MinaLocale } from '@mina/i18n'

import type { ScriptModelTier } from '@mina/contracts/modules/screenwriting'
import type { CredentialSource } from '@mina/contracts/modules/ai-credentials'
import type { ModelCallProgress } from '@mina/contracts/schemas/model-call'

/** The pool a step's calls bill to; which channel serves each call is decided per call. */
export interface ScriptCredentialBinding {
  source: CredentialSource
  /** The script's chosen writing model (official id); the account's default when absent. */
  model?: string | undefined
}

export interface ScriptModelUsage {
  cachedTokens: number
  completionTokens: number
  promptTokens: number
}

export interface ScriptModelTraceRef {
  /** 每个目标调用单独记账；重放同一调用不能重复收费。 */
  callId?: string
  accountId: string
  attempt: number
  /**
   * `creative`: a draft; `author_reply`: the note beside it; `character_extract`: the cast index.
   * `step` and `extract` are what traces written before the split carry.
   */
  purpose: ScriptLlmCallPurpose
  scriptId: string
  stepRunId?: string
  /** The episode a creative call wrote, for usage by episode. */
  episodeNumber?: number
}

export type ScriptLlmCallPurpose = 'creative' | 'author_reply' | 'character_extract' | 'router' | 'judge' | 'selection' | 'revision' | 'step' | 'extract'

export interface ScriptStructuredModelInput<T> {
  onProgress?: (progress: ModelCallProgress) => Promise<void> | void
  /** Persisted script locale, independent of the language of source material. */
  outputLocale: MinaLocale
  /** Recheck ownership after credentials resolve and immediately before provider I/O. */
  beforeCall?: () => Promise<void>
  maxOutputTokens?: number
  expectedConfigurationHash?: string
  abortSignal?: AbortSignal
  /** An optional call's own give-up time (epoch ms); its caller falls back when it passes. */
  deadlineAt?: number
  credentialBinding?: ScriptCredentialBinding
  schema: ZodType<T>
  stableSystem: string
  tier: ScriptModelTier
  trace: ScriptModelTraceRef
  user: string
}

export interface ScriptStreamingModelInput {
  /** An independent batch target may wait for long-running sibling calls to release capacity. */
  batch?: boolean
  onProgress?: (progress: ModelCallProgress) => Promise<void> | void
  deadlineAt?: number
  images?: Array<{ name: string; data: Uint8Array; mediaType: string }>
  outputLocale: MinaLocale
  beforeCall?: () => Promise<void>
  expectedConfigurationHash?: string
  maxOutputTokens?: number
  abortSignal?: AbortSignal
  credentialBinding?: ScriptCredentialBinding
  onDelta?: (delta: string) => Promise<void> | void
  /** Durably retain a complete draft before trace/billing or auxiliary work can fail. */
  onComplete?: (result: ScriptModelResult<string>) => Promise<void>
  stableSystem: string
  tier: ScriptModelTier
  trace: ScriptModelTraceRef
  user: string
  /**
   * Calls sharing a long prefix (one script's stage) carry the same key, so an OpenAI-family upstream
   * keeps them on one cache. Sent only through routed pools, which drop it where it is refused.
   */
  promptCacheKey?: string
}

export interface ScriptModelResult<T> {
  modelId?: string
  usage: ScriptModelUsage
  value: T
}

/** The engine's sole vendor boundary. */
export interface ScriptModelGateway {
  describe?(accountId: string, binding: ScriptCredentialBinding, tier: ScriptModelTier): Promise<{ modelId: string; configurationHash: string }>
  /** Live capacity reader, scaled by the bound pool's slots and following runtime limit changes. */
  batchConcurrency?(accountId: string, binding: ScriptCredentialBinding, tier: ScriptModelTier): Promise<() => number>
  generateCreativeText(input: ScriptStreamingModelInput): Promise<ScriptModelResult<string>>
  extractStructuredData<T>(input: ScriptStructuredModelInput<T>): Promise<ScriptModelResult<T>>
}
