import { expect, test } from 'bun:test'
import { ScriptGenerationRoundRecordSchema, ScriptStageRunSchema } from '@mina/contracts/modules/screenwriting'
import { scriptActionScope, scriptStepRetry, scriptGenerationRecoveryHint } from './step-retry'

const timestamp = '2026-09-09T03:04:49.000Z'
const stageRun = ScriptStageRunSchema.parse({ id: 'run', accountId: 'account', scriptId: 'script', stage: 3, step: 5,
  status: 'awaiting_checkpoint', pauseReason: 'runtime_error', generationRoundId: 'round', cursorFrom: 6, cursorTo: 10,
  attempt: 0, createdAt: timestamp, updatedAt: timestamp })
const round = ScriptGenerationRoundRecordSchema.parse({ id: 'round', accountId: 'account', stageRunId: 'run', step: 5,
  cursorFrom: 6, cursorTo: 10, requestId: 'request', requestHash: 'hash', inputHash: 'hash', configId: 'config',
  settings: { maxAttempts: 1, roundDeadlineMs: 600_000, maxGenerationTokens: 100_000 },
  attemptsUsed: 1, tokensUsed: 60, deadline: timestamp, status: 'paused', lastStepRunId: 'step', lastValidationRunId: null,
  lastGeneration: null, createdAt: timestamp, updatedAt: timestamp, targetCount: 5,
  targetTasks: [6, 7, 8].map(episodeNumber => ({ id: `target-${episodeNumber}`, documentId: `doc-${episodeNumber}`, docType: 'episode_beatsheet',
    sectionId: 'sec_body', inputHash: 'hash', stepRunId: 'step', episodeNumber, status: episodeNumber === 8 ? 'failed' : 'complete',
    content: '已保存的内容', createdAt: timestamp, updatedAt: timestamp })) })
const checks = { stageRun, round, current: null, config: null, stale: false }

test('retry identifies the failed episode and keeps the original request after serialization', () => {
  for (const userNotes of [undefined, '保留结尾，补充人物动作。']) {
    const state = JSON.parse(JSON.stringify({ ...checks, round: { ...round, userNotes } }))
    const retry = scriptStepRetry(state, 'zh-Hans')!
    expect(retry.note).toBe(userNotes)
    expect(retry.label).toBe('重试第 8 集并继续')
    expect(retry.description).toContain('已完成 2/5 集')
    expect(retry.description).toContain('复用已完成集')
    expect(retry.note).not.toBe(retry.controlNotes)
  }
})

test('optional extraction failure never offers retry of an already delivered batch', () => {
  expect(scriptStepRetry({ ...checks, stageRun: { ...stageRun, pauseReason: 'human_checkpoint', pendingStepRunId: 'successful-step' } }, 'zh-Hans')).toBeUndefined()
  expect(scriptStepRetry({ ...checks, stageRun: { ...stageRun, status: 'running', step: 6 } }, 'zh-Hans')).toBeUndefined()
  expect(scriptStepRetry({ ...checks, round: { ...round, id: 'old-round' } }, 'zh-Hans')).toBeUndefined()
})

test('a failed revision remains retryable while its previous draft is retained, including original attachments', () => {
  const attachments = [{ mediaObjectId: 'reference', name: 'notes.txt', contentHash: 'a'.repeat(64), kind: 'text' as const, mimeType: 'text/plain', byteSize: 9, text: 'Reference' }]
  const retry = scriptStepRetry({ ...checks, stageRun: { ...stageRun, pendingStepRunId: 'previous-editable-draft' }, round: { ...round, userNotes: 'The failed revision', attachments, generationKey: 'regeneration' } }, 'en')!
  expect(retry.note).toBe('The failed revision')
  expect(retry.attachments).toEqual(attachments)
  expect(retry.generationKey).toBe('regeneration')
  expect(scriptStepRetry({ ...checks, round: { ...round, step: 4 } }, 'en')).toBeUndefined()
})

test('a worker interruption identifies the in-progress episode for retry', () => {
  const retry = scriptStepRetry({ ...checks, round: { ...round, targetTasks: round.targetTasks.map(task =>
    task.status === 'failed' ? { ...task, status: 'running' } : task) } }, 'en')!
  expect(retry.label).toBe('Retry episode 8 and continue')
})

test('action errors belong to the executed step and batch, regardless of the viewed episode', () => {
  const scope = scriptActionScope('script', stageRun)
  expect(scriptActionScope('script', { ...stageRun, step: 6 })).not.toBe(scope)
  expect(scriptActionScope('script', { ...stageRun, cursorFrom: 11, cursorTo: 15 })).not.toBe(scope)
  expect(scriptActionScope('other-script', stageRun)).not.toBe(scope)
  expect(scriptActionScope('script', { ...stageRun })).toBe(scope)
})

