import { expect, test } from 'bun:test'
import { promptCacheDiagnostics, readableDiagnostics } from './call-diagnostics'

test('stored diagnostics drop only fields the current contract rejects', () => {
  // September 2026 assistant calls stored a zero output limit; their traces must still open.
  expect(readableDiagnostics({ maxOutputTokens: 0, estimatedInputTokens: 120, providerRequestStarted: true }))
    .toEqual({ estimatedInputTokens: 120, providerRequestStarted: true })
  expect(readableDiagnostics({ maxOutputTokens: 4096, firstTextMs: 80 })).toEqual({ maxOutputTokens: 4096, firstTextMs: 80 })
  expect(readableDiagnostics(null)).toBeUndefined()
  expect(readableDiagnostics([])).toBeUndefined()
})

test('prompt-cache usage is recorded as reported and omitted when absent', () => {
  expect(promptCacheDiagnostics({ inputTokenDetails: { cacheReadTokens: 1200, cacheWriteTokens: 300 } })).toEqual({ cacheReadTokens: 1200, cacheWriteTokens: 300 })
  expect(promptCacheDiagnostics({ cachedInputTokens: 64 })).toEqual({ cacheReadTokens: 64 })
  expect(promptCacheDiagnostics({ inputTokenDetails: { cacheReadTokens: undefined, cacheWriteTokens: undefined } })).toEqual({})
  expect(promptCacheDiagnostics(undefined)).toEqual({})
  expect(promptCacheDiagnostics({ inputTokenDetails: { cacheReadTokens: -1, cacheWriteTokens: 1.5 } })).toEqual({})
})

test('cache reads the SDK does not map are read from the upstream report under the name it uses', () => {
  // DeepSeek: the compatible SDK looks only under prompt_tokens_details and maps 0.
  expect(promptCacheDiagnostics({ inputTokenDetails: { cacheReadTokens: 0 },
    raw: { prompt_tokens: 20_000, prompt_cache_hit_tokens: 13_440, prompt_cache_miss_tokens: 6_560 } }))
    .toEqual({ cacheReadTokens: 13_440, cacheReportedBy: 'prompt_cache_hit_tokens', usageFields: ['prompt_tokens', 'prompt_cache_hit_tokens', 'prompt_cache_miss_tokens'] })
  // Kimi at the top level, an Anthropic-style relay with reads and writes, Gemini's own count.
  expect(promptCacheDiagnostics({ raw: { prompt_tokens: 9_000, cached_tokens: 8_000 } })).toMatchObject({ cacheReadTokens: 8_000, cacheReportedBy: 'cached_tokens' })
  expect(promptCacheDiagnostics({ raw: { input_tokens: 10, cache_read_input_tokens: 4_096, cache_creation_input_tokens: 512 } }))
    .toMatchObject({ cacheReadTokens: 4_096, cacheWriteTokens: 512 })
  expect(promptCacheDiagnostics({ raw: { prompt_tokens: 50, cached_content_token_count: 32 } })).toMatchObject({ cacheReadTokens: 32 })
  // An upstream that reports nothing about its cache leaves only the names of what it did report.
  expect(promptCacheDiagnostics({ inputTokenDetails: { cacheReadTokens: 0 }, raw: { prompt_tokens: 10, completion_tokens: 2 } }))
    .toEqual({ cacheReadTokens: 0, usageFields: ['prompt_tokens', 'completion_tokens'] })
})
