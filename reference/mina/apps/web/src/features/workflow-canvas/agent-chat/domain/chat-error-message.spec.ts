import { describe, expect, test } from 'bun:test'
import { bindMessages } from '../../../../lib/i18n-messages'

import { getChatErrorMessage, isChatModelUnavailable, isChatConnectionConfigurationError, isOwnConnectionFailure, videoShotFailureReason } from './chat-error-message'

describe('chat error messages', () => {
  test('a shot that did not compile says why: the model call, the compiler, or validation', () => {
    for (const locale of ['zh-Hans', 'en'] as const) {
      const m = bindMessages(locale)
      expect(videoShotFailureReason({ shot: 7, reason: 'filtered', messageKey: 'chat_error_ai_output_filtered' }, m)).toBe(m.chat_error_ai_output_filtered())
      expect(videoShotFailureReason({ shot: 8, reason: 'Prompt is required.', messageKey: 'chat_video_shot_compile_failed' }, m))
        .toBe(m.chat_video_shot_compile_failed({ reason: 'Prompt is required.' }))
      expect(videoShotFailureReason({ shot: 2, reason: 'Duration must be "<n>s" or "default".', repairAttempts: 2 }, m))
        .toBe(m.chat_validation_repair_exhausted({ attempts: 2, reason: m.chat_video_shot_validation_failed() }))
      // A key this client does not know falls back to the validation wording instead of raw text.
      expect(videoShotFailureReason({ shot: 3, reason: 'x', messageKey: 'chat_error_from_a_newer_server' }, m)).toBe(m.chat_video_shot_validation_failed())
    }
  })

  test('historical application connection errors use the current locale and offer configuration', () => {
    for (const locale of ['zh-Hans', 'en'] as const) {
      const m = bindMessages(locale)
      for (const [code, expected] of [
        ['AI_SYSTEM_CREDENTIALS_DISABLED', m.api_error_ai_system_credentials_disabled()],
        ['AI_CREDENTIAL_MISSING', m.api_error_ai_credential_missing()],
        ['AI_CREDENTIAL_INVALID', m.api_error_ai_credential_invalid()],
        ['AI_CREDENTIAL_MODEL_MISMATCH', m.api_error_ai_credential_model_mismatch()],
      ]) {
        const part = { type: 'error' as const, code: 'CHAT_OPERATION_FAILED' as const, messageKey: 'chat_error_operation_failed',
          message: 'SECRET persisted English diagnostics', params: { domainCode: code! } }
        expect(getChatErrorMessage(part, m)).toBe(expected!)
        expect(isChatConnectionConfigurationError(part)).toBe(true)
      }
      expect(isChatConnectionConfigurationError({ type: 'error', code: 'AI_PROVIDER_TIMEOUT', message: '' })).toBe(false)
    }
  })
  test('current and historical missing-model failures explain how to choose a usable model', () => {
    for (const locale of ['zh-Hans', 'en'] as const) {
      const m = bindMessages(locale)
      for (const part of [
        { type: 'error' as const, code: 'AI_MODEL_INVALID' as const, message: 'private upstream detail' },
        { type: 'error' as const, messageKey: 'chat_error_ai_model_invalid', message: 'old text' },
        { type: 'error' as const, code: 'AI_PROVIDER_UNAVAILABLE' as const, messageKey: 'chat_error_ai_provider_unavailable', message: 'old text', params: { httpStatus: 503, providerCode: 'model_not_found' } },
      ]) {
        expect(isChatModelUnavailable(part)).toBe(true)
        expect(getChatErrorMessage(part, m)).toBe(m.chat_error_ai_model_invalid())
        expect(getChatErrorMessage(part, m)).not.toContain('private')
      }
      expect(isChatModelUnavailable({ type: 'error', code: 'AI_PROVIDER_UNAVAILABLE', message: 'unavailable', params: { httpStatus: 503 } })).toBe(false)
    }
  })

  test('rejected AI output reads as a format failure with its repair count, never as a connection failure', () => {
    for (const locale of ['zh-Hans', 'en'] as const) {
      const m = bindMessages(locale)
      const invalid = { type: 'error' as const, code: 'CHAT_ASSISTANT_RESPONSE_FAILED' as const, messageKey: 'chat_error_protocol_output_invalid',
        message: 'The assistant could not complete this response.', params: { repairAttempts: 2, reason: 'operations.0.aliases: Invalid input' } }
      expect(getChatErrorMessage(invalid, m)).toBe(m.chat_validation_repair_exhausted({ attempts: 2, reason: m.chat_error_protocol_output_invalid() }))
      expect(getChatErrorMessage({ ...invalid, params: {} }, m)).toBe(m.chat_error_protocol_output_invalid())
      expect(getChatErrorMessage({ ...invalid, messageKey: 'chat_error_protocol_output_unanswered' }, m)).toBe(m.chat_error_protocol_output_unanswered())
      expect(isChatConnectionConfigurationError(invalid)).toBe(false)
    }
  })

  test('video compilation errors show each failed shot and its actual repair count in the current locale', () => {
    for (const locale of ['zh-Hans', 'en'] as const) {
      const m = bindMessages(locale)
      const failures = [{ shot: 7, reason: 'shot.population: missing', repairAttempts: 2 },
        { shot: 10, reason: 'shot.speaker: missing', repairAttempts: 0 }]
      expect(getChatErrorMessage({ type: 'error', messageKey: 'chat_error_video_compilation_validation', message: 'failed',
        params: { failures: JSON.stringify(failures) } }, m)).toBe(m.chat_video_compilation_failed({ details: [
          m.chat_video_shot_failure({ shot: 7, reason: m.chat_validation_repair_exhausted({ attempts: 2, reason: m.chat_video_population_conflict() }) }),
          m.chat_video_shot_failure({ shot: 10, reason: m.chat_video_dialogue_conflict() }),
        ].join('\n') }))
      for (const invalid of ['not json', '{}', '[null, {"shot":"unknown"}]']) expect(getChatErrorMessage({ type: 'error',
        messageKey: 'chat_error_video_compilation_validation', message: 'failed', params: { failures: invalid } }, m))
        .toBe(m.chat_video_compilation_failed({ details: m.chat_video_shot_validation_failed() }))
    }
  })
  test('a shot the model never answered says so instead of a validation failure', () => {
    for (const locale of ['zh-Hans', 'en'] as const) {
      const m = bindMessages(locale)
      const failures = [{ shot: 1, reason: '服务商以内容策略拒绝了请求。', repairAttempts: 0, unanswered: true }]
      expect(getChatErrorMessage({ type: 'error', messageKey: 'chat_error_video_compilation_validation', message: 'failed',
        params: { failures: JSON.stringify(failures) } }, m)).toBe(m.chat_video_compilation_failed({
        details: m.chat_video_shot_failure({ shot: 1, reason: m.chat_video_shot_unanswered({ reason: '服务商以内容策略拒绝了请求。' }) }) }))
    }
  })
  test('reports actual exhausted repair rounds for storyboard and video edits', () => {
    for (const locale of ['zh-Hans', 'en'] as const) {
      const m = bindMessages(locale)
      const reason = 'revision.opening: storyboard and prompt disagree about the black opening.'
      expect(getChatErrorMessage({ type: 'error', messageKey: 'chat_error_node_form_validation', message: reason,
        params: { reason, repairAttempts: 2 } }, m)).toBe(m.chat_validation_repair_exhausted({ attempts: 2, reason: m.chat_node_form_opening_conflict() }))
      expect(getChatErrorMessage({ type: 'error', messageKey: 'chat_error_storyboard_validation', message: 'invalid',
        params: { reason: 'invalid', repairAttempts: 2 } }, m)).toBe(m.chat_validation_repair_exhausted({ attempts: 2, reason: m.chat_storyboard_validation_failed() }))
      expect(getChatErrorMessage({ type: 'error', messageKey: 'chat_error_node_form_validation', message: reason }, m))
        .toBe(m.chat_node_form_opening_conflict())
    }
  })
  test('storyboard timing failures follow the current UI language, including historical runs', () => {
    const reasons = [
      'shot.dialogue_capacity: 第 8 镜的台词、换人停顿和起收动作估计至少需要 15.6 秒，当前只有 15 秒。',
      'shot.dialogue_capacity: Shot 8 needs an estimated minimum 15.6s for dialogue, turns and reactions but has 15s.',
    ]
    for (const locale of ['zh-Hans', 'en'] as const) {
      const m = bindMessages(locale)
      for (const reason of reasons) {
        const result = getChatErrorMessage({ type: 'error', messageKey: 'chat_error_storyboard_validation', message: reason }, m)
        expect(result).toBe(m.chat_storyboard_dialogue_capacity({ shot: '8', required: '15.6', available: '15' }))
        expect(result).not.toContain('shot.dialogue_capacity')
      }
      expect(getChatErrorMessage({ type: 'error', messageKey: 'chat_error_storyboard_validation', message: 'unknown.protocol: Invalid' }, m)).toBe(m.chat_storyboard_validation_failed())
    }
  })
  test('localizes current and previously persisted style selection failures', () => {
    const messages = bindMessages('zh-Hans')
    for (const messageKey of ['chat_error_style_selection_invalid', 'chat_error_operation_failed']) {
      expect(getChatErrorMessage({ type: 'error', message: 'Refresh the current batch.', messageKey, params: { domainCode: 'STYLE_SELECTION_INVALID' } }, messages)).toBe(messages.chat_error_style_selection_invalid())
    }
    expect(getChatErrorMessage({ type: 'error', message: 'Stale', params: { domainCode: 'STYLE_SELECTION_STALE' } }, messages)).toBe(messages.chat_error_style_selection_stale())
  })
  test('uses localized chat error message keys', () => {
    const messages = bindMessages('zh-Hans')

    expect(getChatErrorMessage({
      message: 'Network connection to the AI service failed.',
      messageKey: 'chat_error_ai_provider_network',
      type: 'error',
    }, messages)).toBe('与 AI 服务的连接中断。请检查已保存的内容后再重试；再次请求可能消耗额外额度。')
  })

  test('localizes unknown generation outcomes without promising an automatic retry', () => {
    for (const locale of ['zh-Hans', 'en'] as const) {
      const messages = bindMessages(locale)
      const text = getChatErrorMessage({ type: 'error', code: 'CHAT_RUN_INTERRUPTED', message: 'Fallback',
        messageKey: 'chat_error_run_interrupted', retryable: true, retryState: 'exhausted' }, messages)
      expect(text).toBe(messages.chat_error_run_interrupted())
      expect(text).toContain(locale === 'zh-Hans' ? '额外额度' : 'additional usage')
    }
  })

  test('falls back to the message for unknown keys', () => {
    const messages = bindMessages('en')

    expect(getChatErrorMessage({
      message: 'Fallback message.',
      messageKey: 'chat_error_future_code',
      type: 'error',
    }, messages)).toBe('Fallback message.')
  })

  test('a Mina quota says it is Mina\'s and when it reopens; an exhausted own account says it is not Mina\'s', () => {
    for (const locale of ['zh-Hans', 'en'] as const) {
      const messages = bindMessages(locale)
      const resetsAt = new Date(Date.now() + 90 * 60_000).toISOString()
      const quota = getChatErrorMessage({ type: 'error', code: 'CHAT_OPERATION_FAILED', message: 'Fallback', messageKey: 'api_error_quota_token_exhausted',
        params: { domainCode: 'QUOTA_TOKEN_EXHAUSTED', resetsAt } }, messages)
      expect(quota.startsWith(messages.api_error_quota_token_exhausted())).toBe(true)
      expect(quota).toContain('Mina')
      expect(quota).toContain(locale === 'zh-Hans' ? '1 小时 30 分后恢复' : 'resets in 1 h 30 min')
      // A window that already reopened is not announced.
      expect(getChatErrorMessage({ type: 'error', code: 'CHAT_OPERATION_FAILED', message: 'Fallback', messageKey: 'api_error_quota_token_exhausted',
        params: { domainCode: 'QUOTA_TOKEN_EXHAUSTED', resetsAt: '2020-01-01T00:00:00.000Z' } }, messages)).toBe(messages.api_error_quota_token_exhausted())
      expect(getChatErrorMessage({ type: 'error', code: 'AI_PROVIDER_QUOTA_EXHAUSTED', message: 'Fallback',
        messageKey: 'chat_error_own_provider_quota_exhausted', params: { credentialSource: 'user' } }, messages))
        .toContain(locale === 'zh-Hans' ? '不是 Mina 的限制' : 'not a Mina limit')
    }
  })

  test('a busy upstream says so, and a failure on the person\'s own connection points to its settings', () => {
    const busy = { type: 'error' as const, code: 'AI_PROVIDER_UNAVAILABLE' as const, messageKey: 'chat_error_ai_provider_busy', message: 'busy',
      params: { requestOutcome: 'rejected', credentialSource: 'user' } }
    for (const locale of ['zh-Hans', 'en'] as const) {
      const m = bindMessages(locale)
      expect(getChatErrorMessage(busy, m)).toBe(m.chat_error_ai_provider_busy())
    }
    expect(isOwnConnectionFailure(busy)).toBe(true)
    expect(isOwnConnectionFailure({ ...busy, params: { credentialSource: 'system' } })).toBe(false)
    expect(isOwnConnectionFailure({ ...busy, code: 'AI_OUTPUT_LIMIT' as const })).toBe(false)
  })
})