test('retry explains the intervention required without exposing an upstream message or replacing the original request', () => {
  const retry = scriptStepRetry({ ...checks, round: { ...round, userNotes: '保留结尾', targetTasks: round.targetTasks.map(task => task.status === 'failed'
    ? { ...task, errorCode: 'AI_PROVIDER_QUOTA_EXHAUSTED: secret endpoint' } : task) } }, 'zh-Hans')!
  expect(retry.description).toContain('补充额度')
  expect(retry.description).toContain('已完成 2/5 集')
  expect(retry.description).not.toContain('secret')
  expect(retry.note).toBe('保留结尾')
  expect(scriptGenerationRecoveryHint('AI_PROVIDER_RATE_LIMITED', 'en')).toContain('Wait')
  expect(scriptGenerationRecoveryHint('unknown private provider error', 'en')).toBeUndefined()
})

test('context, quota, token rate and old local caps have distinct recovery hints', () => {
  const context = scriptGenerationRecoveryHint('AI_CONTEXT_TOO_LARGE: private request', 'zh-Hans')!
  expect(context).toContain('减少所选参考')
  expect(context).toContain('已完成稿件会保留')
  expect(context).not.toContain('private')
  expect(scriptGenerationRecoveryHint('AI_PROVIDER_QUOTA_EXHAUSTED', 'zh-Hans')).toContain('补充额度')
  expect(scriptGenerationRecoveryHint('AI_PROVIDER_RATE_LIMITED', 'zh-Hans')).toContain('单位时间 Token')
  expect(scriptGenerationRecoveryHint('SCRIPT_GENERATION_BUDGET_EXHAUSTED', 'zh-Hans')).toContain('不再限制')
  expect(scriptGenerationRecoveryHint('SCRIPT_GENERATION_ROUND_STALE', 'zh-Hans')).toContain('执行状态已变化')
})

test('wrong episode output explains that adopted manuscripts remain intact after reload', () => {
  const code = 'SCRIPT_EPISODE_OUTPUT_MISMATCH:expected=8:received=1,2,3'
  const retry = scriptStepRetry({ ...checks, round: { ...round, targetTasks: round.targetTasks.map(task =>
    task.status === 'failed' ? { ...task, errorCode: code } : task) } }, 'zh-Hans')!
  expect(retry.description).toContain('其他集')
  expect(retry.description).toContain('已采用稿件保持不变')
  expect(retry.description).not.toContain('expected=')
  expect(scriptGenerationRecoveryHint(code, 'en')).toContain('adopted manuscripts are unchanged')
})

const failedWith = (errorCode: string, errorDetails?: Record<string, unknown>) => ({ ...checks, round: { ...round, targetTasks: round.targetTasks.map(task =>
  task.status === 'failed' ? { ...task, errorCode, ...(errorDetails ? { errorDetails } : {}) } : task) } })
const failure = (code: string, details?: Record<string, unknown>, locale: 'zh-Hans' | 'en' = 'zh-Hans') => scriptStepRetry(failedWith(code, details), locale)!.failure

test('missing models, including historical HTTP 503 failures, lead to account model preferences in either locale', () => {
  for (const locale of ['zh-Hans', 'en'] as const) {
    for (const code of ['AI_MODEL_INVALID', 'LANGUAGE_MODEL_UNAVAILABLE', 'AI_PROVIDER_UNAVAILABLE']) {
      const result = failure(code, { httpStatus: 503, providerCode: 'model_not_found' }, locale)
      expect([result.kind, result.destination]).toEqual(['fix_connection', 'model_settings'])
      expect(result.title).toBe(locale === 'zh-Hans' ? '找不到所选模型' : 'Selected model not found')
      expect(result.cause).toContain(locale === 'zh-Hans' ? '账户模型偏好' : 'account model preferences')
      expect(result.progress).toContain(locale === 'zh-Hans' ? '2/5' : '2 of 5')
      expect(result.technical).toBe('HTTP 503 · model_not_found')
    }
    expect(failure('AI_MODEL_INVALID', undefined, locale).destination).toBe('model_settings')
  }
  expect(failure('AI_PROVIDER_UNAVAILABLE', { httpStatus: 503 }).destination).toBeUndefined()
})

