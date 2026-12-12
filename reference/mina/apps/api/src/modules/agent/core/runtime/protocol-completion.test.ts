import { describe, expect, test } from 'bun:test'
import type { LanguageModel } from 'ai'
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test'

import type { AiChatModelFactory } from '../../../chat/ai-chat-provider'
import type { AssistantRunStepInput, GenerateAssistantMessageInput } from '../../../chat/assistant-responder'
import type { LlmCallTraceRecord } from './llm-trace'
import { protocolOutputFailure, runProtocolCompletion, type ProtocolParser } from './protocol-completion'

const finishReason = { raw: 'stop', unified: 'stop' } as const
const usage = {
  inputTokens: {
    cacheRead: undefined,
    cacheWrite: undefined,
    noCache: 1,
    total: 1,
  },
  outputTokens: {
    reasoning: undefined,
    text: 2,
    total: 2,
  },
}

class StaticModelFactory implements AiChatModelFactory {
  constructor(private readonly model: LanguageModel) {}

  isConfigured(): boolean {
    return true
  }

  providerName(): string {
    return 'test-provider'
  }

  createModel(): LanguageModel {
    return this.model
  }
}

const generatedText = (text: string) => ({
  stream: simulateReadableStream({
    chunks: [
      { type: 'stream-start' as const, warnings: [] },
      { type: 'text-start' as const, id: 'text_1' },
      { type: 'text-delta' as const, id: 'text_1', delta: text },
      { type: 'text-end' as const, id: 'text_1' },
      { type: 'finish' as const, finishReason, usage },
    ],
    chunkDelayInMs: null,
    initialDelayInMs: null,
  }),
})

