/**
 * The limits one language binding runs under. The administrator's language service settings are the
 * platform-wide defaults for every language call, the account's own connections included: how long
 * a call may stay silent is a property of the product, not of whose key pays. Input and context
 * limits describe the platform's own models, so they stay with the platform pool.
 */
import type { SystemProviderConfig } from '@mina/contracts/modules/admin'
import { defaultModelExecutionLimits, type ModelExecutionLimits, type ModelRequestLimits } from '@mina/contracts/schemas/model-call'

import type { LlmPoolModels } from './llm-pool'

export interface LanguageCallLimits {
  timeoutMs: number
  executionLimits: ModelExecutionLimits
  requestLimits: ModelRequestLimits
}

export const languageCallLimits = (
  config: SystemProviderConfig | undefined,
  fallbackTimeoutMs: number,
  scope: 'platform' | 'account',
  models?: Pick<LlmPoolModels, 'firstChunkTimeoutMs'>,
): LanguageCallLimits => {
  const timeoutMs = config?.timeoutMs ?? fallbackTimeoutMs
  const base = config?.llmExecutionLimits ?? defaultModelExecutionLimits()
  // A member that buffers its answer or thinks silently asked for a longer first wait.
  const firstChunk = models?.firstChunkTimeoutMs()
  const executionLimits = firstChunk && firstChunk > base.firstChunkTimeoutMs ? { ...base, firstChunkTimeoutMs: firstChunk } : base
  const configured = config?.llmRequestLimits ?? {}
  const requestLimits: ModelRequestLimits = scope === 'platform' ? configured : {
    ...(configured.maxOutputTokens !== undefined ? { maxOutputTokens: configured.maxOutputTokens } : {}),
  }
  return { timeoutMs, executionLimits, requestLimits }
}

/** The transport must never end a stream the call itself still considers alive. */
export const transportTimeoutMs = (limits: ModelExecutionLimits): number =>
  Math.max(limits.streamTimeoutMs, limits.oneShotTimeoutMs)
