import { describe, expect, test } from 'bun:test'

import { stageActionErrorText } from './stage-action-error'
import { stageActionRecovery } from './stage-action-error'
import { bindMessages } from '../../../lib/i18n-messages'
import { ApiClientError, readJson } from '../../../lib/http'

const messages = {
  series_studio_error_ai_unavailable: () => 'ai-unavailable',
  series_studio_error_generic: () => 'generic',
  series_studio_error_insufficient_credits: () => 'no-credits',
} as never

describe('stageActionErrorText', () => {
  test('names the failures a user can act on', () => {
    expect(stageActionErrorText({ code: 'INSUFFICIENT_CREDITS' }, messages)).toBe('no-credits')
    expect(stageActionErrorText({ code: 'AI_NOT_CONFIGURED' }, messages)).toBe('ai-unavailable')
  })

  test('reads a code carried on the cause', () => {
    expect(stageActionErrorText({ cause: { code: 'INSUFFICIENT_CREDITS' } }, messages)).toBe('no-credits')
  })

  test('uses a friendly fallback without exposing diagnostic text', () => {
    expect(stageActionErrorText(new Error('SECRET upstream debug'), messages)).toBe('generic')
    expect(stageActionErrorText(undefined, messages)).toBe('generic')
    expect(stageActionErrorText({}, messages)).toBe('generic')
  })

  for (const locale of ['zh-Hans', 'en'] as const) test(`localizes connection failures and recovery after reload in ${locale}`, () => {
    const m = bindMessages(locale)
    for (const [code, message] of [
      ['AI_SYSTEM_CREDENTIALS_DISABLED', m.api_error_ai_system_credentials_disabled()],
      ['AI_CREDENTIAL_MISSING', m.api_error_ai_credential_missing()],
      ['AI_CREDENTIAL_NOT_FOUND', m.api_error_ai_credential_not_found()],
      ['AI_CREDENTIAL_INVALID', m.api_error_ai_credential_invalid()],
      ['AI_CREDENTIAL_RETIRED', m.api_error_ai_credential_retired()],
      ['AI_CREDENTIAL_REVOKED', m.api_error_ai_credential_revoked()],
      ['AI_CREDENTIAL_PROVIDER_MISMATCH', m.api_error_ai_credential_provider_mismatch()],
      ['AI_CREDENTIAL_MODEL_MISMATCH', m.api_error_ai_credential_model_mismatch()],
      ['AI_CREDENTIAL_ENDPOINT_REJECTED', m.api_error_ai_credential_endpoint_rejected()],
    ]) {
      const restored = { code, message: 'SECRET raw diagnostics' }
      expect(stageActionErrorText(restored, m)).toBe(message!)
      expect(stageActionRecovery(restored)).toBe('connection')
      const wrapped = { code: 'CHAT_OPERATION_FAILED', params: { domainCode: code } }
      expect(stageActionErrorText(wrapped, m)).toBe(message!)
      expect(stageActionRecovery(wrapped)).toBe('connection')
    }
  })

  test('keeps model parameters from an immediate HTTP refusal and offers model preferences', async () => {
    let refusal: unknown
    try {
      await readJson(new Response(JSON.stringify({ error: { code: 'LANGUAGE_MODEL_UNAVAILABLE', message: 'raw server text', params: { model: 'test-model' } } }), { status: 409 }), { parse: (v: unknown) => v })
    } catch (error) { refusal = error }
    expect(refusal instanceof ApiClientError).toBe(true)
    const m = bindMessages('zh-Hans')
    expect(stageActionErrorText(refusal, m)).toBe(m.api_error_language_model_unavailable({ model: 'test-model' }))
    expect(stageActionRecovery(refusal)).toBe('model')
  })

  test('only offers connection settings for actionable configuration failures', () => {
    expect(stageActionRecovery({ code: 'AI_CONTEXT_TOO_LARGE' })).toBe('connection')
    expect(stageActionRecovery({ code: 'AI_OUTPUT_LIMIT_REJECTED' })).toBe('connection')
    expect(stageActionRecovery({ code: 'AI_MODEL_INVALID' })).toBe('model')
    for (const code of ['AI_PROVIDER_TIMEOUT', 'AI_PROVIDER_NETWORK', 'INSUFFICIENT_CREDITS', 'AI_CREDENTIALS_DISABLED', 'UNKNOWN']) {
      expect(stageActionRecovery({ code })).toBeUndefined()
    }
  })

  test('handles generic wrappers and cyclic causes without showing raw messages', () => {
    const m = bindMessages('zh-Hans')
    const cycle: { code: string; cause?: unknown } = { code: 'CHAT_OPERATION_FAILED' }
    cycle.cause = cycle
    expect(stageActionErrorText(cycle, m)).toBe(m.series_studio_error_generic())
    const specific = { code: 'AI_CREDENTIAL_INVALID' }
    expect(stageActionErrorText({ code: 'CHAT_OPERATION_FAILED', cause: specific }, m)).toBe(m.api_error_ai_credential_invalid())
    expect(stageActionRecovery({ cause: specific })).toBe('connection')
  })
})