const assistantInput = (steps: AssistantRunStepInput[]): GenerateAssistantMessageInput => ({
  accountId: 'account_1',
  history: [],
  locale: 'zh-Hans',
  publishStep: (step) => {
    steps.push(step)
  },
  run: {
    assistantMessageId: 'message_assistant_1',
    attempt: 1,
    chainKey: 'assets.extract',
    id: 'run_1',
  },
  thread: {
    accountId: 'account_1',
    createdAt: '2026-01-01T00:00:00.000Z',
    id: 'thread_1',
    status: 'active',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  userId: 'user_1',
})

const protocolDeps = (model: LanguageModel, traces: LlmCallTraceRecord[]) => ({
  llmTrace: {
    record: async (record: LlmCallTraceRecord) => {
      traces.push(record)
    },
  },
  modelFactory: new StaticModelFactory(model),
  timeoutMs: 1_000,
})

interface Payload {
  ok: boolean
}

const payloadParser: ProtocolParser<Payload> = (raw) => {
  try {
    const parsed = JSON.parse(raw) as Partial<Payload>
    return typeof parsed.ok === 'boolean'
      ? { ok: true, value: { ok: parsed.ok } }
      : { ok: false, errors: ['ok must be boolean'] }
  } catch (error) {
    return { ok: false, errors: [error instanceof Error ? error.message : 'Invalid JSON.'] }
  }
}

const advisoryParser: ProtocolParser<Payload> = (raw) => {
  const parsed = payloadParser(raw)
  return parsed.ok && raw.includes('ghost') ? { ...parsed, advisories: ['ref.unknown: @ghost'] } : parsed
}

describe('advisory repair', () => {
  test('one repair round fixes an advisory and the cleaner output wins', async () => {
    const replies = ['{"ok":true,"r":"ghost"}', '{"ok":true}']
    const model = new MockLanguageModelV3({ doStream: async () => generatedText(replies.shift() ?? '{"ok":true}') })
    const completion = await runProtocolCompletion(protocolDeps(model, []), { input: assistantInput([]), stepId: 'shot' }, {
      buildRepairPrompt: () => 'repair', content: 'Return JSON', parse: advisoryParser, system: 'Return JSON',
    })
    expect(completion.value).toEqual({ ok: true })
    expect(completion.raw).toBe('{"ok":true}')
    expect(completion.warnings).toBeUndefined()
  })

  test('an advisory that survives the repair is kept as a warning and the output is still used', async () => {
    let calls = 0
    const model = new MockLanguageModelV3({ doStream: async () => { calls += 1; return generatedText('{"ok":true,"r":"ghost"}') } })
    const completion = await runProtocolCompletion(protocolDeps(model, []), { input: assistantInput([]), stepId: 'shot' }, {
      buildRepairPrompt: () => 'repair', content: 'Return JSON', parse: advisoryParser, system: 'Return JSON',
    })
    expect(calls).toBe(2)
    expect(completion.value).toEqual({ ok: true })
    expect(completion.warnings).toEqual(['ref.unknown: @ghost'])
  })

  test('a broken advisory repair never replaces the usable output', async () => {
    const replies = ['{"ok":true,"r":"ghost"}', 'not json at all']
    const model = new MockLanguageModelV3({ doStream: async () => generatedText(replies.shift() ?? 'x') })
    const completion = await runProtocolCompletion(protocolDeps(model, []), { input: assistantInput([]), stepId: 'shot' }, {
      buildRepairPrompt: () => 'repair', content: 'Return JSON', parse: advisoryParser, system: 'Return JSON',
    })
    expect(completion.value).toEqual({ ok: true })
    expect(completion.raw).toBe('{"ok":true,"r":"ghost"}')
    expect(completion.warnings).toEqual(['ref.unknown: @ghost'])
  })
})

describe('runProtocolCompletion', () => {
  test('rate-limit recovery and JSON repair share three calls instead of multiplying nested retries', async () => {
    let calls = 0
    const model = new MockLanguageModelV3({ doStream: async () => {
      if (++calls === 1) throw Object.assign(new Error('rate limited'), { status: 429 })
      return generatedText('invalid JSON')
    } })
    await expect(runProtocolCompletion(protocolDeps(model, []), { input: assistantInput([]), stepId: 'extract' }, {
      buildRepairPrompt: () => 'repair', content: 'Return JSON', parse: payloadParser, system: 'Return JSON',
    })).rejects.toMatchObject({ classification: { code: 'AI_RETRY_BUDGET_EXHAUSTED', automaticRetryable: false } })
    expect(calls).toBe(3)
  })
  test('retries explicit rate-limit rejection before parsing generated text', async () => {
    let calls = 0
    const model = new MockLanguageModelV3({
      doStream: async () => {
        calls += 1
        if (calls === 1) {
          const error = new Error('rate limited') as Error & { status?: number }
          error.status = 429
          throw error
        }
        return generatedText('{"ok":true}')
      },
    })
    const steps: AssistantRunStepInput[] = []
    const traces: LlmCallTraceRecord[] = []

    const completion = await runProtocolCompletion(protocolDeps(model, traces), {
      data: { chainKey: 'assets.extract' },
      input: assistantInput(steps),
      stepId: 'extract',
    }, {
      buildRepairPrompt: () => 'repair',
      content: 'Return JSON.',
      parse: payloadParser,
      system: 'You return JSON.',
    })

    expect(calls).toBe(2)
    expect(completion.value).toEqual({ ok: true })
    expect(traces.map((trace) => trace.errorCode)).toEqual(['AI_PROVIDER_RATE_LIMITED', undefined])
    expect(steps).toContainEqual(expect.objectContaining({
      data: expect.objectContaining({ retryAttempt: 2 }),
      status: 'start',
      stepId: 'extract.generate',
    }))
  })

  test('ambiguous provider failure neither repeats generation nor starts JSON repair', async () => {
    let calls = 0
    let repairs = 0
    const model = new MockLanguageModelV3({ doStream: async () => {
      calls += 1
      throw Object.assign(new Error('upstream outcome unknown'), { status: 503 })
    } })
    await expect(runProtocolCompletion(protocolDeps(model, []), { input: assistantInput([]), stepId: 'extract' }, {
      buildRepairPrompt: () => { repairs += 1; return 'repair' },
      content: 'Return JSON', parse: payloadParser, system: 'Return JSON',
    })).rejects.toMatchObject({ classification: { code: 'AI_PROVIDER_UNAVAILABLE', automaticRetryable: false } })
    expect(calls).toBe(1)
    expect(repairs).toBe(0)
  })

  test('allows a second repair when the first repair output is still invalid', async () => {
    const responses = [
      generatedText('not json'),
      generatedText('still not json'),
      generatedText('{"ok":true}'),
    ]
    const model = new MockLanguageModelV3({
      doStream: async () => responses.shift()!,
    })
    const steps: AssistantRunStepInput[] = []
    const traces: LlmCallTraceRecord[] = []

    const completion = await runProtocolCompletion(protocolDeps(model, traces), {
      data: { chainKey: 'assets.extract' },
      input: assistantInput(steps),
      stepId: 'extract',
    }, {
      buildRepairPrompt: (raw) => `repair ${raw}`,
      content: 'Return JSON.',
      parse: payloadParser,
      system: 'You return JSON.',
    })

    expect(completion.value).toEqual({ ok: true })
    expect(traces.map((trace) => trace.purpose)).toEqual(['generate', 'repair', 'repair'])
    expect(steps).toContainEqual(expect.objectContaining({
      data: expect.objectContaining({ repairAttempt: 2 }),
      status: 'start',
      stepId: 'extract.repair',
    }))
  })

  test('a reply that does not attempt the task is not repaired', async () => {
    const notice = 'The prompt could not be submitted. The prompt contains sensitive words.'
    const responses = [generatedText(notice), generatedText('{"answered":false,"reason":"服务商以内容策略拒绝了请求。"}')]
    const model = new MockLanguageModelV3({ doStream: async () => responses.shift()! })
    const traces: LlmCallTraceRecord[] = []
    let repairs = 0
    const completion = await runProtocolCompletion({ ...protocolDeps(model, traces), replyTriage: true, credentialBinding: { source: 'user' } }, {
      input: assistantInput([]), stepId: 'extract',
    }, {
      buildRepairPrompt: () => { repairs += 1; return 'repair' },
      content: 'Sensitive request', parse: payloadParser, system: 'Return JSON',
    })
    expect(completion).toMatchObject({ unanswered: '服务商以内容策略拒绝了请求。', errors: ['服务商以内容策略拒绝了请求。'], raw: notice })
    expect(repairs).toBe(0)
    expect(traces.map(trace => [trace.stepId, trace.purpose])).toEqual([['extract.generate', 'generate'], ['extract.repair.triage', 'repair']])
    // The judgement is booked on the same connection as the reply it read.
    expect(traces.map(trace => trace.credentialSource)).toEqual(['user', 'user'])
    // The judge reads the reply only, never the request that produced it.
    const triagePrompt = JSON.stringify(model.doStreamCalls[1]?.prompt)
    expect(triagePrompt).toContain('sensitive words')
    expect(triagePrompt).not.toContain('Sensitive request')
  })

  test('an attempted reply, or a failed judgement, still goes to repair', async () => {
    for (const verdict of ['{"answered":true,"reason":"格式错误"}', 'not a verdict']) {
      const responses = [generatedText('not json'), generatedText(verdict), generatedText('{"ok":true}')]
      const model = new MockLanguageModelV3({ doStream: async () => responses.shift()! })
      const traces: LlmCallTraceRecord[] = []
      const completion = await runProtocolCompletion({ ...protocolDeps(model, traces), replyTriage: true }, {
        input: assistantInput([]), stepId: 'extract',
      }, { buildRepairPrompt: raw => `repair ${raw}`, content: 'Return JSON.', parse: payloadParser, system: 'Return JSON' })
      expect(completion.value).toEqual({ ok: true })
      expect(completion.unanswered).toBeUndefined()
      expect(traces.map(trace => trace.stepId)).toEqual(['extract.generate', 'extract.repair.triage', 'extract.repair'])
    }
  })
})

describe('protocolOutputFailure', () => {
  test('rejected output is the application\'s failure, retryable by hand, with its parser reasons', () => {
    const failure = protocolOutputFailure({ errors: ['operations.0.aliases: Invalid input', 'operations.0.attributes: Invalid input'], repairAttempts: 2 },
      'The model did not return a valid asset curation operation list.', { chainKey: 'assets.curation' })
    expect(failure.classification).toMatchObject({
      code: 'CHAT_ASSISTANT_RESPONSE_FAILED',
      origin: 'application',
      messageKey: 'chat_error_protocol_output_invalid',
      retryable: true,
      automaticRetryable: false,
      params: { chainKey: 'assets.curation', repairAttempts: 2, reason: 'operations.0.aliases: Invalid input\noperations.0.attributes: Invalid input' },
    })
  })

  test('an output that never attempted the task says so instead of counting repairs', () => {
    const failure = protocolOutputFailure({ errors: ['The reply is a provider notice.'], unanswered: 'The reply is a provider notice.' }, 'No plan.')
    expect(failure.classification).toMatchObject({ origin: 'application', messageKey: 'chat_error_protocol_output_unanswered', params: { reason: 'The reply is a provider notice.' } })
    expect(failure.classification.params).not.toHaveProperty('repairAttempts')
  })
})