test('the recovery card leads with the fix a retry cannot make, and keeps finished episodes in view', () => {
  const network = failure('AI_PROVIDER_NETWORK')
  expect([network.kind, network.title]).toEqual(['retry', '第 8 集没有写完'])
  expect(network.progress).toContain('2/5')
  const limit = failure('AI_OUTPUT_LIMIT_REJECTED', { httpStatus: 400, providerCode: 'invalid_value' })
  expect([limit.kind, limit.destination, limit.technical]).toEqual(['output_limit', 'ai_settings', 'HTTP 400 · invalid_value'])
  const denied = failure('AI_PROVIDER_ACCESS_DENIED', { httpStatus: 403 })
  expect([denied.kind, denied.destination]).toEqual(['fix_connection', 'ai_settings'])
  const quota = failure('QUOTA_TOKEN_EXHAUSTED')
  expect([quota.kind, quota.destination]).toEqual(['billing', 'membership'])
  const filtered = failure('AI_OUTPUT_FILTERED', undefined, 'en')
  expect([filtered.kind, filtered.title]).toEqual(['change_request', 'This request needs a change'])
})

test('a wrong connection address is a connection fix, and only a length finish is an output-limit failure', () => {
  const page = failure('AI_PROVIDER_ENDPOINT_INVALID', { httpStatus: 200 })
  expect([page.kind, page.title, page.destination]).toEqual(['fix_connection', '需要检查 AI 连接', 'ai_settings'])
  expect(page.cause).toContain('/v1')
  expect(failure('AI_OUTPUT_INCOMPLETE').title).toBe('模型达到单次输出上限')
  expect(failure('AI_OUTPUT_INCOMPLETE').cause).toContain('触及单次输出上限')
  expect([failure('AI_OUTPUT_INCOMPLETE', { finishReason: 'other' }).kind,
    failure('AI_OUTPUT_INCOMPLETE', { finishReason: 'other' }).title]).toEqual(['retry', '第 8 集没有写完'])
  expect(failure('AI_OUTPUT_INCOMPLETE', { finishReason: 'other' }).cause).toContain('中途断开')
  expect(failure('AI_OUTPUT_LIMIT').title).toBe('超过工作台字符上限')
  expect(failure('AI_OUTPUT_LIMIT').destination).toBeUndefined()
  expect(failure('AI_OUTPUT_LIMIT').cause).toContain('100 万字符')
  expect(failure('AI_OUTPUT_LIMIT_REJECTED').title).toBe('模型不接受当前输出设置')
  for (const code of ['AI_OUTPUT_EMPTY', 'AI_OUTPUT_INTERRUPTED']) {
    const broken = failure(code)
    expect([broken.kind, broken.title, broken.destination]).toEqual(['retry', '第 8 集没有写完', undefined])
  }
  expect(failure('AI_OUTPUT_INTERRUPTED').cause).toContain('中途断开')
})

test('timeouts say which liveness check ended the call, and a rate limit says when to come back', () => {
  expect(scriptGenerationRecoveryHint('AI_PROVIDER_TIMEOUT', 'zh-Hans', { phase: 'first_chunk' })).toContain('没有开始输出')
  expect(scriptGenerationRecoveryHint('AI_PROVIDER_TIMEOUT', 'zh-Hans', { phase: 'idle' })).toContain('停住')
  expect(scriptGenerationRecoveryHint('SCRIPT_STEP_INTERRUPTED', 'zh-Hans')).toContain('已保存')
  const limited = failure('AI_PROVIDER_RATE_LIMITED', { retryAfterMs: 30_000 }, 'en')
  expect([limited.kind, limited.retryAt]).toEqual(['retry_later', Date.parse(timestamp) + 30_000])
  // A failure with no classifiable code is still told as a stable, translated sentence.
  expect(failure('AI_PROVIDER_REQUEST_FAILED', { httpStatus: 502 }).cause).toContain('没有说明原因')
})

test('a used-up allowance names whose it is: Mina\'s membership, Mina\'s credits, or the author\'s own AI service', () => {
  for (const code of ['QUOTA_TOKEN_EXHAUSTED', 'MEMBERSHIP_REQUIRED']) {
    const membership = failure(code)
    expect([membership.kind, membership.title, membership.destination]).toEqual(['billing', 'Mina 会员额度已用完', 'membership'])
    expect(membership.cause).toContain('Mina')
  }
  expect(failure('INSUFFICIENT_CREDITS').title).toBe('Mina 积分不足')
  const own = failure('AI_PROVIDER_QUOTA_EXHAUSTED', { httpStatus: 402, credentialSource: 'user' })
  expect([own.title, own.destination]).toEqual(['AI 服务账户余额不足', 'ai_settings'])
  expect(own.cause).toContain('不是 Mina 的限制')
  expect(failure('AI_PROVIDER_QUOTA_EXHAUSTED', { credentialSource: 'system' }).cause).toContain('不需要你充值')
  expect(failure('AI_PROVIDER_QUOTA_EXHAUSTED', { credentialSource: 'user' }, 'en').cause).toContain('not a Mina limit')
})
